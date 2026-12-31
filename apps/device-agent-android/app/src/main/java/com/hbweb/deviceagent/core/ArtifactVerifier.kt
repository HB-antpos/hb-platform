package com.hbweb.deviceagent.core

/** 从安装包或已装应用里读出来的签名证据。摘要都是大写十六进制 SHA-256。 */
data class SignerEvidence(
  val hasMultipleSigners: Boolean,
  val currentSignerDigests: Set<String>,
  /** 证书轮换历史（含当前证书）；多签名时为空。 */
  val signingCertificateHistory: Set<String>,
)

/** 下载下来的安装包里实际读到的内容。 */
data class ArchiveFacts(
  val packageName: String,
  val versionCode: Long,
  val signer: SignerEvidence,
)

enum class ArtifactRejection {
  SHA256_MISMATCH,
  PACKAGE_MISMATCH,
  VERSION_MISMATCH,
  DOWNGRADE,
  SIGNER_UNREADABLE,
  SIGNER_MISMATCH,
}

/**
 * 提交安装前的四项校验：文件 SHA-256、包名、版本号（与策略一致且不降级）、签名证书。
 * 任何一项不过都不安装。规则沿用 hb-app-installer 的 HBAppInstallerSignerPolicy，
 * 区别是这里的受管应用都是单签名，所以多签名一律拒绝。
 */
object ArtifactVerifier {
  private val DIGEST = Regex("^[A-F0-9]{64}$")

  /**
   * @param installed 本机已装的同名应用；没装为 null。
   * @param agentSigner 管家自己当前的签名证书，用于 [SignerRule.SameAsAgent]。
   * @return 通过返回 null。
   */
  fun check(
    app: AppPolicy,
    rule: ManagedPackage,
    fileSha256: String,
    archive: ArchiveFacts,
    installed: InstalledApp?,
    agentSigner: String,
  ): ArtifactRejection? {
    if (!fileSha256.equals(app.sha256, ignoreCase = true)) return ArtifactRejection.SHA256_MISMATCH
    if (archive.packageName != app.packageName || archive.packageName != rule.packageName) {
      return ArtifactRejection.PACKAGE_MISMATCH
    }
    if (archive.versionCode != app.versionCode) return ArtifactRejection.VERSION_MISMATCH
    if (installed != null && archive.versionCode < installed.versionCode) {
      return ArtifactRejection.DOWNGRADE
    }
    return checkSigner(rule, archive.signer, installed, agentSigner)
  }

  private fun checkSigner(
    rule: ManagedPackage,
    signer: SignerEvidence,
    installed: InstalledApp?,
    agentSigner: String,
  ): ArtifactRejection? {
    val readable = !signer.hasMultipleSigners &&
      signer.currentSignerDigests.size == 1 &&
      signer.currentSignerDigests.all(DIGEST::matches) &&
      signer.signingCertificateHistory.all(DIGEST::matches) &&
      signer.currentSignerDigests.single() in signer.signingCertificateHistory
    if (!readable) return ArtifactRejection.SIGNER_UNREADABLE

    val current = signer.currentSignerDigests.single()
    val allowed = when (val expected = rule.signer) {
      is SignerRule.Pinned -> current in expected.sha256
      // 管家的证书一旦发出永远不换，所以要求完全相同，不接受轮换。
      SignerRule.SameAsAgent -> current == agentSigner
    }
    if (!allowed) return ArtifactRejection.SIGNER_MISMATCH

    // 覆盖安装时，已装版本的证书必须出现在新包的证书历史里，否则系统也会拒绝；提前给出明确原因。
    if (installed != null && installed.signerSha256 !in signer.signingCertificateHistory) {
      return ArtifactRejection.SIGNER_MISMATCH
    }
    return null
  }
}
