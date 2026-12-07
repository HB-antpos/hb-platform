package com.hbweb.deviceagent.sync

import android.content.Context
import android.os.Build
import android.os.UserManager
import com.hbweb.deviceagent.AdminReceiver
import com.hbweb.deviceagent.AgentApplication
import com.hbweb.deviceagent.AgentStore
import com.hbweb.deviceagent.BuildConfig
import com.hbweb.deviceagent.DeviceSerial
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.battery.BatterySampler
import com.hbweb.deviceagent.core.AgentMessages
import com.hbweb.deviceagent.core.AppPolicy
import com.hbweb.deviceagent.core.AppStatus
import com.hbweb.deviceagent.core.ArtifactVerifier
import com.hbweb.deviceagent.core.BatteryReport
import com.hbweb.deviceagent.core.CameraStatus
import com.hbweb.deviceagent.core.CommandOutcome
import com.hbweb.deviceagent.core.CommandResult
import com.hbweb.deviceagent.core.DeviceCommand
import com.hbweb.deviceagent.core.DeviceCommands
import com.hbweb.deviceagent.core.DevicePolicy
import com.hbweb.deviceagent.core.DownloadSource
import com.hbweb.deviceagent.core.FindDeviceCommandPlan
import com.hbweb.deviceagent.core.FindDeviceCommands
import com.hbweb.deviceagent.core.Heartbeat
import com.hbweb.deviceagent.core.InstallBackoff
import com.hbweb.deviceagent.core.InstallDecision
import com.hbweb.deviceagent.core.InstallOutcome
import com.hbweb.deviceagent.core.InstallPlanner
import com.hbweb.deviceagent.core.LocationReason
import com.hbweb.deviceagent.core.LocationReport
import com.hbweb.deviceagent.core.LostModePolicy
import com.hbweb.deviceagent.core.ManagedPackages
import com.hbweb.deviceagent.core.PhotoCommands
import com.hbweb.deviceagent.core.PolicyFormatException
import com.hbweb.deviceagent.core.PolicyParser
import com.hbweb.deviceagent.core.RingEndReason
import com.hbweb.deviceagent.core.SyncStep
import com.hbweb.deviceagent.core.UntrustedDownloadException
import com.hbweb.deviceagent.finddevice.FindDevice
import com.hbweb.deviceagent.finddevice.LocationCollector
import com.hbweb.deviceagent.finddevice.PhotoCapture
import com.hbweb.deviceagent.finddevice.RingController
import com.hbweb.deviceagent.finddevice.WakeChannel
import com.hbweb.deviceagent.install.PackageInspector
import com.hbweb.deviceagent.install.SessionInstaller
import com.hbweb.deviceagent.kiosk.KioskController
import com.hbweb.deviceagent.lostmode.LostModeController
import com.hbweb.deviceagent.lostmode.LostReleasedActivity
import com.hbweb.deviceagent.net.AgentApi
import com.hbweb.deviceagent.net.ApiException
import com.hbweb.deviceagent.policy.BaselineApplier
import com.hbweb.deviceagent.policy.LockScreenReset
import java.io.File
import java.time.LocalTime

internal enum class SyncStatus { OK, BUSY, NOT_OWNER, NOT_ENROLLED, ENROLL_FAILED, POLICY_FAILED, APPS_PENDING }

/** @param unreachable 没成是因为连不上总部（断网、超时、总部出错），不是总部拒绝：页面据此说「先看 Wi-Fi」还是「找总部要新的开通码」。 */
internal data class SyncReport(val status: SyncStatus, val detail: String?, val unreachable: Boolean = false)

/**
 * 一轮同步：登记（如果还没登记）→ 取策略 → 执行总部指令 → 核对丢失模式 → 装应用 → 套基线 → 查找设备（启停唤醒通道、取位置）
 * → 采一条电池样本 → 发心跳（带电池当前读数与一批本机样本，成功后删掉已上报的样本）→ 上传远程拍照与丢失模式的本机队列。
 * 除了定时任务、开通页、状态页，查找设备的唤醒通道收到「有新指令」「丢失模式有变化」时也直接调这里。
 *
 * 平板重启后还没解锁时也会跑（定时任务声明了未解锁可运行），但只做「取策略 → 执行指令 → 核对丢失模式 → 发心跳」：
 * 这时候应用自己的文件目录还打不开，装应用和套基线留到解锁之后。这条路径是为了让忘了密码又重启过的平板还能收到
 * 「重置锁屏密码」，让丢失后被重启的平板还锁得上、解得开。
 * 定时任务、开通页、「检查这台平板」（见 [PageSync]）走的都是这一个入口，用一道进程内的门（[SyncGate]）保证不并发。
 * 只在后台线程调用。
 */
