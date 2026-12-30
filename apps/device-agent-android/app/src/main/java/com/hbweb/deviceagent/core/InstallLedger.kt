package com.hbweb.deviceagent.core

import org.json.JSONException
import org.json.JSONObject

/** 一次安装尝试的结局。 */
enum class InstallOutcome {
  SUCCESS,
  /** 已提交给系统、还没等到结果（进程可能在等待期间被结束，例如管家升级自己）。 */
  IN_FLIGHT,
  DOWNLOAD_FAILED,
  /** 四项校验没过：文件、包名、版本号或签名与策略 / 白名单不符。 */
  ARTIFACT_REJECTED,
  /** 被系统的应用验证（Play 保护机制）拦下。 */
  BLOCKED_BY_VERIFIER,
  /** 提交后一直没有回调——实测是 Play 保护机制的弹窗没人点。 */
  TIMED_OUT,
  /** 系统要求用户确认，说明这次不是静默安装；管家不会替用户点。 */
  NEEDS_USER_ACTION,
  INSTALL_FAILED,
  UNINSTALL_FAILED,
}

/** 把系统安装会话回调翻译成 [InstallOutcome]。常量与 PackageInstaller 的取值一致。 */
object SessionOutcome {
  const val STATUS_PENDING_USER_ACTION = -1
  const val STATUS_SUCCESS = 0

  /** PackageManager.INSTALL_FAILED_VERIFICATION_FAILURE。 */
  private const val LEGACY_VERIFICATION_FAILURE = -22

  /**
   * 12-05 联想实测：Play 保护机制拦下后点「知道了」，回调是
   * status=3、消息 `INSTALL_FAILED_VERIFICATION_FAILURE: Install not allowed`。
   */
  fun classify(status: Int, legacyStatus: Int, message: String?): InstallOutcome = when {
    status == STATUS_SUCCESS -> InstallOutcome.SUCCESS
    status == STATUS_PENDING_USER_ACTION -> InstallOutcome.NEEDS_USER_ACTION
    legacyStatus == LEGACY_VERIFICATION_FAILURE -> InstallOutcome.BLOCKED_BY_VERIFIER
    message?.contains("VERIFICATION_FAILURE") == true -> InstallOutcome.BLOCKED_BY_VERIFIER
    else -> InstallOutcome.INSTALL_FAILED
  }
}

/** 某个应用「最近一次要装的那个包」的尝试记录。 */
data class AttemptRecord(
  /** 目标标识：版本号 + SHA-256。策略换了目标就从头计数。 */
  val target: String,
  val failures: Int,
  val lastAttemptAtMs: Long,
  val outcome: InstallOutcome,
  val detail: String?,
)

/**
 * 安装失败后的退避。
 *
 * 被 Play 保护机制拦、或会话挂起没有回调，都是「正常结果」而不是异常：
 * 每试一次门店平板上就可能弹一次拦截框，校验不过的包重下一遍要一两百 MB，
 * 所以这几类失败间隔从 1 小时起翻倍、最长一天一次。只有网络原因的下载失败恢复得快。
 */
object InstallBackoff {
  const val MINUTE_MS = 60_000L
  private const val NETWORK_BASE_MS = 15 * MINUTE_MS
  private const val NETWORK_MAX_MS = 2 * 60 * MINUTE_MS
  private const val DEFAULT_BASE_MS = 60 * MINUTE_MS
  private const val DEFAULT_MAX_MS = 24 * 60 * MINUTE_MS

  fun targetOf(app: AppPolicy): String = "${app.versionCode}:${app.sha256}"

  /** 下一次允许尝试的时间；没有失败记录时返回 0。 */
  fun nextAttemptAtMs(record: AttemptRecord): Long {
    if (record.outcome == InstallOutcome.SUCCESS || record.failures <= 0) return 0
    val network = record.outcome == InstallOutcome.DOWNLOAD_FAILED
    val base = if (network) NETWORK_BASE_MS else DEFAULT_BASE_MS
    val max = if (network) NETWORK_MAX_MS else DEFAULT_MAX_MS
    // 移位次数封顶，避免失败次数很大时溢出。
    val delay = (base shl (record.failures - 1).coerceAtMost(10)).coerceAtMost(max)
    return record.lastAttemptAtMs + delay
  }

