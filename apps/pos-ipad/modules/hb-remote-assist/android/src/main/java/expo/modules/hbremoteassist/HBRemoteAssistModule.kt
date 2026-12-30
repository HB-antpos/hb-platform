package expo.modules.hbremoteassist

import android.app.KeyguardManager
import android.app.PendingIntent
import android.app.admin.DevicePolicyManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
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

internal class CashierLinkRequestRecord : Record {
  @Field var storeCode: String = ""
  @Field var deviceCode: String = ""
}

/**
 * 安卓平板「远程协助」：检测 / 安装 / 打开公司定制版 RustDesk（默认连自建服务器），
 * 以及通过它的登记服务设固定密码、读取 ID 与就绪状态。
 *
 * - 只认 MANAGED_CLIENT_PACKAGE 一个包；安装包只能是 cacheDir/hb-remote-assist/hb-rustdesk.apk。
 * - 安装前核对服务端下发的 SHA-256、版本号、版本名和签名证书，再用 PackageInstaller 会话安装；
 *   系统仍会弹确认框让店员点「安装」，这一步 Android 不允许 App 跳过。
 * - 不再把 APK 交给系统安装器（ACTION_VIEW）：那样装出的应用安装来源记为「本地文件」，
 *   安卓 13 起会被「受限制的设置」拦住，RustDesk Input 无障碍开不了，远程只能看不能点。
 */
class HBRemoteAssistModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("HBRemoteAssist")

    AsyncFunction("getClientStatus") {
      val context = requireContext()
      val packageManager = context.packageManager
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
        // 安装来源被系统记为「本地文件 / 下载文件」：多半被「受限制的设置」拦着，JS 据此提示店员先放行。
        // 店员放行后来源不会变，所以只作提示，是否真开了以登记服务回报的 inputEnabled 为准。
        "installedFromUntrustedSource" to (managed != null && installedFromUntrustedSource(packageManager)),
        // 本机由设备管家管理（系统认定它是设备所有者）：RustDesk 改由管家静默安装和更新，JS 据此收起「下载并安装」。
        "managedByDeviceAgent" to isManagedByDeviceAgent(context),
        // 这份 RustDesk 是设备管家装的。12-05 两台真机实测：只有设备所有者全新安装的应用不受「受限制的设置」限制，
        // JS 据此不再显示放行引导；别的安装者装的（含收银 App 自己）照旧按受限提示。
        "installedByDeviceAgent" to (managed != null && installedByDeviceAgent(packageManager)),
      )
    }

    // 把本机收银机的门店号与设备号告诉设备管家，管家随心跳上报，总部据此把「受管平板」和收银机对上号。
    // 走一次跨进程调用（管家进程没起来时系统要先拉起它），所以移出 Expo 共享异步队列。
    AsyncFunction("reportCashierToDeviceAgent") Coroutine { request: CashierLinkRequestRecord ->
      runInterruptible(Dispatchers.IO) { reportCashierToDeviceAgent(request) }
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

    // 「受限制的设置」只能店员在 RustDesk 的应用信息页 › 右上角 ⋮ ›「允许受限制的设置」里放行，
    // 这里只负责把那一页拉起来；包名写死，JS 不能指定打开哪个应用。
    AsyncFunction("openClientAppDetailsSettings") {
      val context = requireContext()
      readInstalledPackage(context.packageManager, MANAGED_CLIENT_PACKAGE)
        ?: throw RemoteAssistException("REMOTE_ASSIST_CLIENT_NOT_INSTALLED", "远程协助（RustDesk）尚未安装。")
      val intent = Intent(
        Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
        Uri.parse("package:$MANAGED_CLIENT_PACKAGE"),
      ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      if (intent.resolveActivity(context.packageManager) == null) {
        throw RemoteAssistException("REMOTE_ASSIST_SETTINGS_UNAVAILABLE", "系统没有提供应用信息页。")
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

  /**
   * 本机是否由设备管家管理。只问系统：isDeviceOwnerApp 不需要权限，也不受包可见性影响
   * （安卓 16 源码核对过：只要求调用方与设备所有者在同一个系统用户，门店平板只有一个用户）。
   * 同名的假包不可能被系统认作设备所有者，所以这个结果可以当信任根。
   */
  private fun isManagedByDeviceAgent(context: Context): Boolean {
    val manager = context.getSystemService(Context.DEVICE_POLICY_SERVICE) as? DevicePolicyManager ?: return false
    return runCatching { manager.isDeviceOwnerApp(DEVICE_AGENT_PACKAGE) }.getOrDefault(false)
  }

  /** 系统记录的安装者是不是设备管家；安卓 11 起才有这项记录，读不出一律按「不是」。 */
  private fun installedByDeviceAgent(packageManager: PackageManager): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
    return runCatching {
      packageManager.getInstallSourceInfo(MANAGED_CLIENT_PACKAGE).installingPackageName
    }.getOrNull() == DEVICE_AGENT_PACKAGE
  }

  /**
   * 向设备管家的本机接口报门店号与设备号。
   *
   * 中文注释：三道闸，任何一道不过都不发、只回「没送达」，由 JS 稍后再试——
   * 1. 形状校验（HBRemoteAssistPolicy.cashierLink）；
   * 2. 本机确实受管（系统认定的设备所有者就是设备管家）；
   * 3. 这个接口确实是设备管家那个包提供的——旧版管家没有这个接口时，别的应用可以抢注同名 authority。
   * 报的内容不涉密（门店号与设备号），管家那边还会反过来核对调用方是不是公司签名的收银 App。
   */
  private fun reportCashierToDeviceAgent(request: CashierLinkRequestRecord): Map<String, Any> {
    val context = requireContext()
    val link = HBRemoteAssistPolicy.cashierLink(request.storeCode, request.deviceCode)
    if (!isManagedByDeviceAgent(context)) return mapOf("managed" to false, "delivered" to false)
    val delivered = runCatching {
      val provider = context.packageManager.resolveContentProvider(DEVICE_AGENT_LINK_AUTHORITY, 0)
      if (provider?.packageName != DEVICE_AGENT_PACKAGE) return@runCatching false
      val extras = Bundle().apply {
        putString("storeCode", link.storeCode)
        putString("deviceCode", link.deviceCode)
      }
      context.contentResolver
        .call(Uri.parse("content://$DEVICE_AGENT_LINK_AUTHORITY"), DEVICE_AGENT_LINK_METHOD, null, extras)
        ?.getBoolean("ok", false) == true
    }.getOrDefault(false)
    return mapOf("managed" to true, "delivered" to delivered)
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
    commitInstallSession(context, apk, metadata.expectedSha256Hex)
    return mapOf("launched" to true, "versionCode" to metadata.expectedVersionCode.toDouble())
  }

  /**
   * 用 PackageInstaller 会话安装：写入 APK → 提交 → 系统把确认框经 HBRemoteAssistInstallReceiver 交回来弹出。
   *
   * 中文注释：关键是**不设置 packageSource**（保持 UNSPECIFIED）。安卓 13/14 只对来源为
   * LOCAL_FILE / DOWNLOADED_FILE 的安装打上「受限制的设置」。安卓 15 起的增强确认模式（ECM）改看安装者：
   * 只有纯 AOSP（没配可信安装器名单）才放行；12-04 / 12-05 在三星 Tab S10+ 与联想 Idea Tab Pro（均安卓 16）
   * 实测，收银 App 这样装出来的 RustDesk 照样受限，要店员放行一次，界面有放行引导。
   * 只有设备所有者（设备管家）全新安装的才不受限；已经被标记过的旧安装，覆盖更新也不会解除标记。
   */
  private fun commitInstallSession(context: Context, apk: File, expectedSha256Hex: String) {
    val installer = context.packageManager.packageInstaller
    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
      setAppPackageName(MANAGED_CLIENT_PACKAGE)
      setSize(apk.length())
    }
    val sessionId = installer.createSession(params)
    var committed = false
    try {
      installer.openSession(sessionId).use { session ->
        val digest = MessageDigest.getInstance("SHA-256")
        apk.inputStream().buffered().use { input ->
          session.openWrite(CLIENT_APK_FILE_NAME, 0, apk.length()).use { output ->
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            while (true) {
              val count = input.read(buffer)
              if (count < 0) break
              digest.update(buffer, 0, count)
              output.write(buffer, 0, count)
            }
            session.fsync(output)
          }
        }
        // 写进会话的字节再核一次：前面核验到写入之间文件若被换掉（如并发重下），这里拒绝提交。
        if (!MessageDigest.isEqual(digest.digest(), hexToBytes(expectedSha256Hex))) {
          throw RemoteAssistException("REMOTE_ASSIST_SHA256_MISMATCH", "安装包 SHA-256 与服务器登记的不一致。")
        }
        // 系统要往回调里填安装状态和确认框 Intent，所以 S+ 必须可变；目标是本 App 未导出的接收器（显式组件）。
        val mutability = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        val callback = PendingIntent.getBroadcast(
          context,
          sessionId,
          Intent(context, HBRemoteAssistInstallReceiver::class.java).setPackage(context.packageName),
          PendingIntent.FLAG_UPDATE_CURRENT or mutability,
        )
        session.commit(callback.intentSender)
        committed = true
      }
    } finally {
      if (!committed) runCatching { installer.abandonSession(sessionId) }
    }
  }

  /** 安卓 13 起才记录安装来源；更早的系统没有「受限制的设置」，一律视为不受限。 */
  private fun installedFromUntrustedSource(packageManager: PackageManager): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return false
    val source = runCatching {
      packageManager.getInstallSourceInfo(MANAGED_CLIENT_PACKAGE).packageSource
    }.getOrNull() ?: return false
    return source == PackageInstaller.PACKAGE_SOURCE_LOCAL_FILE ||
      source == PackageInstaller.PACKAGE_SOURCE_DOWNLOADED_FILE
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
    if (!MessageDigest.isEqual(digest.digest(), hexToBytes(expectedHex))) {
      throw RemoteAssistException("REMOTE_ASSIST_SHA256_MISMATCH", "安装包 SHA-256 与服务器登记的不一致。")
    }
  }

  private fun hexToBytes(hex: String): ByteArray =
    ByteArray(hex.length / 2) { index -> hex.substring(index * 2, index * 2 + 2).toInt(16).toByte() }
}