internal class PolicySync(anyContext: Context) {
  private val context: Context = anyContext.applicationContext
  private val store = AgentStore(context)
  private val inspector = PackageInspector(context)
  private val installer = SessionInstaller(context)
  private val baseline = BaselineApplier(context, store, inspector)
  private val lockReset = LockScreenReset(context, store)
  private val kiosk = KioskController(context)
  private val locator = LocationCollector(context)
  private val lostMode = LostModeController(context, store, lockReset, kiosk)
  // 用到时才取：未解锁时这个目录打不开，而未解锁的那条路径也用不到它。
  private val artifactsDir by lazy { File(context.filesDir, "artifacts") }

  /**
   * @param byHand 有人在平板前按出来、正看着结果的这一轮：网络原因的下载失败不等退避（见 [InstallBackoff.mayAttempt]）。
   * @param waitForFix 发心跳之前要不要等一个新定位（最多 30 秒，室内多半白等）。只有定时同步等；另外两种不等，
   *   报系统缓存的旧位置，下一轮定时同步照常取：
   *   - 人在平板前按的：他正看着结果；
   *   - 唤醒通道叫起的：跑这一轮的就是听指令的那个线程，它等定位的时候没人听下一条，响铃之后半分钟内点「停止响铃」就送不到。
   */
  fun run(
    onStep: (SyncStep) -> Unit,
    cancelled: () -> Boolean,
    byHand: Boolean = false,
    waitForFix: Boolean = !byHand,
  ): SyncReport = gate.enter {
    val report = sync(onStep, cancelled, byHand, waitForFix)
    store.recordSync(System.currentTimeMillis(), summarize(report))
    // 电池采样闹钟在重启、升级、被系统清掉后都可能不在了：每轮结束确认一次（还排着就不动它）。
    BatterySampler.ensureScheduled(context)
    report
  } ?: SyncReport(SyncStatus.BUSY, null)

  /**
   * 收回扫开通码时临时开的相机权限（总部关掉远程拍照后也走这里）。系统收回权限时会结束管家进程，所以只在一轮定时同步做完之后调：
   * 别的同步正在跑、或有管家页面开着（多半是店员刚登记完还在看）就不收，等下一轮。进程随后由系统按常驻服务、闹钟重新拉起。
   */
  fun releaseCamera() {
    gate.enter {
      if (store.isEnrolled && !AgentApplication.pageShowing) cachedPolicy()?.let(baseline::releaseCamera)
    }
  }

  private fun cachedPolicy(): DevicePolicy? = store.policyJson?.let { cached ->
    try {
      PolicyParser.parse(cached)
    } catch (error: PolicyFormatException) {
      null
    }
  }

