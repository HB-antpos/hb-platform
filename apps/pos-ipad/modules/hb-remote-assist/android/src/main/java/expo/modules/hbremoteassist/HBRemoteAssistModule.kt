package expo.modules.hbremoteassist

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import java.io.File
import java.security.MessageDigest
import java.util.Locale

private const val APK_MIME_TYPE = "application/vnd.android.package-archive"

internal class InstallClientRequestRecord : Record {
  @Field var expectedSha256Hex: String = ""
  @Field var expectedVersionCode: Double = 0.0
  @Field var expectedVersionName: String = ""
  @Field var expectedSigningCertificateSha256: String = ""
}

/**
 * 安卓平板「远程协助」：检测 / 安装 / 打开公司定制版 RustDesk（默认连自建服务器）。
 *
 * - 只认 MANAGED_CLIENT_PACKAGE 一个包；安装包只能是 cacheDir/hb-remote-assist/hb-rustdesk.apk。
 * - 安装前核对服务端下发的 SHA-256、版本号、版本名和签名证书，才交给系统安装器；
 *   系统安装器仍会让店员点「安装」，这一步 Android 不允许 App 跳过。
 */
class HBRemoteAssistModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HBRemoteAssist")

    AsyncFunction("getClientStatus") {
      val packageManager = requireContext().packageManager
      val managed = readInstalledPackage(packageManager, MANAGED_CLIENT_PACKAGE)
      val official = readInstalledPackage(packageManager, OFFICIAL_CLIENT_PACKAGE)
      val managedSigner = managed?.let { info ->
        runCatching { readSignerEvidence(info, "已安装 RustDesk") }.getOrNull()
      }
      mapOf(
        "installed" to (managed != null),
        "versionCode" to managed?.longVersionCode?.toDouble(),
        "versionName" to managed?.versionName,
        // 多签名或读不出时给 null，JS 据此按「签名未知」处理，安装时原生层还会再拦一次。
        "signingCertificateSha256" to managedSigner
          ?.takeIf { !it.hasMultipleSigners }
          ?.currentSignerDigests
          ?.singleOrNull(),
        "officialClientInstalled" to (official != null),
      )
    }

    AsyncFunction("getInstallPermissionStatus") {
      if (requireContext().packageManager.canRequestPackageInstalls()) "granted" else "denied"
    }

    AsyncFunction("openInstallPermissionSettings") {
      val context = requireContext()
      val intent = Intent(
        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
        Uri.parse("package:${context.packageName}"),
      ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      if (intent.resolveActivity(context.packageManager) == null) {
        throw RemoteAssistException(
          "REMOTE_ASSIST_PERMISSION_SETTINGS_UNAVAILABLE",
          "系统没有提供「安装未知应用」授权设置页。",
        )
      }
      context.startActivity(intent)
    }

    AsyncFunction("removeDownloadedClient") {
      val file = clientApkFile(requireContext())
      if (file.exists() && !file.delete()) {
        throw RemoteAssistException("REMOTE_ASSIST_CLEANUP_FAILED", "无法清理远程协助安装包。")
      }
    }

    // 整包 SHA-256 与解析 APK 要读几十 MB，移出 Expo 共享异步队列，避免卡住收银员授权读取等调用。
    AsyncFunction("installVerifiedClient") Coroutine { request: InstallClientRequestRecord ->
      runInterruptible(Dispatchers.IO) { installVerifiedClient(request) }
    }

    AsyncFunction("launchClient") {
      val context = requireContext()
      val intent = context.packageManager.getLaunchIntentForPackage(MANAGED_CLIENT_PACKAGE)
        ?: throw RemoteAssistException("REMOTE_ASSIST_CLIENT_NOT_INSTALLED", "远程协助（RustDesk）尚未安装。")
      context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
  }

  private fun installVerifiedClient(request: InstallClientRequestRecord): Map<String, Any> {
    val context = requireContext()
    val metadata = HBRemoteAssistPolicy.metadata(
      request.expectedSha256Hex,
      request.expectedVersionCode,
      request.expectedVersionName,
      request.expectedSigningCertificateSha256,
    )
    val apk = clientApkFile(context)
    if (!apk.isFile || apk.length() !in 1..MAX_CLIENT_APK_SIZE_BYTES) {
      throw RemoteAssistException("REMOTE_ASSIST_FILE_INVALID", "远程协助安装包不存在、为空或过大。")
    }
    validateSha256(apk, metadata.expectedSha256Hex)
    val archive = readArchiveInfo(context.packageManager, apk)
    val installed = readInstalledPackage(context.packageManager, MANAGED_CLIENT_PACKAGE)
    HBRemoteAssistPolicy.validateInstall(
      metadata = metadata,
      archive = ClientArchiveFacts(
        packageName = archive.packageName,
        versionCode = archive.longVersionCode,
        versionName = archive.versionName,
        signer = readSignerEvidence(archive, "安装包"),
      ),
      installed = installed?.let {
        InstalledClientFacts(it.longVersionCode, readSignerEvidence(it, "已安装 RustDesk"))
      },
    )
    if (!context.packageManager.canRequestPackageInstalls()) {
      throw RemoteAssistException(
        "REMOTE_ASSIST_INSTALL_PERMISSION_REQUIRED",
        "系统尚未允许 HB POS 安装应用，请先在设置里打开「安装未知应用」。",
      )
    }
    val contentUri = FileProvider.getUriForFile(
      context,
      "${context.packageName}.hbremoteassist.fileprovider",
      apk,
    )
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(contentUri, APK_MIME_TYPE)
      clipData = ClipData.newRawUri("HB remote assist", contentUri)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    if (intent.resolveActivity(context.packageManager) == null) {
      throw RemoteAssistException("REMOTE_ASSIST_INSTALLER_UNAVAILABLE", "系统安装器不可用。")
    }
    context.startActivity(intent)
    return mapOf("launched" to true, "versionCode" to metadata.expectedVersionCode.toDouble())
  }

  private fun requireContext(): Context =
    appContext.reactContext?.applicationContext
      ?: throw RemoteAssistException("REMOTE_ASSIST_CONTEXT_UNAVAILABLE", "Android 应用上下文不可用。")

  private fun clientApkFile(context: Context): File =
    File(File(context.cacheDir, CLIENT_APK_DIRECTORY), CLIENT_APK_FILE_NAME).canonicalFile

  private fun readInstalledPackage(packageManager: PackageManager, packageName: String): PackageInfo? =
    try {
      val flags = PackageManager.GET_SIGNING_CERTIFICATES
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(flags.toLong()))
      } else {
        @Suppress("DEPRECATION")
        packageManager.getPackageInfo(packageName, flags)
      }
    } catch (_: PackageManager.NameNotFoundException) {
      null
    }

  private fun readArchiveInfo(packageManager: PackageManager, file: File): PackageInfo {
    // Android 10（API 29）的 getPackageArchiveInfo 只在带 GET_SIGNATURES 时才收集证书，否则 signingInfo 恒为 null。
    val flags = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      @Suppress("DEPRECATION")
      PackageManager.GET_SIGNING_CERTIFICATES or PackageManager.GET_SIGNATURES
    } else {
      PackageManager.GET_SIGNING_CERTIFICATES
    }
    val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      packageManager.getPackageArchiveInfo(file.absolutePath, PackageManager.PackageInfoFlags.of(flags.toLong()))
    } else {
      @Suppress("DEPRECATION")
      packageManager.getPackageArchiveInfo(file.absolutePath, flags)
    }
    return info ?: throw RemoteAssistException("REMOTE_ASSIST_ARCHIVE_INVALID", "下载的文件不是可解析的 Android 安装包。")
  }

  private fun readSignerEvidence(info: PackageInfo, source: String): ClientSignerEvidence {
    val signingInfo = info.signingInfo ?: throw signerUnreadable(source)
    val hasMultipleSigners = signingInfo.hasMultipleSigners()
    val current = signingInfo.apkContentsSigners ?: throw signerUnreadable(source)
    val history = if (hasMultipleSigners) {
      emptyArray()
    } else {
      signingInfo.signingCertificateHistory ?: throw signerUnreadable(source)
    }
    return ClientSignerEvidence(
      hasMultipleSigners = hasMultipleSigners,
      currentSignerDigests = digest(current, source),
      signingCertificateHistory = digest(history, source),
    )
  }

  private fun digest(signatures: Array<out Signature>, source: String): Set<String> =
    signatures.mapTo(linkedSetOf()) { signature ->
      val bytes = signature.toByteArray()
      if (bytes.isEmpty()) throw signerUnreadable(source)
      MessageDigest.getInstance("SHA-256").digest(bytes)
        .joinToString("") { "%02X".format(Locale.US, it.toInt() and 0xFF) }
    }

  private fun signerUnreadable(source: String) = RemoteAssistException(
    "REMOTE_ASSIST_SIGNER_UNREADABLE",
    "无法读取${source}的签名证书。",
  )

  private fun validateSha256(file: File, expectedHex: String) {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().buffered().use { input ->
      val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
      while (true) {
        val count = input.read(buffer)
        if (count < 0) break
        digest.update(buffer, 0, count)
      }
    }
    val expected = ByteArray(expectedHex.length / 2) { index ->
      expectedHex.substring(index * 2, index * 2 + 2).toInt(16).toByte()
    }
    if (!MessageDigest.isEqual(digest.digest(), expected)) {
      throw RemoteAssistException("REMOTE_ASSIST_SHA256_MISMATCH", "安装包 SHA-256 与服务器登记的不一致。")
    }
  }
}
