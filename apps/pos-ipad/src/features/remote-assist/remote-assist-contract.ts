/**
 * 安卓平板「远程协助」与 POS API 之间的契约。
 *
 * 中文注释：服务端下发的是公司定制版 RustDesk 安卓包（编译时写死自建服务器 rd.hotbargain.vip 与公钥），
 * 这里只做严格的形状校验；真正决定能不能装的 SHA-256 / 版本 / 签名，原生层安装前还会再核一遍。
 */

/** 只允许这个包名；与原生层 MANAGED_CLIENT_PACKAGE、中心配置校验三处一致。 */
export const MANAGED_RUSTDESK_PACKAGE = "com.hbweb.rustdesk";

/** POS API 路径写死在客户端，不跟随服务端下发的 downloadUrl，防止被引去别处下载。 */
export const REMOTE_ASSIST_CLIENT_CONFIG_PATH = "/api/remote-maintenance/android-client";
export const REMOTE_ASSIST_ARTIFACT_PATH = "/api/remote-maintenance/artifacts/rustdesk-android";

/** 与 modules/hb-remote-assist 的 Kotlin 常量一致：Paths.cache/hb-remote-assist/hb-rustdesk.apk。 */
export const REMOTE_ASSIST_APK_DIRECTORY = "hb-remote-assist";
export const REMOTE_ASSIST_APK_FILE_NAME = "hb-rustdesk.apk";

const MAX_APK_SIZE_BYTES = 200 * 1024 * 1024;

export type RemoteAssistArtifact = Readonly<{
  /** 公司构建版本，如 1.4.9-hb1，仅用于展示。 */
  version: string;
  versionCode: number;
  /** APK 内的 versionName，如 1.4.9；安装前原生层逐字比对。 */
  versionName: string;
  sha256: string;
  sizeBytes: number;
  packageName: typeof MANAGED_RUSTDESK_PACKAGE;
  /** 大写无冒号的签名证书 SHA-256。 */
  signingCertificateSha256: string;
}>;

export type RemoteAssistClientConfig = Readonly<{
  idServer: string;
  relayServer: string;
  artifact: RemoteAssistArtifact;
}>;

export function normalizeRemoteAssistClientConfig(value: unknown): RemoteAssistClientConfig {
  const root = record(value, "config");
  const artifact = record(root.artifact, "artifact");
  const packageName = text(artifact.packageName, "packageName", 255);
  if (packageName !== MANAGED_RUSTDESK_PACKAGE) {
    throw new TypeError("Remote assist packageName is not the managed RustDesk package.");
  }
  const sha256 = text(artifact.sha256, "sha256", 64);
  if (!/^[0-9a-f]{64}$/iu.test(sha256)) throw new TypeError("Remote assist sha256 is invalid.");
  const signingCertificateSha256 = text(
    artifact.signingCertificateSha256,
    "signingCertificateSha256",
    95,
  ).replaceAll(":", "");
  if (!/^[0-9a-f]{64}$/iu.test(signingCertificateSha256)) {
    throw new TypeError("Remote assist signingCertificateSha256 is invalid.");
  }
  return Object.freeze({
    idServer: serverAddress(root.idServer, "idServer"),
    relayServer: serverAddress(root.relayServer, "relayServer"),
    artifact: Object.freeze({
      version: text(artifact.version, "version", 64),
      versionCode: positiveInteger(artifact.versionCode, "versionCode", Number.MAX_SAFE_INTEGER),
      versionName: text(artifact.versionName, "versionName", 64),
      sha256: sha256.toLowerCase(),
      sizeBytes: positiveInteger(artifact.sizeBytes, "sizeBytes", MAX_APK_SIZE_BYTES),
      packageName: MANAGED_RUSTDESK_PACKAGE,
      signingCertificateSha256: signingCertificateSha256.toUpperCase(),
    }),
  });
}

/** 公司版 RustDesk 登记（进公司地址簿）与状态心跳。 */
export const REMOTE_ASSIST_REGISTER_PATH = "/api/remote-maintenance/android-register";
export const REMOTE_ASSIST_HEARTBEAT_PATH = "/api/remote-maintenance/android-heartbeat";