  private fun sync(onStep: (SyncStep) -> Unit, cancelled: () -> Boolean, byHand: Boolean, waitForFix: Boolean): SyncReport {
    val startedAtMs = System.currentTimeMillis()
    if (!AdminReceiver.isDeviceOwner(context)) return SyncReport(SyncStatus.NOT_OWNER, null)
    val unlocked = context.getSystemService(UserManager::class.java).isUserUnlocked
    if (unlocked) {
      baseline.grantSelfSerialAccess(context)
      // 放在登记之前：扫码开通时平板还没有密码，这时登记的令牌立即生效。
      lockReset.ensureToken()
    }

    if (!store.isEnrolled) {
      // 登记要读写开通参数、可能弹界面，都是解锁之后的事。
      if (!unlocked) return SyncReport(SyncStatus.NOT_ENROLLED, null)
      val params = store.pendingEnrollment ?: return SyncReport(SyncStatus.NOT_ENROLLED, null)
      onStep(SyncStep.Registering)
      try {
        val body = AgentApi(store.serverBaseUrl, null, null)
          .enroll(AgentMessages.enrollmentRequest(params, heartbeat(null)))
        val result = AgentMessages.parseEnrollment(body) ?: throw ApiException(HTTP_OK, "登记响应里没有凭据")
        store.saveEnrollment(result, params)
      } catch (error: ApiException) {
        return SyncReport(SyncStatus.ENROLL_FAILED, error.message, error.unreachable)
      }
    }
    val api = AgentApi(store.serverBaseUrl, store.deviceId, store.deviceKey)

    onStep(SyncStep.FetchingPolicy)
    var policyError: String? = null
    var unreachable = false
    var freshBody: String? = null
    val fetched: DevicePolicy? = try {
      val body = AgentMessages.policyBody(api.fetchPolicy()) ?: throw PolicyFormatException("策略响应不是 JSON")
      PolicyParser.parse(body).also {
        // 缓存的策略是明文，丢失模式的 PIN 先抹掉：它只在内存里用这一次，不落盘。
        store.policyJson = LostModePolicy.redact(body)
        // 只认刚取到的策略：总部改过门店后，屏幕上的门店在这一轮就换成新的。
        store.followStore(it.storeCode, it.storeName)
        freshBody = body
        store.unauthorizedStreak = 0
        store.lastContactAtMs = System.currentTimeMillis()
        // 总部改动过策略（版本变了）时，店里凭应答码「解除」到此结束，下面按新策略恢复锁机；没改动就维持解除（最长 24 小时）。
        kiosk.endSuspensionIfPolicyChanged(it.policyVersion, startedAtMs)
      }
    } catch (error: ApiException) {
      policyError = error.message
      unreachable = error.unreachable
      // 总部拒绝本机凭据（被吊销）：连续几轮之后自动解除锁机，免得「总部已经不管它，它却永远锁着」。
      // 连不上、超时这些不算，也不打断计数。
      if (error.status == HTTP_UNAUTHORIZED) store.unauthorizedStreak = store.unauthorizedStreak + 1
      null
    } catch (error: PolicyFormatException) {
      policyError = error.message
      null
    }
    // 取不到新策略时照上一份维持基线（防卸载、限制等不能因为断网就松掉），但这一轮不装东西。
    val policy = fetched ?: cachedPolicy() ?: return SyncReport(SyncStatus.POLICY_FAILED, policyError, unreachable)
    // 电池采样间隔跟着策略走（新取到的或缓存的都一样），变了就重排闹钟。未解锁时也做。
    BatterySampler.applyPolicy(context, policy.battery)

    // 指令只认这一轮刚取到的响应，不认缓存；排在装应用之前，免得被一次大的下载拖住。
    // 这一轮执行过 locate 的话，它取到的位置就是这一轮心跳要报的（reason = locate）。
    // photo 指令在这里同步拍完（最多约 35 秒），照片进本机队列，等这一轮发完心跳再传。
    val locateReport = freshBody?.let { runCommands(DeviceCommands.parse(it), policy, unlocked, cancelled) }

    // 丢失模式：设 PIN、留言、锁屏，或者解除。排在指令之后（「已找回」同时下的清密码指令先执行）、在未解锁就提前返回之前
    // （丢失后被人重启、没解锁的平板照样锁得上、解得开），也在套基线、对锁机之前（它们要按本机的丢失状态决定留不留锁屏）。
    val lost = lostMode.reconcile(policy.lostMode, fresh = fetched != null)

    if (!unlocked) {
      // 未解锁时查找设备不工作（响铃页面与两个服务都不在未解锁时运行），心跳里不带查找设备的三节；电池照常采、照常报。
      reportHeartbeat(api, policy, lost.problems, null, null)
      lostMode.uploadPending(api)
      return if (fetched == null) SyncReport(SyncStatus.POLICY_FAILED, policyError, unreachable) else SyncReport(SyncStatus.OK, null)
    }

    val pending = mutableListOf<String>()
    // 刚进入、刚解除丢失模式的这一轮不装应用：一次大的下载会把「已锁」「已解除」的心跳拖上几分钟。下一轮照常装。
    if (fetched != null && !lost.changed) {
      for (app in InstallPlanner.order(policy.apps)) {
        if (cancelled()) break
        val settled = ensureInstalled(api, app, onStep, cancelled, byHand)
        if (!settled) pending += app.packageName
        onStep(SyncStep.AppFinished(app.packageName, settled, if (settled) null else store.ledger.get(app.packageName)?.outcome))
      }
      cleanUpArtifacts(policy)
    }

    onStep(SyncStep.Applying)
    val baselineProblems = baseline.apply(policy) + kiosk.reconcile(
      policy = policy.kiosk,
      policyVersion = policy.policyVersion,
      unauthorized = store.unauthorizedStreak >= KioskController.UNAUTHORIZED_RELEASE_STREAK,
    )
    store.appliedPolicyVersion = policy.policyVersion

    // 查找设备：按开关启停唤醒通道（关掉时正在响的也停），开着时在发心跳之前取位置（最多等 30 秒，算在「上报」这一步里）。
    onStep(SyncStep.Reporting)
    val findDeviceOn = policy.findDevice.enabled
    val findProblems = FindDevice.reconcile(context, findDeviceOn)
    // 丢失模式的高频定位：定位权限、系统定位开关刚由上面的基线套好，再确保一次。
    lostMode.ensureTracking()
    // 远程拍照（查找设备的子开关）：关着就删掉本机没传的照片；开着时心跳带 camera 一节。
    val photoOn = policy.findDevice.photoEnabled
    PhotoCapture.reconcile(context, photoOn)
    val location = when {
      !findDeviceOn -> null
      locateReport != null -> locateReport
      else -> locator.capture(
        LocationReason.PERIODIC,
        // 等的时候有别的同步要进来（总部有新指令、店员按了检查），就不等了，发完心跳让它进来。
        cancelled = { cancelled() || gate.someoneWaiting },
        waitForFix = waitForFix && !lost.changed,
      )
    }
    val camera = if (photoOn) PhotoCapture.cameraStatus(context) else null
    // 总部刚解除：告诉店里平板可以照常用了。放在对锁机之后，免得被刚拉起的桌面页盖住。
    if (lost.released) LostReleasedActivity.show(context)
    reportHeartbeat(api, policy, lost.problems + baselineProblems + findProblems, location, camera)
    // 丢失模式没传完的点（定位服务在跑的话它自己也在传）。
    lostMode.uploadPending(api)
    // 发完心跳再传照片（包括唤醒通道触发的这一轮）。照片目录在解锁后才可读，所以只在这条路径上传。
    PhotoCapture.uploadPending(context, api)

    return when {
      fetched == null -> SyncReport(SyncStatus.POLICY_FAILED, policyError, unreachable)
      pending.isNotEmpty() -> SyncReport(SyncStatus.APPS_PENDING, pending.joinToString())
      else -> SyncReport(SyncStatus.OK, null)
    }
  }

