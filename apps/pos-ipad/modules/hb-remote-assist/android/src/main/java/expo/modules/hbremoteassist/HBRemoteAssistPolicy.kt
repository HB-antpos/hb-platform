package expo.modules.hbremoteassist

import expo.modules.kotlin.exception.CodedException
import java.util.Locale

/** 公司定制版 RustDesk 的包名；写死在原生层，JS 与服务端都不能让本模块去装别的包。 */
internal const val MANAGED_CLIENT_PACKAGE = "com.hbweb.rustdesk"

/** 官方 RustDesk 包名；只用于提示「装了连公网服务器的官方版」，绝不安装或启动它。 */
internal const val OFFICIAL_CLIENT_PACKAGE = "com.carriez.flutter_hbb"

/** 安装包固定落在 cacheDir/hb-remote-assist/ 下这一个文件名，JS 只负责往里写。 */
internal const val CLIENT_APK_DIRECTORY = "hb-remote-assist"
internal const val CLIENT_APK_FILE_NAME = "hb-rustdesk.apk"

/** RustDesk 单架构 APK 约 30 MB；留足余量，同时挡住异常大的文件。 */
internal const val MAX_CLIENT_APK_SIZE_BYTES = 200L * 1024 * 1024

/**
 * 公司版 RustDesk（hb5 起）的登记服务：与 fork 的 HbProvisioningService / HbProvisioningConfig 一致。
 * 类名仍是上游包路径（fork 只改了 applicationId）。
 */
internal const val PROVISIONING_SERVICE_CLASS = "com.carriez.flutter_hbb.HbProvisioningService"
internal const val PROVISIONING_MSG_STATUS = 1
internal const val PROVISIONING_MSG_PROVISION = 2

/** 协议 2（hb7 起）：启动远程服务并弹录屏授权，一键设置的最后一步。 */
internal const val PROVISIONING_MSG_START_SERVICE = 3
internal const val PROVISIONING_TIMEOUT_MS = 10_000L

/**
 * 公司版 RustDesk（hb7 起）的一键设置页，与 fork 的 HbSetupActivity 一致：依次弹电池优化对话框与悬浮窗设置页。
 * 只允许这一个固定类名，JS 不能指定要启动哪个页面。
 */
internal const val SETUP_ACTIVITY_CLASS = "com.carriez.flutter_hbb.HbSetupActivity"

/**
 * 设备管家（apps/device-agent-android）：门店平板的设备所有者 App。
 * 本机是否受管只问系统（DevicePolicyManager.isDeviceOwnerApp），不看这个包自己怎么说。
 */
internal const val DEVICE_AGENT_PACKAGE = "com.hbweb.deviceagent"

/** 设备管家的本机接口（ContentProvider.call）：收银 App 用它报门店号与设备号。与管家清单里的 authorities 一致。 */
internal const val DEVICE_AGENT_LINK_AUTHORITY = "com.hbweb.deviceagent.cashierlink"
internal const val DEVICE_AGENT_LINK_METHOD = "linkCashier"

private const val MAX_SAFE_JAVASCRIPT_INTEGER = 9_007_199_254_740_991.0
private val SHA256_HEX = Regex("^[A-Fa-f0-9]{64}$")
private val COLON_SHA256 = Regex("^(?:[A-Fa-f0-9]{2}:){31}[A-Fa-f0-9]{2}$")

/** 门店号（如 1042）与设备号（如 POS_1042_0047）：只放行字母、数字、下划线与连字符，最长 64。 */
private val CASHIER_LINK_CODE = Regex("^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")

internal class RemoteAssistException(
  code: String,
  message: String,
  cause: Throwable? = null,
) : CodedException(code, message, cause)

/** 服务端下发并经 JS 校验过的安装元数据；原生层再校验一遍，不信任桥上传来的值。 */
internal data class ClientInstallMetadata(
  val expectedSha256Hex: String,
  val expectedVersionCode: Long,
  val expectedVersionName: String,
  val expectedSigningCertificateSha256: String,
)

/** 一个包（已安装或待安装 APK）的签名证据：当前 signer 与轮换历史，均为大写 SHA-256。 */
internal data class ClientSignerEvidence(
  val hasMultipleSigners: Boolean,
  val currentSignerDigests: Set<String>,
  val signingCertificateHistory: Set<String>,
)

internal data class ClientArchiveFacts(
  val packageName: String,
  val versionCode: Long,
  val versionName: String?,
  val signer: ClientSignerEvidence,
)

internal data class InstalledClientFacts(
  val versionCode: Long,
  val signer: ClientSignerEvidence,
)

/** 报给设备管家的收银机身份；只用于总部列表显示与选择放量范围，不是任何授权依据。 */
internal data class CashierLink(val storeCode: String, val deviceCode: String)

internal object HBRemoteAssistPolicy {
  /** 桥上传来的门店号与设备号再校验一遍：形状不对直接拒绝，不把任意字符串交给别的应用。 */
  fun cashierLink(storeCode: String, deviceCode: String): CashierLink {
    if (!CASHIER_LINK_CODE.matches(storeCode) || !CASHIER_LINK_CODE.matches(deviceCode)) {
      throw RemoteAssistException("REMOTE_ASSIST_LINK_INVALID", "门店号或设备号格式不对。")
    }
    return CashierLink(storeCode, deviceCode)
  }