/**
 * 「一键设置」所需的登记服务协议版本：hb7 起为 2，新增 START_SERVICE 与一键设置页（电池优化 / 悬浮窗）。
 * hb5 的协议为 1，没有这两个入口，需要先更新远程协助。
 */
export const REMOTE_ASSIST_SETUP_MIN_PROTOCOL = 2;

/** 公司版 RustDesk 登记服务（hb5 起）回报的本机状态；不含密码。 */
export type RemoteAssistClientState = Readonly<{
  /** 登记服务协议版本；读不到（旧原生包没带）时为 0。 */
  protocol: number;
  /** RustDesk 界面打开过一次后才有配置目录，之前读不到 ID、也写不了密码。 */
  configReady: boolean;
  id: string | null;
  versionCode: number;
  /** 录屏授权在手（服务运行且已同意录屏）。 */
  screenCaptureReady: boolean;
  /** 「RustDesk Input」无障碍服务是否开启（远程点按需要）。 */
  inputEnabled: boolean;
  startOnBoot: boolean;
  canStartOnBoot: boolean;
  permanentPasswordSet: boolean;
  verificationMethod: string;
  approveMode: string;
}>;

export function normalizeRemoteAssistClientState(value: unknown): RemoteAssistClientState {
  const root = record(value, "client state");
  const flag = (key: string) => root[key] === true;
  const optionalText = (key: string) => (typeof root[key] === "string" ? (root[key] as string) : "");
  const configReady = flag("configReady");
  const id = typeof root.id === "string" && /^[A-Za-z0-9]{1,120}$/u.test(root.id) ? root.id : null;
  if (configReady && id === null) throw new TypeError("Remote assist client id is invalid.");
  return Object.freeze({
    protocol: typeof root.protocol === "number" && Number.isSafeInteger(root.protocol) && root.protocol > 0 ? root.protocol : 0,
    configReady,
    id,
    versionCode: typeof root.versionCode === "number" && Number.isSafeInteger(root.versionCode) ? root.versionCode : 0,
    screenCaptureReady: flag("screenCaptureReady"),
    inputEnabled: flag("inputEnabled"),
    startOnBoot: flag("startOnBoot"),
    canStartOnBoot: flag("canStartOnBoot"),
    permanentPasswordSet: flag("permanentPasswordSet"),
    verificationMethod: optionalText("verificationMethod"),
    approveMode: optionalText("approveMode"),
  });
}

export type RemoteAssistRegistration = Readonly<{ deviceId: string; monitorToken: string }>;

export function normalizeRemoteAssistRegistration(value: unknown): RemoteAssistRegistration {
  const root = record(value, "registration");
  const deviceId = text(root.deviceId, "deviceId", 64);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(deviceId)) {
    throw new TypeError("Remote assist deviceId is invalid.");
  }
  return Object.freeze({ deviceId, monitorToken: text(root.monitorToken, "monitorToken", 512) });
}

/** 展示给店员核对用：去掉端口只留主机名。 */
export function displayServerHost(address: string): string {
  const index = address.lastIndexOf(":");
  return index > 0 ? address.slice(0, index) : address;
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`Remote assist ${field} is invalid.`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, maximum: number): string {
  if (typeof value !== "string") throw new TypeError(`Remote assist ${field} is invalid.`);
  const normalized = value.trim();
  if (
    normalized.length === 0 ||
    normalized.length > maximum ||
    normalized !== value ||
    /[\u0000-\u001f\u007f]/u.test(normalized)
  ) {
    throw new TypeError(`Remote assist ${field} is invalid.`);
  }
  return normalized;
}

function serverAddress(value: unknown, field: string): string {
  const normalized = text(value, field, 255);
  if (!/^[A-Za-z0-9.-]+:\d{1,5}$/u.test(normalized)) {
    throw new TypeError(`Remote assist ${field} is invalid.`);
  }
  return normalized;
}

function positiveInteger(value: unknown, field: string, maximum: number): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > maximum
  ) {
    throw new TypeError(`Remote assist ${field} is invalid.`);
  }
  return value;
}
