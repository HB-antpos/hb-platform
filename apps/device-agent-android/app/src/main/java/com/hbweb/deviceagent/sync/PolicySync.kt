package com.hbweb.deviceagent.sync

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.BuildConfig
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.core.AgentMessages
import com.hbweb.deviceagent.core.AppPolicy
import com.hbweb.deviceagent.core.AppStatus
import com.hbweb.deviceagent.core.ArtifactVerifier
import com.hbweb.deviceagent.core.DevicePolicy
import com.hbweb.deviceagent.core.DownloadSource
import com.hbweb.deviceagent.core.Heartbeat
import com.hbweb.deviceagent.core.InstallBackoff
import com.hbweb.deviceagent.core.InstallDecision
import com.hbweb.deviceagent.core.InstallOutcome
import com.hbweb.deviceagent.core.InstallPlanner
import com.hbweb.deviceagent.core.ManagedPackages
import com.hbweb.deviceagent.core.PolicyFormatException
import com.hbweb.deviceagent.core.PolicyParser
import com.hbweb.deviceagent.core.UntrustedDownloadException
import com.hbweb.deviceagent.install.PackageInspector
import com.hbweb.deviceagent.install.SessionInstaller
import com.hbweb.deviceagent.net.AgentApi
import com.hbweb.deviceagent.net.ApiException
import com.hbweb.deviceagent.policy.BaselineApplier
import java.io.File
import java.time.LocalTime
import java.util.concurrent.locks.ReentrantLock

internal enum class SyncStatus { OK, BUSY, NOT_OWNER, NOT_ENROLLED, ENROLL_FAILED, POLICY_FAILED, APPS_PENDING }

internal data class SyncReport(val status: SyncStatus, val detail: String?)

/**
 * 一轮同步：登记（如果还没登记）→ 取策略 → 装应用 → 套基线 → 发心跳。
 * 定时任务、开通页、状态页的「立即同步」走的都是这一个入口，用一把进程内的锁保证不并发。
 * 只在后台线程调用。
 */
internal class PolicySync(anyContext: Context) {
  private val context: Context = anyContext.applicationContext
  private val store = AgentStore(context)
  private val inspector = PackageInspector(context)
  private val installer = SessionInstaller(context)
  private val baseline = BaselineApplier(context, store, inspector)
  private val artifactsDir = File(context.filesDir, "artifacts")

  fun run(onStep: (String) -> Unit, cancelled: () -> Boolean): SyncReport {
    if (!lock.tryLock()) return SyncReport(SyncStatus.BUSY, null)
    try {
      val report = sync(onStep, cancelled)
      store.recordSync(System.currentTimeMillis(), summarize(report))
      return report
    } finally {
      lock.unlock()
    }
  }

  private fun sync(onStep: (String) -> Unit, cancelled: () -> Boolean): SyncReport {
    if (!AdminReceiver.isDeviceOwner(context)) return SyncReport(SyncStatus.NOT_OWNER, null)
    baseline.grantSelfSerialAccess(context)

    if (!store.isEnrolled) {
      val params = store.pendingEnrollment ?: return SyncReport(SyncStatus.NOT_ENROLLED, null)
      onStep(context.getString(R.string.step_enrolling))
      try {
        val body = AgentApi(store.serverBaseUrl, null, null)
          .enroll(AgentMessages.enrollmentRequest(params, heartbeat(null)))
        val result = AgentMessages.parseEnrollment(body) ?: throw ApiException(null, "登记响应里没有凭据")
        store.saveEnrollment(result, params)
      } catch (error: ApiException) {
        return SyncReport(SyncStatus.ENROLL_FAILED, error.message)
      }
    }
    val api = AgentApi(store.serverBaseUrl, store.deviceId, store.deviceKey)

    onStep(context.getString(R.string.step_fetching_policy))
    var policyError: String? = null
    val fetched: DevicePolicy? = try {
      val body = AgentMessages.policyBody(api.fetchPolicy()) ?: throw PolicyFormatException("策略响应不是 JSON")
      PolicyParser.parse(body).also { store.policyJson = body }
    } catch (error: ApiException) {
      policyError = error.message
      null
    } catch (error: PolicyFormatException) {
      policyError = error.message
      null
    }
    // 取不到新策略时照上一份维持基线（防卸载、限制等不能因为断网就松掉），但这一轮不装东西。
    val policy = fetched ?: store.policyJson?.let { cached ->
      try {
        PolicyParser.parse(cached)
      } catch (error: PolicyFormatException) {
        null
      }
    } ?: return SyncReport(SyncStatus.POLICY_FAILED, policyError)

    val pending = mutableListOf<String>()
    if (fetched != null) {
      for (app in InstallPlanner.order(policy.apps)) {
        if (cancelled()) break
        if (!ensureInstalled(api, app, onStep, cancelled)) pending += app.packageName
      }
      cleanUpArtifacts(policy)
    }

    onStep(context.getString(R.string.step_applying))
    val baselineProblems = baseline.apply(policy)
    store.appliedPolicyVersion = policy.policyVersion

    onStep(context.getString(R.string.step_reporting))
    try {
      api.heartbeat(AgentMessages.heartbeat(heartbeat(policy, baselineProblems)))
    } catch (error: ApiException) {
      // 心跳发不出去不算这一轮失败，下一轮会再发。
    }

    return when {
      fetched == null -> SyncReport(SyncStatus.POLICY_FAILED, policyError)
      pending.isNotEmpty() -> SyncReport(SyncStatus.APPS_PENDING, pending.joinToString())
      else -> SyncReport(SyncStatus.OK, null)
    }
  }