  fun metadata(
    expectedSha256Hex: String,
    expectedVersionCode: Double,
    expectedVersionName: String,
    expectedSigningCertificateSha256: String,
  ): ClientInstallMetadata {
    if (!SHA256_HEX.matches(expectedSha256Hex)) throw invalidMetadata("SHA-256")
    if (
      !expectedVersionCode.isFinite() ||
      expectedVersionCode % 1.0 != 0.0 ||
      expectedVersionCode <= 0.0 ||
      expectedVersionCode > MAX_SAFE_JAVASCRIPT_INTEGER
    ) {
      throw invalidMetadata("版本号")
    }
    if (
      expectedVersionName.isEmpty() ||
      expectedVersionName.length > 64 ||
      expectedVersionName != expectedVersionName.trim() ||
      expectedVersionName.any(Char::isISOControl)
    ) {
      throw invalidMetadata("版本名称")
    }
    return ClientInstallMetadata(
      expectedSha256Hex = expectedSha256Hex.uppercase(Locale.US),
      expectedVersionCode = expectedVersionCode.toLong(),
      expectedVersionName = expectedVersionName,
      expectedSigningCertificateSha256 = normalizeCertificateSha256(expectedSigningCertificateSha256),
    )
  }

  fun normalizeCertificateSha256(value: String): String {
    if (!SHA256_HEX.matches(value) && !COLON_SHA256.matches(value)) {
      throw invalidMetadata("签名证书 SHA-256")
    }
    return value.replace(":", "").uppercase(Locale.US)
  }

  /**
   * 安装前的全部判断，任一不满足都拒绝把 APK 交给系统安装器：
   * 1. APK 必须就是公司定制版包名，版本号、版本名与服务端一致；
   * 2. APK 必须是单一 signer，且当前 signer 等于服务端钉住的证书；
   * 3. 已经装过时：已装版本必须更旧（只升不降），且已装签名在新包的签名历史里——
   *    否则系统安装器也会报「应用未安装」，提前给出能看懂的原因（需先卸载旧包）。
   */
  fun validateInstall(
    metadata: ClientInstallMetadata,
    archive: ClientArchiveFacts,
    installed: InstalledClientFacts?,
  ) {
    if (archive.packageName != MANAGED_CLIENT_PACKAGE) {
      throw RemoteAssistException(
        "REMOTE_ASSIST_PACKAGE_MISMATCH",
        "安装包不是公司定制版 RustDesk。",
      )
    }
    if (archive.versionCode != metadata.expectedVersionCode) {
      throw RemoteAssistException(
        "REMOTE_ASSIST_VERSION_MISMATCH",
        "安装包版本号与服务器登记的不一致。",
      )
    }
    if (archive.versionName != metadata.expectedVersionName) {
      throw RemoteAssistException(
        "REMOTE_ASSIST_VERSION_NAME_MISMATCH",
        "安装包版本名称与服务器登记的不一致。",
      )
    }
    validateEvidence(archive.signer)
    if (
      archive.signer.hasMultipleSigners ||
      archive.signer.currentSignerDigests.single() != metadata.expectedSigningCertificateSha256
    ) {
      throw signerMismatch()
    }
    if (installed == null) return
    if (installed.versionCode >= metadata.expectedVersionCode) {
      throw RemoteAssistException(
        "REMOTE_ASSIST_VERSION_NOT_NEWER",
        "已安装的远程协助版本不低于服务器版本，无需安装。",
      )
    }
    validateEvidence(installed.signer)
    if (
      installed.signer.hasMultipleSigners ||
      installed.signer.currentSignerDigests.single() !in archive.signer.signingCertificateHistory
    ) {
      throw RemoteAssistException(
        "REMOTE_ASSIST_INSTALLED_SIGNER_CONFLICT",
        "本机已装的 RustDesk 签名与公司版本不同，请先卸载后再安装。",
      )
    }
  }

  /**
   * 交密码给 RustDesk 之前：已装的包必须是单一 signer 且等于服务端钉住的公司证书，
   * 否则可能是同包名的假应用在收密码。
   */
  fun requireTrustedClient(installed: ClientSignerEvidence, expectedSigningCertificateSha256: String) {
    val expected = normalizeCertificateSha256(expectedSigningCertificateSha256)
    validateEvidence(installed)
    if (installed.hasMultipleSigners || installed.currentSignerDigests.single() != expected) {
      throw RemoteAssistException(
        "REMOTE_ASSIST_INSTALLED_SIGNER_CONFLICT",
        "本机已装的 RustDesk 签名与公司版本不同，请先卸载后再安装。",
      )
    }
  }

  private fun validateEvidence(evidence: ClientSignerEvidence) {
    val malformed = (evidence.currentSignerDigests + evidence.signingCertificateHistory)
      .any { !SHA256_HEX.matches(it) }
    val ambiguous = if (evidence.hasMultipleSigners) {
      evidence.currentSignerDigests.size < 2
    } else {
      evidence.currentSignerDigests.size != 1 ||
        evidence.signingCertificateHistory.isEmpty() ||
        evidence.currentSignerDigests.single() !in evidence.signingCertificateHistory
    }
    if (malformed || ambiguous) {
      throw RemoteAssistException(
        "REMOTE_ASSIST_SIGNER_UNREADABLE",
        "无法无歧义地读取 RustDesk 安装包签名证书。",
      )
    }
  }

  private fun signerMismatch() = RemoteAssistException(
    "REMOTE_ASSIST_SIGNER_MISMATCH",
    "RustDesk 安装包签名与服务器登记的证书不一致。",
  )

  private fun invalidMetadata(field: String) = RemoteAssistException(
    "REMOTE_ASSIST_METADATA_INVALID",
    "远程协助安装包${field}无效。",
  )
}
