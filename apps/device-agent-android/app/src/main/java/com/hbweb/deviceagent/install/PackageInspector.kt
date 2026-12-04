package com.hbweb.deviceagent.install

import android.content.Context
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.content.pm.SigningInfo
import com.hbweb.deviceagent.core.ArchiveFacts
import com.hbweb.deviceagent.core.InstalledApp
import com.hbweb.deviceagent.core.SignerEvidence
import java.io.File
import java.security.MessageDigest

/** 读本机已装应用与安装包文件里的事实（版本、安装者、签名），交给 core 里的规则判断。 */
internal class PackageInspector(private val context: Context) {
  private val packageManager = context.packageManager

  fun installed(packageName: String): InstalledApp? {
    val info = try {
      @Suppress("DEPRECATION")
      packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES)
    } catch (error: PackageManager.NameNotFoundException) {
      return null
    }
    val installer = try {
      packageManager.getInstallSourceInfo(packageName).installingPackageName
    } catch (error: PackageManager.NameNotFoundException) {
      null
    }
    // 多签名或读不出签名时留空：空串不可能出现在任何安装包的证书历史里，后面的校验会拒绝。
    val signer = evidence(info.signingInfo).currentSignerDigests.singleOrNull().orEmpty()
    return InstalledApp(info.longVersionCode, installer, signer)
  }

  /** 解析安装包文件。调用前必须已经核过文件的 SHA-256。读不出来返回 null。 */
  fun archive(file: File): ArchiveFacts? {
    @Suppress("DEPRECATION")
    val info = packageManager.getPackageArchiveInfo(file.path, PackageManager.GET_SIGNING_CERTIFICATES)
      ?: return null
    return ArchiveFacts(info.packageName, info.longVersionCode, evidence(info.signingInfo))
  }

  /** 管家自己当前的签名证书。 */
  fun agentSigner(): String = installed(context.packageName)?.signerSha256.orEmpty()

  private fun evidence(signingInfo: SigningInfo?): SignerEvidence {
    if (signingInfo == null) return SignerEvidence(false, emptySet(), emptySet())
    return if (signingInfo.hasMultipleSigners()) {
      SignerEvidence(true, digests(signingInfo.apkContentsSigners), emptySet())
    } else {
      SignerEvidence(
        hasMultipleSigners = false,
        currentSignerDigests = digests(signingInfo.apkContentsSigners),
        signingCertificateHistory = digests(signingInfo.signingCertificateHistory),
      )
    }
  }

  private fun digests(signatures: Array<Signature>?): Set<String> =
    signatures.orEmpty().map { hex(MessageDigest.getInstance("SHA-256").digest(it.toByteArray()), upper = true) }.toSet()

  companion object {
    /** 整个文件的 SHA-256，小写十六进制。 */
    fun sha256(file: File): String {
      val digest = MessageDigest.getInstance("SHA-256")
      file.inputStream().use { input ->
        val buffer = ByteArray(1 shl 16)
        while (true) {
          val read = input.read(buffer)
          if (read < 0) break
          digest.update(buffer, 0, read)
        }
      }
      return hex(digest.digest(), upper = false)
    }

    private fun hex(bytes: ByteArray, upper: Boolean): String {
      val alphabet = if (upper) "0123456789ABCDEF" else "0123456789abcdef"
      val out = StringBuilder(bytes.size * 2)
      for (byte in bytes) {
        val value = byte.toInt() and 0xFF
        out.append(alphabet[value ushr 4]).append(alphabet[value and 0x0F])
      }
      return out.toString()
    }
  }
}