  /** @return 这个应用这一轮是否不用再跟：已处于目标状态，或者按策略要等到升级时间段。 */
  private fun ensureInstalled(
    api: AgentApi,
    app: AppPolicy,
    onStep: (String) -> Unit,
    cancelled: () -> Boolean,
  ): Boolean {
    val rule = ManagedPackages.find(app.packageName) ?: return true
    val installed = inspector.installed(app.packageName)
    val decision = InstallPlanner.decide(app, rule, installed)
    when (decision) {
      InstallDecision.UpToDate -> {
        store.ledger = store.ledger.settledAsInstalled(app)
        return true
      }
      InstallDecision.NewerInstalled -> return true
      is InstallDecision.Install, InstallDecision.ReinstallAsAgent -> Unit
    }
    // 上次被拦或失败还在退避期内：这一轮不碰，免得门店平板反复弹拦截框。
    if (!InstallBackoff.mayAttempt(store.ledger.get(app.packageName), app, System.currentTimeMillis())) return false

    fun fail(outcome: InstallOutcome, detail: String?): Boolean {
      store.ledger = store.ledger.failed(app, outcome, detail, System.currentTimeMillis())
      return false
    }

    val apk = File(artifactsDir, artifactName(app))
    if (!apk.exists() || PackageInspector.sha256(apk) != app.sha256) {
      val target = try {
        DownloadSource.resolve(app, store.serverBaseUrl, BuildConfig.ALLOW_SERVER_OVERRIDE)
      } catch (error: UntrustedDownloadException) {
        return fail(InstallOutcome.ARTIFACT_REJECTED, error.message)
      }
      artifactsDir.mkdirs()
      val part = File(artifactsDir, apk.name + ".part")
      try {
        api.download(target, part, { percent ->
          onStep(context.getString(R.string.step_downloading, app.packageName, percent))
        }, cancelled)
      } catch (error: ApiException) {
        // 被系统叫停（定时任务超时）不算失败：已下的部分留着，下一轮接着下。
        return if (cancelled()) false else fail(InstallOutcome.DOWNLOAD_FAILED, error.message)
      }
      // 先核文件再解析：没核过的文件不交给系统的安装包解析器。
      if (PackageInspector.sha256(part) != app.sha256) {
        part.delete()
        return fail(InstallOutcome.ARTIFACT_REJECTED, "SHA256_MISMATCH")
      }
      if (!part.renameTo(apk)) return fail(InstallOutcome.DOWNLOAD_FAILED, "无法保存安装包")
    }

    val archive = inspector.archive(apk)
    val rejection = if (archive == null) "UNREADABLE_ARCHIVE" else {
      ArtifactVerifier.check(app, rule, app.sha256, archive, installed, inspector.agentSigner())?.name
    }
    if (rejection != null) {
      apk.delete()
      return fail(InstallOutcome.ARTIFACT_REJECTED, rejection)
    }

    // 升级时间段的闸门放在这里：安装包已经下好并核过，到了时间段里只剩提交安装这一步。
    // 等时间段是按计划推迟，不记失败、不进退避，也不算这一轮没装上。
    if (InstallPlanner.mustWaitForWindow(app, decision, minuteOfDay())) return true

    onStep(context.getString(R.string.step_installing, app.packageName))
    if (decision == InstallDecision.ReinstallAsAgent) {
      // 安装包已经下好并核过才卸，尽量缩短应用不在机器上的时间。
      baseline.unblockUninstall(app.packageName)
      val removed = installer.uninstall(app.packageName, UNINSTALL_TIMEOUT_MS)
      if (removed.outcome != InstallOutcome.SUCCESS) return fail(InstallOutcome.UNINSTALL_FAILED, removed.detail)
    }

    // 先落盘「进行中」再提交：管家升级自己时进程会被立刻结束，等不到回调。
    store.ledger = store.ledger.started(app, System.currentTimeMillis())
    val result = installer.install(apk, app.packageName, INSTALL_TIMEOUT_MS)
    if (result.outcome != InstallOutcome.SUCCESS) return fail(result.outcome, result.detail)
    store.ledger = store.ledger.succeeded(app, System.currentTimeMillis())
    apk.delete()
    return true
  }

