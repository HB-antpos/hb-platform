package com.hbweb.deviceagent.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CashierLinkTest {
  /** 收银 App 正式签名证书，与 ManagedPackages 里钉住的一致。 */
  private val cashierSigner = "75B81BA2E657248C68A7913351A32A971ACD1234D87F81FBFC429BB6B2DE4EA9"

  private fun decide(
    caller: String? = ManagedPackages.CASHIER,
    signer: String = cashierSigner,
    store: String? = "1042",
    device: String? = "POS_1042_0047",
  ) = CashierLinkRules.decide(caller, signer, store, device, nowMs = 777)

  @Test
  fun `公司签名的收银 App 报上来的门店号与设备号被记下`() {
    assertEquals(
      CashierLinkDecision.Accepted(CashierLink("1042", "POS_1042_0047", 777)),
      decide(),
    )
  }

  @Test
  fun `别的包、拿不到包名、签名不对的同名包一律拒绝`() {
    val rejected = CashierLinkDecision.Rejected(CashierLinkRules.REJECT_CALLER)
    assertEquals(rejected, decide(caller = "com.example.other"))
    assertEquals(rejected, decide(caller = null))
    // RustDesk 也是受管应用，但这个接口只认收银 App。
    assertEquals(rejected, decide(caller = ManagedPackages.RUSTDESK))
    assertEquals(rejected, decide(signer = "A".repeat(64)))
    // 多签名或读不出签名时传进来的是空串。
    assertEquals(rejected, decide(signer = ""))
  }

  @Test
  fun `形状不对的门店号或设备号不落盘`() {
    val rejected = CashierLinkDecision.Rejected(CashierLinkRules.REJECT_INVALID)
    assertEquals(rejected, decide(store = null))
    assertEquals(rejected, decide(device = null))
    assertEquals(rejected, decide(store = ""))
    assertEquals(rejected, decide(device = "POS 1042"))
    assertEquals(rejected, decide(device = "../etc"))
    assertEquals(rejected, decide(device = "P".repeat(65)))
  }

  @Test
  fun `心跳带上收银机身份，没报过时明确为空`() {
    fun heartbeat(link: CashierLink?) = Heartbeat(
      agentVersionCode = 1,
      agentVersionName = "0.1.0",
      isDeviceOwner = true,
      appliedPolicyVersion = null,
      androidRelease = "16",
      sdkInt = 36,
      securityPatch = "2026-11-01",
      manufacturer = "LENOVO",
      model = "TB373FU",
      serialNumber = null,
      apps = emptyList(),
      policyProblems = emptyList(),
      sentAtMs = 99,
      cashier = link,
    )

    val linked = JSONObject(AgentMessages.heartbeat(heartbeat(CashierLink("1042", "POS_1042_0047", 777))))
      .getJSONObject("cashier")
    assertEquals("1042", linked.getString("storeCode"))
    assertEquals("POS_1042_0047", linked.getString("deviceCode"))
    assertEquals(777, linked.getLong("reportedAtMs"))

    assertTrue(JSONObject(AgentMessages.heartbeat(heartbeat(null))).isNull("cashier"))
  }
}
