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