  /**
   * 发心跳前先采一条电池样本进本机缓冲，心跳带上当前读数和缓冲里最早的最多 96 条；
   * 心跳成功（2xx）后删掉这一批（seq ≤ 本批最大 seq），失败就留着，下一次心跳继续带。
   * 已解锁、未解锁两条路径都走这里。
   */
  private fun reportHeartbeat(
    api: AgentApi,
    policy: DevicePolicy,
    extraProblems: List<String>,
    location: LocationReport?,
    camera: CameraStatus?,
  ) {
    val battery = BatterySampler.sampleForHeartbeat(context)
    if (sendHeartbeat(api, policy, extraProblems, location, battery, camera) && battery != null) {
      BatterySampler.acknowledge(context, battery)
    }
  }

  /**
   * @param location 查找设备开着（且已解锁）时这一轮的位置；为 null 时心跳不带查找设备的三节。
   * @param battery 心跳的 battery 一节；为 null 时不带（只有采样出错时才会这样）。
   * @param camera 远程拍照开着（且已解锁）时的 camera 一节；为 null 时不带。
   * @return 总部回了 2xx。发不出去不算这一轮失败，下一轮会再发；调用方只用它决定要不要删掉已上报的电池样本。
   */
  private fun sendHeartbeat(
    api: AgentApi,
    policy: DevicePolicy,
    extraProblems: List<String>,
    location: LocationReport?,
    battery: BatteryReport?,
    camera: CameraStatus?,
  ): Boolean = try {
    api.heartbeat(AgentMessages.heartbeat(heartbeat(policy, extraProblems, location, battery, camera)))
    true
  } catch (error: ApiException) {
    false
  }

