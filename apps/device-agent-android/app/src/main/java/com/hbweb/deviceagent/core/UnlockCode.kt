package com.hbweb.deviceagent.core

import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.json.JSONException
import org.json.JSONObject

/** 应答码能换到的动作。[wire] 编进应答码里，店员改不了；与主后台的取值一致。 */
enum class UnlockAction(val wire: String, val maintenanceMinutes: Int) {
  MAINTENANCE_15("maintenance15", 15),
  MAINTENANCE_60("maintenance60", 60),
  MAINTENANCE_240("maintenance240", 240),
  /** 完全退出锁机，直到下一次成功同步后按总部策略恢复。 */
  SUSPEND("suspend", 0),
}

/**
 * 一次性应答码（店里离线时解锁用；用户 12-06 定：只做应答码，不做固定口令）。
 *
 * 应答码 = HMAC-SHA256(本机凭据的 SHA-256, "hb-kiosk-unlock:v1:" + 口令 + ":" + 动作) 按 RFC 4226 的
 * 动态截取取 8 位十进制数。总部库里存的正是本机凭据的 SHA-256（KeyHash），管家手里有凭据原文，
 * 两边不用新增任何密钥、也不用联网。算法与主后台逐字节一致，两边的单元测试用同一组测试向量。
 */
object UnlockCode {
  /** 口令的字母表与开通码相同：去掉容易看错的 0、1、I、O。 */
  const val ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
  const val CHALLENGE_LENGTH = 8
  const val CODE_LENGTH = 8
  private const val PREFIX = "hb-kiosk-unlock:v1:"

  fun newChallenge(random: SecureRandom = SecureRandom()): String =
    String(CharArray(CHALLENGE_LENGTH) { ALPHABET[random.nextInt(ALPHABET.length)] })

  fun code(deviceKey: String, challenge: String, action: UnlockAction): String {
    val key = MessageDigest.getInstance("SHA-256").digest(deviceKey.toByteArray(Charsets.UTF_8))
    val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key, "HmacSHA256")) }
    val hash = mac.doFinal("$PREFIX$challenge:${action.wire}".toByteArray(Charsets.UTF_8))
    val offset = hash[hash.size - 1].toInt() and 0x0F
    val binary = ((hash[offset].toInt() and 0x7F) shl 24) or
      ((hash[offset + 1].toInt() and 0xFF) shl 16) or
      ((hash[offset + 2].toInt() and 0xFF) shl 8) or
      (hash[offset + 3].toInt() and 0xFF)
    return (binary % 100_000_000).toString().padStart(CODE_LENGTH, '0')
  }

  /** 店员输入的应答码对得上哪个动作；都对不上为 null。逐个动作做定长比较，不提前退出。 */
  fun match(deviceKey: String, challenge: String, input: String): UnlockAction? {
    val typed = input.filter { it.isDigit() }
    if (typed.length != CODE_LENGTH) return null
    var matched: UnlockAction? = null
    for (action in UnlockAction.entries) {
      val expected = code(deviceKey, challenge, action)
      if (MessageDigest.isEqual(expected.toByteArray(), typed.toByteArray())) matched = action
    }
    return matched
  }
}

/**
 * 桌面页上「管理员解锁」的口令状态：10 分钟内有效、用一次就换；连输错 5 次冷却 10 分钟。
 * 整份落盘，进程被杀也不能靠重开页面绕过冷却。
 */
data class UnlockChallenge(
  val challenge: String? = null,
  val issuedAtMs: Long = 0,
  val failures: Int = 0,
  val cooldownUntilMs: Long = 0,
) {
  fun isValid(nowMs: Long): Boolean = challenge != null && nowMs in issuedAtMs until issuedAtMs + VALID_MS

  fun coolingDown(nowMs: Long): Boolean = nowMs < cooldownUntilMs

  /** 当前还有效就沿用，过期或用过了就换一个新口令。冷却期内不发口令。 */
  fun current(nowMs: Long, newChallenge: () -> String): UnlockChallenge = when {
    coolingDown(nowMs) -> this
    isValid(nowMs) -> this
    else -> copy(challenge = newChallenge(), issuedAtMs = nowMs)
  }

  /** 应答码对上了：作废这个口令（用一次就换），清掉错误计数。 */
  fun consumed(): UnlockChallenge = UnlockChallenge(cooldownUntilMs = cooldownUntilMs)

  /** 输错一次；第 5 次进入冷却并作废口令。 */
  fun failed(nowMs: Long): UnlockChallenge {
    val count = failures + 1
    return if (count >= MAX_FAILURES) UnlockChallenge(cooldownUntilMs = nowMs + COOLDOWN_MS) else copy(failures = count)
  }

  fun toJson(): String = JSONObject()
    .put("challenge", challenge ?: JSONObject.NULL)
    .put("issuedAtMs", issuedAtMs)
    .put("failures", failures)
    .put("cooldownUntilMs", cooldownUntilMs)
    .toString()

  companion object {
    const val VALID_MS = 10 * 60 * 1000L
    const val COOLDOWN_MS = 10 * 60 * 1000L
    const val MAX_FAILURES = 5

    fun fromJson(json: String?): UnlockChallenge {
      if (json == null) return UnlockChallenge()
      return try {
        val item = JSONObject(json)
        UnlockChallenge(
          challenge = if (item.isNull("challenge")) null else item.optString("challenge").ifEmpty { null },
          issuedAtMs = item.optLong("issuedAtMs", 0),
          failures = item.optInt("failures", 0),
          cooldownUntilMs = item.optLong("cooldownUntilMs", 0),
        )
      } catch (error: JSONException) {
        UnlockChallenge()
      }
    }
  }
}
