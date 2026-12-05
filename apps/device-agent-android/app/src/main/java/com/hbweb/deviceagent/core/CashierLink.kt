package com.hbweb.deviceagent.core

/**
 * 本机收银 App 报上来的收银机身份：门店号与设备号。
 * 只用来让总部在列表里把「受管平板」和收银机对上号、选放量范围，不是任何授权依据。
 */
data class CashierLink(val storeCode: String, val deviceCode: String, val reportedAtMs: Long)

/** 本机接口对一次调用的裁决。 */
sealed interface CashierLinkDecision {
  data class Accepted(val link: CashierLink) : CashierLinkDecision

  /** code 回给调用方，方便收银 App 那边排查；不带任何本机信息。 */
  data class Rejected(val code: String) : CashierLinkDecision
}

/**
 * 本机接口的规则，不依赖安卓框架，方便单测。
 *
 * 接口是导出的（收银 App 要能调到），所以调用方身份在这里核对：
 * 包名必须是收银 App，且它当前的签名证书在管家内置名单里——同名的假包签不出这张证书。
 */
object CashierLinkRules {
  const val METHOD = "linkCashier"
  const val KEY_STORE_CODE = "storeCode"
  const val KEY_DEVICE_CODE = "deviceCode"

  const val REJECT_CALLER = "CALLER_REJECTED"
  const val REJECT_INVALID = "INVALID_LINK"

  /** 门店号（如 1042）与设备号（如 POS_1042_0047）：字母、数字、下划线、连字符，最长 64。 */
  private val CODE = Regex("^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")

  /**
   * @param callerPackage 系统核对过的调用方包名；拿不到为 null。
   * @param callerSigner 调用方包当前的签名证书 SHA-256（大写十六进制）；多签名或读不出为空串。
   */
  fun decide(
    callerPackage: String?,
    callerSigner: String,
    storeCode: String?,
    deviceCode: String?,
    nowMs: Long,
  ): CashierLinkDecision {
    val rule = ManagedPackages.find(ManagedPackages.CASHIER)?.signer as? SignerRule.Pinned
    if (callerPackage != ManagedPackages.CASHIER || rule == null || callerSigner !in rule.sha256) {
      return CashierLinkDecision.Rejected(REJECT_CALLER)
    }
    if (storeCode == null || deviceCode == null || !CODE.matches(storeCode) || !CODE.matches(deviceCode)) {
      return CashierLinkDecision.Rejected(REJECT_INVALID)
    }
    return CashierLinkDecision.Accepted(CashierLink(storeCode, deviceCode, nowMs))
  }
}
