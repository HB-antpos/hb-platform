package com.hbweb.deviceagent.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class DownloadAndMessagesTest {
  private val server = "https://hotbargain.vip"

  private fun app(url: String?, packageName: String = ManagedPackages.CASHIER) = AppPolicy(
    packageName = packageName,
    versionCode = 22,
    sha256 = "c".repeat(64),
    url = url,
    blockUninstall = true,
    runtimePermissions = emptyList(),
    reinstallIfForeignInstaller = false,
  )

  // ---- 下载来源 ----

  @Test
  fun `没给地址时走凭管家凭据下载的接口`() {
    val target = DownloadSource.resolve(app(null, ManagedPackages.RUSTDESK), server, allowCleartextServer = false)
    assertEquals("$server/api/device-agent/artifacts/com.hbweb.rustdesk", target.url)
    assertTrue(target.sendCredential)
  }

  @Test
  fun `对象存储桶可以下载但不带凭据 总部接口带凭据`() {
    val bucket = "${DownloadSource.ARTIFACT_BUCKET_ORIGIN}/mobile-app-builds/pos-ipad/production/x.apk"
    val fromBucket = DownloadSource.resolve(app(bucket), server, allowCleartextServer = false)
    assertEquals(bucket, fromBucket.url)
    assertFalse(fromBucket.sendCredential)

    val fromServer = DownloadSource.resolve(app("$server/files/x.apk"), server, allowCleartextServer = false)
    assertTrue(fromServer.sendCredential)
  }

  @Test
  fun `其它来源一律不下`() {
    val rejected = listOf(
      "https://evil.example/x.apk",
      // 明文、冒充主机名、带账号口令、换端口，都不算可信来源。
      "http://hotbargain.vip/x.apk",
      "https://hotbargain.vip.evil.example/x.apk",
      "https://hotbargain.vip@evil.example/x.apk",
      "https://hotbargain.vip:8443/x.apk",
      "file:///sdcard/x.apk",
      "not a url",
    )
    for (url in rejected) {
      assertThrows(url, UntrustedDownloadException::class.java) {
        DownloadSource.resolve(app(url), server, allowCleartextServer = false)
      }
    }
  }

  @Test
  fun `只有调试包允许总部接口是局域网明文地址`() {
    val local = "http://192.168.31.10:8765"
    assertThrows(UntrustedDownloadException::class.java) {
      DownloadSource.resolve(app(null), local, allowCleartextServer = false)
    }
    val target = DownloadSource.resolve(app("$local/files/x.apk"), "$local/", allowCleartextServer = true)
    assertEquals("$local/files/x.apk", target.url)
    assertTrue(target.sendCredential)
  }

  @Test
  fun `来源比较不受大小写和默认端口影响`() {
    assertEquals("https://hotbargain.vip", DownloadSource.originOf("HTTPS://HotBargain.VIP:443/a/b?c=d"))
    assertEquals("http://192.168.31.10:8765", DownloadSource.originOf("http://192.168.31.10:8765/x"))
    assertNull(DownloadSource.originOf("https://hotbargain.vip/x#frag"))
  }

  // ---- 开通参数与接口报文 ----

  @Test
  fun `开通参数没有令牌就不算数`() {
    assertNull(EnrollmentParams.from(mapOf(EnrollmentParams.KEY_STORE to "1042")))
    assertNull(EnrollmentParams.from(mapOf(EnrollmentParams.KEY_TOKEN to "   ")))

    val params = EnrollmentParams.from(
      mapOf(
        EnrollmentParams.KEY_TOKEN to " abc ",
        EnrollmentParams.KEY_STORE to "1042",
        EnrollmentParams.KEY_SERVER to "http://192.168.31.10:8765/",
      ),
    )!!
    assertEquals(EnrollmentParams("abc", "1042", "http://192.168.31.10:8765"), params)
  }

  @Test
  fun `登记响应包不包 data 都认 缺凭据不算成功`() {
    val wrapped = AgentMessages.parseEnrollment("""{"code":0,"data":{"deviceId":"d1","deviceKey":"k1","storeCode":"1042"}}""")
    assertEquals(EnrollmentResult("d1", "k1", "1042"), wrapped)
    assertEquals(EnrollmentResult("d1", "k1", null), AgentMessages.parseEnrollment("""{"deviceId":"d1","deviceKey":"k1"}"""))
    assertNull(AgentMessages.parseEnrollment("""{"data":{"deviceId":"d1"}}"""))
    assertNull(AgentMessages.parseEnrollment("<html>502</html>"))
  }

  @Test
  fun `策略响应去掉外层 data 后可以直接解析`() {
    val body = AgentMessages.policyBody("""{"data":{"policyVersion":7}}""")!!
    assertEquals(7, PolicyParser.parse(body).policyVersion)
    assertEquals(7, PolicyParser.parse(AgentMessages.policyBody("""{"policyVersion":7}""")!!).policyVersion)
    assertNull(AgentMessages.policyBody("oops"))
  }

  @Test
  fun `心跳带上各应用现状与没装上的原因`() {
    val heartbeat = Heartbeat(
      agentVersionCode = 1,
      agentVersionName = "0.1.0",
      isDeviceOwner = true,
      appliedPolicyVersion = 3,
      androidRelease = "16",
      sdkInt = 36,
      securityPatch = "2026-11-01",
      manufacturer = "LENOVO",
      model = "TB373FU",
      serialNumber = null,
      apps = listOf(
        AppStatus(
          ManagedPackages.CASHIER, 21, ManagedPackages.AGENT, 22, InstallOutcome.BLOCKED_BY_VERIFIER, "Install not allowed", 2, 123,
          upgradeWindow = UpgradeWindow(1320, 1380),
          waitingForUpgradeWindow = true,
        ),
        AppStatus(ManagedPackages.RUSTDESK, null, null, 6707, null, null, 0, 0),
      ),
      policyProblems = listOf("kiosk：已忽略"),
      sentAtMs = 99,
    )

    val json = JSONObject(AgentMessages.heartbeat(heartbeat))
    assertTrue(json.getBoolean("isDeviceOwner"))
    assertEquals(3, json.getLong("appliedPolicyVersion"))
    assertTrue(json.isNull("serialNumber"))
    val cashier = json.getJSONArray("apps").getJSONObject(0)
    assertEquals("BLOCKED_BY_VERIFIER", cashier.getString("lastOutcome"))
    assertEquals(21, cashier.getLong("installedVersionCode"))
    assertTrue(json.getJSONArray("apps").getJSONObject(1).isNull("installedVersionCode"))
    // 升级时间段与「在等时间段」：没有限制的应用明确写 null / false，总部不用猜。
    assertEquals(1320, cashier.getJSONObject("upgradeWindow").getInt("startMinutes"))
    assertEquals(1380, cashier.getJSONObject("upgradeWindow").getInt("endMinutes"))
    assertTrue(cashier.getBoolean("waitingForUpgradeWindow"))
    assertTrue(json.getJSONArray("apps").getJSONObject(1).isNull("upgradeWindow"))
    assertFalse(json.getJSONArray("apps").getJSONObject(1).getBoolean("waitingForUpgradeWindow"))
    assertEquals("kiosk：已忽略", json.getJSONArray("policyProblems").getString(0))

    // 登记请求里带同一份设备信息，令牌在最外层。
    val enroll = JSONObject(AgentMessages.enrollmentRequest(EnrollmentParams("tok", "1042", null), heartbeat))
    assertEquals("tok", enroll.getString("token"))
    assertEquals("1042", enroll.getString("storeCode"))
    assertEquals("TB373FU", enroll.getJSONObject("device").getString("model"))
  }
}