  /**
   * @param byHand 有人在平板前按了「再试一次」。只有网络原因的下载失败不用再等（多半是刚连好 Wi-Fi）；
   * 会弹拦截框、或者要重下一两百 MB 的那几类照旧等。
   */
  fun mayAttempt(record: AttemptRecord?, app: AppPolicy, nowMs: Long, byHand: Boolean = false): Boolean {
    if (record == null || record.target != targetOf(app)) return true
    if (byHand && record.outcome == InstallOutcome.DOWNLOAD_FAILED) return true
    // 平板时钟被往回拨过（例如开机时还没对时）就不再按旧记录等，否则可能永远不重试。
    if (nowMs < record.lastAttemptAtMs) return true
    return nowMs >= nextAttemptAtMs(record)
  }
}

/** 各受管应用的尝试记录，存成一段 JSON。不可变：每次变更返回新对象。 */
class InstallLedger private constructor(private val records: Map<String, AttemptRecord>) {
  fun get(packageName: String): AttemptRecord? = records[packageName]

  /** 提交安装前先记一笔「进行中」并把失败次数加一：即使进程随后被结束，下次也会按退避来。 */
  fun started(app: AppPolicy, nowMs: Long): InstallLedger {
    val target = InstallBackoff.targetOf(app)
    val previous = records[app.packageName]?.takeIf { it.target == target }
    val record = AttemptRecord(
      target = target,
      failures = (previous?.failures ?: 0) + 1,
      lastAttemptAtMs = nowMs,
      outcome = InstallOutcome.IN_FLIGHT,
      detail = null,
    )
    return InstallLedger(records + (app.packageName to record))
  }

  /** 记下一次失败。上一笔是「进行中」时次数已经在 [started] 里加过，不重复加。 */
  fun failed(app: AppPolicy, outcome: InstallOutcome, detail: String?, nowMs: Long): InstallLedger {
    require(outcome != InstallOutcome.SUCCESS && outcome != InstallOutcome.IN_FLIGHT)
    val target = InstallBackoff.targetOf(app)
    val previous = records[app.packageName]?.takeIf { it.target == target }
    val alreadyCounted = previous?.outcome == InstallOutcome.IN_FLIGHT
    val record = AttemptRecord(
      target = target,
      failures = (previous?.failures ?: 0) + if (alreadyCounted) 0 else 1,
      lastAttemptAtMs = nowMs,
      outcome = outcome,
      detail = detail?.take(MAX_DETAIL),
    )
    return InstallLedger(records + (app.packageName to record))
  }

  /** 装成功：失败次数清零。 */
  fun succeeded(app: AppPolicy, nowMs: Long): InstallLedger {
    val record = AttemptRecord(InstallBackoff.targetOf(app), 0, nowMs, InstallOutcome.SUCCESS, null)
    return InstallLedger(records + (app.packageName to record))
  }

  /** 本机已经是目标版本：上一笔「进行中」其实成功了（典型情况是管家升级了自己）。 */
  fun settledAsInstalled(app: AppPolicy): InstallLedger {
    val record = records[app.packageName] ?: return this
    if (record.target != InstallBackoff.targetOf(app) || record.outcome == InstallOutcome.SUCCESS) return this
    return InstallLedger(
      records + (app.packageName to record.copy(failures = 0, outcome = InstallOutcome.SUCCESS, detail = null)),
    )
  }

  fun toJson(): String {
    val root = JSONObject()
    for ((packageName, record) in records) {
      root.put(
        packageName,
        JSONObject()
          .put("target", record.target)
          .put("failures", record.failures)
          .put("lastAttemptAtMs", record.lastAttemptAtMs)
          .put("outcome", record.outcome.name)
          .put("detail", record.detail ?: JSONObject.NULL),
      )
    }
    return root.toString()
  }

  companion object {
    private const val MAX_DETAIL = 300

    val EMPTY = InstallLedger(emptyMap())

    /** 读不出来就当没有记录：最坏结果是多试一次，不会卡死。 */
    fun fromJson(json: String?): InstallLedger {
      if (json.isNullOrEmpty()) return EMPTY
      return try {
        val root = JSONObject(json)
        val records = HashMap<String, AttemptRecord>()
        for (packageName in root.keys()) {
          val item = root.optJSONObject(packageName) ?: continue
          val outcome = InstallOutcome.entries.firstOrNull { it.name == item.optString("outcome") } ?: continue
          records[packageName] = AttemptRecord(
            target = item.optString("target"),
            failures = item.optInt("failures", 0),
            lastAttemptAtMs = item.optLong("lastAttemptAtMs", 0),
            outcome = outcome,
            detail = if (item.isNull("detail")) null else item.optString("detail"),
          )
        }
        InstallLedger(records)
      } catch (error: JSONException) {
        EMPTY
      }
    }
  }
}
