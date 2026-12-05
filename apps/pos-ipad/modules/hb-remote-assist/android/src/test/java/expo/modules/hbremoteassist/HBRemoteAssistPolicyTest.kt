package expo.modules.hbremoteassist

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class HBRemoteAssistPolicyTest {
  private val certA = "A".repeat(64)
  private val certB = "B".repeat(64)

  private fun signer(current: String, history: Set<String> = setOf(current)) =
    ClientSignerEvidence(false, setOf(current), history)

  private fun metadata(cert: String = certA) =
    HBRemoteAssistPolicy.metadata("c".repeat(64), 20.0, "1.4.9", cert)

  private fun archive(
    packageName: String = MANAGED_CLIENT_PACKAGE,
    versionCode: Long = 20,
    versionName: String? = "1.4.9",
    signer: ClientSignerEvidence = signer(certA),
  ) = ClientArchiveFacts(packageName, versionCode, versionName, signer)

  private fun codeOf(block: () -> Unit): String =
    (assertThrows(RemoteAssistException::class.java) { block() }).code

  @Test
  fun `only the pinned signer may receive the password`() {
    HBRemoteAssistPolicy.requireTrustedClient(signer(certA), certA)
    assertEquals(
      "REMOTE_ASSIST_INSTALLED_SIGNER_CONFLICT",
      codeOf { HBRemoteAssistPolicy.requireTrustedClient(signer(certB), certA) },
    )
    // 轮换历史里有公司证书但当前签名不是：同样拒绝。
    assertEquals(
      "REMOTE_ASSIST_INSTALLED_SIGNER_CONFLICT",
      codeOf { HBRemoteAssistPolicy.requireTrustedClient(signer(certB, setOf(certA, certB)), certA) },
    )
  }

  @Test
  fun `fresh install with pinned signer passes`() {
    HBRemoteAssistPolicy.validateInstall(metadata(), archive(), installed = null)
  }

  @Test
  fun `colon separated certificate fingerprint is normalized`() {
    val colon = List(32) { "ab" }.joinToString(":")
    assertEquals("AB".repeat(32), HBRemoteAssistPolicy.normalizeCertificateSha256(colon))
  }

  @Test
  fun `official or other package is rejected`() {
    assertEquals(
      "REMOTE_ASSIST_PACKAGE_MISMATCH",
      codeOf { HBRemoteAssistPolicy.validateInstall(metadata(), archive(packageName = OFFICIAL_CLIENT_PACKAGE), null) },
    )
  }

  @Test
  fun `version code and name must match server metadata`() {
    assertEquals(
      "REMOTE_ASSIST_VERSION_MISMATCH",
      codeOf { HBRemoteAssistPolicy.validateInstall(metadata(), archive(versionCode = 19), null) },
    )
    assertEquals(
      "REMOTE_ASSIST_VERSION_NAME_MISMATCH",
      codeOf { HBRemoteAssistPolicy.validateInstall(metadata(), archive(versionName = "1.5.0"), null) },
    )
  }

  @Test
  fun `archive signed by another certificate is rejected`() {
    assertEquals(
      "REMOTE_ASSIST_SIGNER_MISMATCH",
      codeOf { HBRemoteAssistPolicy.validateInstall(metadata(), archive(signer = signer(certB)), null) },
    )
  }

  @Test
  fun `upgrade requires newer version and compatible installed signer`() {
    HBRemoteAssistPolicy.validateInstall(metadata(), archive(), InstalledClientFacts(10, signer(certA)))
    assertEquals(
      "REMOTE_ASSIST_VERSION_NOT_NEWER",
      codeOf { HBRemoteAssistPolicy.validateInstall(metadata(), archive(), InstalledClientFacts(20, signer(certA))) },
    )
    assertEquals(
      "REMOTE_ASSIST_INSTALLED_SIGNER_CONFLICT",
      codeOf { HBRemoteAssistPolicy.validateInstall(metadata(), archive(), InstalledClientFacts(10, signer(certB))) },
    )
  }

  @Test
  fun `rotated signer history allows upgrade from the old certificate`() {
    HBRemoteAssistPolicy.validateInstall(
      metadata(),
      archive(signer = signer(certA, history = setOf(certB, certA))),
      InstalledClientFacts(10, signer(certB)),
    )
  }

  @Test
  fun `malformed metadata is rejected before touching the file`() {
    assertEquals(
      "REMOTE_ASSIST_METADATA_INVALID",
      codeOf { HBRemoteAssistPolicy.metadata("xyz", 20.0, "1.4.9", certA) },
    )
    assertEquals(
      "REMOTE_ASSIST_METADATA_INVALID",
      codeOf { HBRemoteAssistPolicy.metadata("c".repeat(64), 1.5, "1.4.9", certA) },
    )
    assertEquals(
      "REMOTE_ASSIST_METADATA_INVALID",
      codeOf { HBRemoteAssistPolicy.metadata("c".repeat(64), 20.0, " 1.4.9", certA) },
    )
  }

  @Test
  fun `cashier link only passes plain store and device codes to the device agent`() {
    assertEquals(
      CashierLink("1042", "POS_1042_0047"),
      HBRemoteAssistPolicy.cashierLink("1042", "POS_1042_0047"),
    )
    // 空值、空白、路径或控制字符、超长：一律拒绝，不把任意字符串交给别的应用。
    for ((store, device) in listOf(
      "" to "POS_1042_0047",
      "1042" to "",
      " 1042" to "POS_1042_0047",
      "1042" to "POS 1042",
      "1042" to "../POS",
      "1042" to "POS\n1042",
      "1042" to "P".repeat(65),
    )) {
      assertEquals("REMOTE_ASSIST_LINK_INVALID", codeOf { HBRemoteAssistPolicy.cashierLink(store, device) })
    }
  }
}