  /** 平板本机时间现在是当天第几分钟。升级时间段按门店当地时间理解，所以不用 UTC。 */
  private fun minuteOfDay(): Int = LocalTime.now().toSecondOfDay() / 60

  private fun artifactName(app: AppPolicy) = "${app.packageName}-${app.versionCode}-${app.sha256.take(12)}.apk"

  /** 删掉不再是当前目标的安装包（旧版本、换了目标的半截文件）。只删本目录里逐个列出的文件。 */
  private fun cleanUpArtifacts(policy: DevicePolicy) {
    val keep = policy.apps.flatMap { listOf(artifactName(it), artifactName(it) + ".part") }.toSet()
    for (file in artifactsDir.listFiles().orEmpty()) {
      if (file.isFile && file.name !in keep) file.delete()
    }
  }

  private fun heartbeat(policy: DevicePolicy?, extraProblems: List<String> = emptyList()): Heartbeat {
    val ledger = store.ledger
    val targets = policy?.apps.orEmpty().associateBy { it.packageName }
    val minuteOfDay = minuteOfDay()
    val apps = ManagedPackages.packageNames.map { packageName ->
      val installed = inspector.installed(packageName)
      val record = ledger.get(packageName)
      val target = targets[packageName]
      val rule = ManagedPackages.find(packageName)
      // 与 ensureInstalled 用同一个判断，心跳里说的「在等时间段」才和实际行为一致。
      val waiting = target != null && rule != null &&
        InstallPlanner.mustWaitForWindow(target, InstallPlanner.decide(target, rule, installed), minuteOfDay)
      AppStatus(
        packageName = packageName,
        installedVersionCode = installed?.versionCode,
        installerPackage = installed?.installerPackage,
        targetVersionCode = targets[packageName]?.versionCode,
        lastOutcome = record?.outcome,
        lastDetail = record?.detail,
        failures = record?.failures ?: 0,
        nextAttemptAtMs = record?.let(InstallBackoff::nextAttemptAtMs) ?: 0,
        upgradeWindow = target?.upgradeWindow,
        waitingForUpgradeWindow = waiting,
      )
    }
    return Heartbeat(
      agentVersionCode = BuildConfig.VERSION_CODE.toLong(),
      agentVersionName = BuildConfig.VERSION_NAME,
      isDeviceOwner = AdminReceiver.isDeviceOwner(context),
      appliedPolicyVersion = store.appliedPolicyVersion,
      androidRelease = Build.VERSION.RELEASE,
      sdkInt = Build.VERSION.SDK_INT,
      securityPatch = Build.VERSION.SECURITY_PATCH,
      manufacturer = Build.MANUFACTURER,
      model = Build.MODEL,
      serialNumber = serialNumber(),
      apps = apps,
      policyProblems = policy?.problems.orEmpty() + extraProblems,
      sentAtMs = System.currentTimeMillis(),
      cashier = store.cashierLink,
    )
  }

  /**
   * 硬件序列号。lint 认为它需要系统特权权限，但设备所有者只要持有 READ_PHONE_STATE 就能读
   * （联想安卓 16 实测可读）；读不到时心跳里该字段为空。
   */
  @SuppressLint("MissingPermission", "HardwareIds")
  private fun serialNumber(): String? = try {
    Build.getSerial().takeIf { it.isNotEmpty() && it != Build.UNKNOWN }
  } catch (error: SecurityException) {
    null
  }

  private fun summarize(report: SyncReport): String = when (report.status) {
    SyncStatus.OK -> context.getString(R.string.sync_ok)
    SyncStatus.BUSY -> context.getString(R.string.sync_busy)
    SyncStatus.NOT_OWNER -> context.getString(R.string.sync_not_owner)
    SyncStatus.NOT_ENROLLED -> context.getString(R.string.sync_not_enrolled)
    SyncStatus.ENROLL_FAILED -> context.getString(R.string.sync_enroll_failed, report.detail.orEmpty())
    SyncStatus.POLICY_FAILED -> context.getString(R.string.sync_policy_failed, report.detail.orEmpty())
    SyncStatus.APPS_PENDING -> context.getString(R.string.sync_apps_pending, report.detail.orEmpty())
  }

  companion object {
    private val lock = ReentrantLock()

    /** 实测设备所有者装 186 MB 的收银 App 提交后约 2 秒出结果；等 3 分钟还没回调就按挂起处理。 */
    private const val INSTALL_TIMEOUT_MS = 180_000L
    private const val UNINSTALL_TIMEOUT_MS = 60_000L
  }
}