  /**
   * 执行总部下的指令。每条执行完立刻把「已处理到的编号 + 结果」一次落盘，结果随后面的心跳上报。
   * 先执行后落盘：中途进程被结束的话这条会再执行一次。清空锁屏密码、定位、停止响铃重复执行无害；
   * 响铃会再响一次（总部的响铃指令 10 分钟就过期，不会拖很久）；拍照会再拍一次（同一条指令同一只镜头主后台只收第一张）。
   * 失败的指令同样记为已处理，不自动重试——要再试由总部重新下达（新的编号）。
   * @return 这一轮执行过 locate 时取到的位置（这一轮心跳报它，reason = locate）；没有为 null。
   */
  private fun runCommands(
    commands: List<DeviceCommand>,
    policy: DevicePolicy,
    unlocked: Boolean,
    cancelled: () -> Boolean,
  ): LocationReport? {
    var journal = store.commandJournal
    var locateReport: LocationReport? = null
    for (command in DeviceCommands.pending(commands, journal.lastHandledId)) {
      val (outcome, detail) = when (command.type) {
        DeviceCommands.RESET_LOCK_PASSWORD -> {
          val failure = lockReset.clearPassword()
          // 总部点「已找回」时会顺带下这一条：丢失模式的 PIN 已经不在了，本机记录跟着改，后面解除时才不会误报清失败。
          if (failure == null) lostMode.onPasswordCleared()
          (if (failure == null) CommandOutcome.DONE else CommandOutcome.FAILED) to failure
        }
        in FindDeviceCommands.TYPES -> when (val plan = FindDeviceCommands.plan(command.type, policy.findDevice.enabled, unlocked)) {
          is FindDeviceCommandPlan.Reject -> plan.outcome to plan.detail
          FindDeviceCommandPlan.Execute -> when (command.type) {
            FindDeviceCommands.LOCATE -> {
              // locate 一律重新取；同一轮里有两条 locate 时第二条用第一条的结果，不再等一次。
              val report = locateReport ?: locator.capture(LocationReason.LOCATE, cancelled)
              locateReport = report
              FindDeviceCommands.locateOutcome(report)
            }
            FindDeviceCommands.RING -> FindDeviceCommands.ringOutcome(RingController.start(context))
            else -> FindDeviceCommands.stopOutcome(RingController.stop(context, RingEndReason.REMOTE_STOP))
          }
        }
        // 前后摄各拍一张，同步拍完才回结果（前置检查、BUSY、超时都在 PhotoCapture 里）。
        PhotoCommands.PHOTO -> PhotoCapture.execute(context, command.id, policy.findDevice, unlocked)
        else -> CommandOutcome.UNSUPPORTED to null
      }
      journal = journal.recorded(CommandResult(command.id, command.type, outcome, detail, System.currentTimeMillis()))
      store.commandJournal = journal
    }
    return locateReport
  }

  /** @return 这个应用这一轮是否不用再跟：已处于目标状态，或者按策略要等到升级时间段。 */
  private fun ensureInstalled(
    api: AgentApi,
    app: AppPolicy,
    onStep: (SyncStep) -> Unit,
    cancelled: () -> Boolean,
    byHand: Boolean,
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
    if (!InstallBackoff.mayAttempt(store.ledger.get(app.packageName), app, System.currentTimeMillis(), byHand)) return false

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
          onStep(SyncStep.Downloading(app.packageName, percent))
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

    onStep(SyncStep.Installing(app.packageName))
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

  /** 登记请求里的心跳（policy 为 null）不带 battery：那时还没有本机凭据，样本也还没开始采。 */
  private fun heartbeat(
    policy: DevicePolicy?,
    extraProblems: List<String> = emptyList(),
    location: LocationReport? = null,
    battery: BatteryReport? = null,
    camera: CameraStatus? = null,
  ): Heartbeat {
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
      serialNumber = DeviceSerial.read(),
      apps = apps,
      policyProblems = policy?.problems.orEmpty() + extraProblems + kioskNotices(),
      sentAtMs = System.currentTimeMillis(),
      cashier = store.cashierLink,
      lockReset = lockReset.status(),
      commands = store.commandJournal,
      kiosk = kiosk.status(policy?.kiosk),
      // 查找设备的三节同进同出：有位置（查找设备开着、已解锁）才带声音与唤醒通道。
      location = location,
      sound = location?.let { RingController.soundStatus(context) },
      wakeChannel = location?.let { WakeChannel.status() },
      battery = battery,
      camera = camera,
      lostMode = lostMode.status(),
    )
  }

  /** 锁机期间管家事后清过锁屏密码：之后 24 小时内每次心跳都报一条，总部看得到有人在设密码。 */
  private fun kioskNotices(): List<String> {
    val clearedAt = store.kioskRuntime.passwordClearedAtMs
    if (clearedAt <= 0 || System.currentTimeMillis() - clearedAt > NOTICE_WINDOW_MS) return emptyList()
    return listOf("有人设了锁屏密码，管家已于 ${java.time.Instant.ofEpochMilli(clearedAt)} 清除")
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
    private val gate = SyncGate()

    /** 实测设备所有者装 186 MB 的收银 App 提交后约 2 秒出结果；等 3 分钟还没回调就按挂起处理。 */
    private const val INSTALL_TIMEOUT_MS = 180_000L
    private const val UNINSTALL_TIMEOUT_MS = 60_000L
    private const val HTTP_OK = 200
    private const val HTTP_UNAUTHORIZED = 401
    private const val NOTICE_WINDOW_MS = 24 * 60 * 60 * 1000L
  }
}
