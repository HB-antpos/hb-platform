package expo.modules.hbremoteassist

import android.app.KeyguardManager
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.net.Uri
import android.os.Build
import android.os.Bundle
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

internal class ProvisioningRequestRecord : Record {
  @Field var expectedSigningCertificateSha256: String = ""
}

internal class ProvisionClientRequestRecord : Record {
  @Field var expectedSigningCertificateSha256: String = ""
  @Field var password: String = ""
}

/**
 * 安卓平板「远程协助」：检测 / 安装 / 打开公司定制版 RustDesk（默认连自建服务器），
 * 以及通过它的登记服务设固定密码、读取 ID 与就绪状态。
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

    // 型号用于中心列表展示；锁屏设了 PIN / 密码 / 图案时总部无法远程解锁（系统把密码框遮黑）。
    AsyncFunction("getDeviceInfo") {
      val keyguard = requireContext().getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
      mapOf("model" to Build.MODEL.orEmpty(), "deviceSecure" to keyguard.isDeviceSecure)
    }

    AsyncFunction("getProvisioningStatus") Coroutine { request: ProvisioningRequestRecord ->
      requireTrustedClient(request.expectedSigningCertificateSha256)
      provisioningReply(
        HBRemoteAssistProvisioningClient.request(requireContext(), PROVISIONING_MSG_STATUS, Bundle()),
      )
    }

    AsyncFunction("provisionClient") Coroutine { request: ProvisionClientRequestRecord ->
      requireTrustedClient(request.expectedSigningCertificateSha256)
      val data = Bundle().apply { putString("password", request.password) }
      provisioningReply(
        HBRemoteAssistProvisioningClient.request(requireContext(), PROVISIONING_MSG_PROVISION, data),
      )
    }

    // ---- 一键设置（需要 hb7 及以后的 RustDesk，协议 2）----

    // 拉起 RustDesk 的一键设置页：依次弹「忽略电池优化」对话框与悬浮窗设置页，办完自行结束。
    // 安卓只允许应用为自己弹电池优化对话框，所以必须由 RustDesk 自己来；先核对签名再启动，
    // 免得把控制权交给同名的别的包。
    AsyncFunction("launchClientSetup") { request: ProvisioningRequestRecord ->
      requireTrustedClient(request.expectedSigningCertificateSha256)
      val context = requireContext()
      val intent = Intent()
        .setClassName(MANAGED_CLIENT_PACKAGE, SETUP_ACTIVITY_CLASS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      if (intent.resolveActivity(context.packageManager) == null) {
        throw RemoteAssistException(
          "REMOTE_ASSIST_SETUP_UNAVAILABLE",
          "已装的公司版 RustDesk 版本过旧，没有一键设置页，请先更新远程协助。",
        )
      }
      context.startActivity(intent)
    }

    // 无障碍（远程点按）只能由用户在系统设置里打开，这里只负责把设置页拉起来。
    AsyncFunction("openClientAccessibilitySettings") {
      val context = requireContext()
      val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      if (intent.resolveActivity(context.packageManager) == null) {
        throw RemoteAssistException("REMOTE_ASSIST_SETTINGS_UNAVAILABLE", "系统没有提供无障碍设置页。")
      }
      context.startActivity(intent)
    }

    // 启动远程服务并弹录屏授权；缺悬浮窗 / 电池优化时 RustDesk 会回 PERMISSIONS_MISSING，
    // 由 provisioningReply 抛成 REMOTE_ASSIST_PROVISIONING_PERMISSIONS_MISSING，JS 据此回到权限那一步。
    AsyncFunction("startClientService") Coroutine { request: ProvisioningRequestRecord ->
      requireTrustedClient(request.expectedSigningCertificateSha256)
      provisioningReply(
        HBRemoteAssistProvisioningClient.request(requireContext(), PROVISIONING_MSG_START_SERVICE, Bundle()),
      )
    }
  }

  private fun requireTrustedClient(expectedSigningCertificateSha256: String) {
    val installed = readInstalledPackage(requireContext().packageManager, MANAGED_CLIENT_PACKAGE)
      ?: throw RemoteAssistException("REMOTE_ASSIST_CLIENT_NOT_INSTALLED", "远程协助（RustDesk）尚未安装。")
    HBRemoteAssistPolicy.requireTrustedClient(
      readSignerEvidence(installed, "已安装 RustDesk"),
      expectedSigningCertificateSha256,
    )
  }

  /** 把登记服务的回复转成 JS 值；服务端报错（调用方被拒、参数无效等）抛成带原错误码的异常。 */
  private fun provisioningReply(reply: Bundle): Map<String, Any?> {
    if (!reply.getBoolean("ok", false)) {
      val code = reply.getString("error").orEmpty().ifEmpty { "UNKNOWN" }
      throw RemoteAssistException("REMOTE_ASSIST_PROVISIONING_$code", "公司版 RustDesk 拒绝了请求（$code）。")
    }
    return mapOf(
      // 登记服务协议版本；hb5 为 1，hb7 起为 2（才有一键设置所需的入口）。
      "protocol" to reply.getInt("protocol", 0),
      "configReady" to reply.getBoolean("configReady", false),
      "id" to reply.getString("id"),
      "versionCode" to reply.getLong("versionCode", 0L).toDouble(),
      "screenCaptureReady" to reply.getBoolean("screenCaptureReady", false),
      "inputEnabled" to reply.getBoolean("inputEnabled", false),
      "startOnBoot" to reply.getBoolean("startOnBoot", false),
      "canStartOnBoot" to reply.getBoolean("canStartOnBoot", false),
      "permanentPasswordSet" to reply.getBoolean("permanentPasswordSet", false),
      "verificationMethod" to reply.getString("verificationMethod"),
      "approveMode" to reply.getString("approveMode"),
    )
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
