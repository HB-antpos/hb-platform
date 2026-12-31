import { HbposApiError, type HbposTransport } from "@hb/pos-api-client/transport";

import {
  normalizeRemoteAssistClientConfig,
  normalizeRemoteAssistClientState,
  REMOTE_ASSIST_APK_FILE_NAME,
  REMOTE_ASSIST_ARTIFACT_PATH,
  REMOTE_ASSIST_CLIENT_CONFIG_PATH,
  type RemoteAssistArtifact,
  type RemoteAssistClientConfig,
} from "./remote-assist-contract";
import { readiness, type RemoteAssistReadiness, type RemoteAssistRegistrar } from "./remote-assist-registrar";
import type { RemoteAssistSetupStep } from "./remote-assist-setup";

import type { SecureStorePort } from "@/core/security/secure-storage";

/** 原生模块 HBRemoteAssist 的 JS 视图；iPad 与没带该模块的旧安卓原生包上为 null。 */
export type RemoteAssistNativePort = Readonly<{
  getClientStatus(): Promise<RemoteAssistInstalledStatus>;
  getInstallPermissionStatus(): Promise<"granted" | "denied">;
  openInstallPermissionSettings(): Promise<void>;
  removeDownloadedClient(): Promise<void>;
  installVerifiedClient(request: Readonly<{
    expectedSha256Hex: string;
    expectedVersionCode: number;
    expectedVersionName: string;
    expectedSigningCertificateSha256: string;
  }>): Promise<unknown>;
  launchClient(): Promise<void>;
  /**
   * 以下三个只在带登记能力的原生包里有；旧安卓包（OTA 收到新 JS 但原生没更新）上为 undefined，
   * 调用前必须判断，界面提示更新安装包。
   */
  getDeviceInfo?(): Promise<Readonly<{ model: string; deviceSecure: boolean }>>;
  getProvisioningStatus?(request: Readonly<{ expectedSigningCertificateSha256: string }>): Promise<unknown>;
  provisionClient?(request: Readonly<{ expectedSigningCertificateSha256: string; password: string }>): Promise<unknown>;
  /**
   * 以下三个是「一键设置」用的，只在带一键设置能力的原生包里有；更早的安卓包上为 undefined，
   * 调用前必须判断（runSetupStep 里统一抛 REMOTE_ASSIST_NATIVE_OUTDATED）。
   */
  launchClientSetup?(request: Readonly<{ expectedSigningCertificateSha256: string }>): Promise<void>;
  openClientAccessibilitySettings?(): Promise<void>;
  startClientService?(request: Readonly<{ expectedSigningCertificateSha256: string }>): Promise<unknown>;
  /**
   * 打开 RustDesk 的系统「应用信息」页，让店员在右上角 ⋮ 里「允许受限制的设置」。
   * 只在改用会话安装之后的原生包里有；更早的安卓包上为 undefined。
   */
  openClientAppDetailsSettings?(): Promise<void>;
  /**
   * 把本机收银机的门店号与设备号告诉设备管家（受管平板才会真的发出去）。
   * 只在带设备管家支持的原生包里有；更早的安卓包上为 undefined。回报 { managed, delivered }。
   */
  reportCashierToDeviceAgent?(request: RemoteAssistCashierIdentity): Promise<unknown>;
}>;

/** 报给设备管家的收银机身份；只用于总部把受管平板和收银机对上号。 */
export type RemoteAssistCashierIdentity = Readonly<{ storeCode: string; deviceCode: string }>;

export type RemoteAssistInstalledStatus = Readonly<{
  installed: boolean;
  versionCode: number | null;
  versionName: string | null;
  signingCertificateSha256: string | null;
  officialClientInstalled: boolean;
  /**
   * 系统记录的安装来源是「本地文件 / 下载文件」（旧版收银 App 经系统安装器装的就是这样）：
   * 安卓 13 起多半被「受限制的设置」拦住，RustDesk Input 无障碍开不了，要店员先在应用信息里放行。
   * 注意 false 不等于不受限：安卓 16 起会话安装（packageSource 未指定）也受限，判定见 isClientInputLikelyRestricted。
   * 店员放行后这个值也不会变，只作提示；旧原生包不回这个字段（undefined）。
   */
  installedFromUntrustedSource?: boolean;
  /**
   * 本机由设备管家管理（系统认定它是设备所有者）：RustDesk 由管家静默安装和更新，
   * 这里不再提供「下载并安装 / 更新」。旧原生包不回这个字段（undefined），按不受管处理，一切照旧。
   */
  managedByDeviceAgent?: boolean;
  /**
   * 这份 RustDesk 是设备管家装的：实测不受「受限制的设置」限制，界面不再显示放行引导。
   * 受管但这份是早先收银 App 自己装的（还没被管家重装）时为 false，照旧按受限提示。
   */
  installedByDeviceAgent?: boolean;
}>;

/** 只用到目录缓存存储的这几个方法（ExpoCatalogFileStore 已实现）。 */
export type RemoteAssistFileStorePort = Readonly<{
  size(name: string): Promise<number | null>;
  append(name: string, bytes: Uint8Array): Promise<void>;
  truncate(name: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  delete(name: string): Promise<void>;
}>;

export type RemoteAssistServerState =
  | Readonly<{ status: "ready"; config: RemoteAssistClientConfig }>
  /** 中心没配安卓包 / 功能关闭 / 设备不符：只能打开已装的版本，不能安装。 */
  | Readonly<{ status: "not-ready" }>
  /** 网络或其他错误：可重试。 */
  | Readonly<{ status: "unreachable" }>;

export type RemoteAssistView =
  | Readonly<{ kind: "native-missing" }>
  | Readonly<{
      kind: "loaded";
      installed: RemoteAssistInstalledStatus;
      server: RemoteAssistServerState;
      /** install＝未装可装；update＝有新版；open＝已是最新或服务器暂不可用但已装；conflict＝签名不同须先卸载；none＝未装且服务器不可用。 */
      action: "install" | "update" | "open" | "conflict" | "none";
    }>;

export type RemoteAssistInstallOutcome =
  /** 已调起系统安装器，等店员点「安装」。 */
  | "installer-opened"
  /** 系统尚未允许本 App 安装应用，已打开授权设置页，店员打开开关后回来再点一次。 */
  | "permission-settings-opened";

export type RemoteAssistProgress = Readonly<{ bytesWritten: number; totalBytes: number }>;

/** 分段大小：门店 Wi-Fi 断线时最多重下 4 MB。 */
const SEGMENT_BYTES = 4 * 1024 * 1024;

/** 登记与心跳复用同一份服务器配置，十分钟内不重复拉取（该接口会校验整包哈希）。 */
const CONFIG_CACHE_MS = 10 * 60 * 1000;

/** 最近一次拉到的服务器配置在本机的存放键（只含服务器地址、包版本与签名指纹，不含密码）。 */
export const REMOTE_ASSIST_LAST_CONFIG_KEY = "hbpos.android.remote-assist-config.v1";

/** 收银机身份送达设备管家后多久重报一次：管家重新登记或数据被清后能自己补上。 */
const AGENT_LINK_REFRESH_MS = 6 * 60 * 60 * 1000;
/** 没送达（不受管、管家太旧、还没注册收银机）多久再试，免得每个心跳周期都跨进程调一次。 */
const AGENT_LINK_RETRY_MS = 10 * 60 * 1000;

export class RemoteAssistService {
  private cachedConfig: Readonly<{ config: RemoteAssistClientConfig; loadedAt: number }> | null = null;
  /** 本机记住的上一份配置（JSON 原文）；undefined＝还没从存储读过。 */
  private rememberedRaw: string | null | undefined = undefined;
  private nextAgentLinkAt = 0;
  private agentLinkInFlight = false;

  public constructor(
    private readonly options: Readonly<{
      transport: HbposTransport;
      native: RemoteAssistNativePort | null;
      files: RemoteAssistFileStorePort;
      /** 自动登记进公司地址簿并发心跳；不提供时 sync 报「原生包不支持」。 */
      registrar?: RemoteAssistRegistrar;
      /** 本机收银机的门店号与设备号；还没注册时返回 null。不提供就不向设备管家报身份。 */
      cashierIdentity?: () => Promise<RemoteAssistCashierIdentity | null>;
      /** 记住最近一次拉到的服务器配置；登录页没有收银员票据、拉不到配置时靠它核对签名读状态。不提供就不记。 */
      secrets?: SecureStorePort;
      now?: () => number;
    }>,
  ) {}

  public get supported(): boolean {
    return this.options.native !== null;
  }

  /** 登记（需要时）并发一次心跳，返回就绪状态；收银页定时调用，设置页打开时也调用。 */
  public async sync(): Promise<RemoteAssistReadiness> {
    const native = this.options.native;
    const registrar = this.options.registrar;
    // 顺路把收银机身份报给设备管家：与 RustDesk 装没装无关，尽力而为、不等结果。
    void this.reportCashierToDeviceAgent();
    if (!native || !registrar) return readiness("unsupported");
    const result = await registrar.sync(native, () => this.registrationConfig());
    if (result.registration !== "server-not-ready") return result;
    // 中文注释：登录页没有收银员票据，配置接口会被拒，登记器只能报「服务器没准备好」、什么状态都读不到。
    // 这时用本机记住的上一份配置（签名指纹）只「读」RustDesk 状态：不设密码、不登记，这些仍等收银员登录后的心跳做。
    // 这样登录页的远程协助对话框照样能显示清单和远程号，也能带店员一键配置。
    return (await this.readWithRememberedConfig(native, result.deviceSecure)) ?? result;
  }

  /** 用本机记住的配置只读 RustDesk 状态；没记过、没装或读失败都返回 null，调用方沿用原结果。 */
  private async readWithRememberedConfig(
    native: RemoteAssistNativePort,
    deviceSecure: boolean | null,
  ): Promise<RemoteAssistReadiness | null> {
    if (!native.getProvisioningStatus) return null;
    const config = await this.rememberedConfig();
    if (!config) return null;
    try {
      if (!(await native.getClientStatus()).installed) return null;
      const client = normalizeRemoteAssistClientState(
        await native.getProvisioningStatus({
          expectedSigningCertificateSha256: config.artifact.signingCertificateSha256,
        }),
      );
      // 与登记器同一口径：RustDesk 还没打开过（没有配置目录）就是「先打开一次」。
      return readiness(client.configReady ? "server-not-ready" : "open-client-once", client, deviceSecure);
    } catch {
      return null;
    }
  }

  /**
   * 把本机收银机的门店号与设备号报给设备管家，管家随心跳带给总部。
   *
   * 中文注释：受不受管由原生层问系统决定，这里不判断；没送达隔十分钟再试，送达后六小时重报一次。
   * 任何失败都只影响总部列表里的「对上号」，绝不影响收银与远程协助，所以全部吞掉。
   */
  public async reportCashierToDeviceAgent(): Promise<void> {
    const native = this.options.native;
    const loadIdentity = this.options.cashierIdentity;
    if (!native?.reportCashierToDeviceAgent || !loadIdentity) return;
    const now = (this.options.now ?? Date.now)();
    if (this.agentLinkInFlight || now < this.nextAgentLinkAt) return;
    this.agentLinkInFlight = true;
    let delivered = false;
    try {
      const identity = await loadIdentity();
      if (identity) {
        const reply = await native.reportCashierToDeviceAgent({
          storeCode: identity.storeCode,
          deviceCode: identity.deviceCode,
        });
        delivered = typeof reply === "object" && reply !== null && "delivered" in reply && reply.delivered === true;
      }
    } catch {
      // 原生层拒绝（形状不对等）或读身份失败：按没送达处理。
    } finally {
      this.nextAgentLinkAt = now + (delivered ? AGENT_LINK_REFRESH_MS : AGENT_LINK_RETRY_MS);
      this.agentLinkInFlight = false;
    }
  }

  private async registrationConfig(): Promise<RemoteAssistClientConfig | null> {
    const now = (this.options.now ?? Date.now)();
    if (this.cachedConfig && now - this.cachedConfig.loadedAt < CONFIG_CACHE_MS) return this.cachedConfig.config;
    const server = await this.loadServer();
    if (server.status !== "ready") return null;
    this.cachedConfig = { config: server.config, loadedAt: now };
    return server.config;
  }

  /** 读本机安装状态 + 服务器下发的版本，算出界面该给哪个按钮。 */
  public async load(): Promise<RemoteAssistView> {
    const native = this.options.native;
    if (!native) return { kind: "native-missing" };
    const [installed, server] = await Promise.all([
      native.getClientStatus(),
      this.loadServer(),
    ]);
    return { kind: "loaded", installed, server, action: resolveAction(installed, server) };
  }

  /**
   * 下载（可续传）→ 交给原生层核验并调起系统安装器。
   * 下载完成的整包统一改名为 hb-rustdesk.apk，原生层只认这个文件。
   */
  public async install(
    config: RemoteAssistClientConfig,
    onProgress?: (progress: RemoteAssistProgress) => void,
    signal?: AbortSignal,
  ): Promise<RemoteAssistInstallOutcome> {
    const native = requireNative(this.options.native);
    // 先确认安装权限，免得下完几十 MB 才发现装不了；授权页回来后再点一次即可（已下载部分会续传）。
    if ((await native.getInstallPermissionStatus()) !== "granted") {
      await native.openInstallPermissionSettings();
      return "permission-settings-opened";
    }
    await this.download(config.artifact, onProgress, signal);
    await native.installVerifiedClient({
      expectedSha256Hex: config.artifact.sha256,
      expectedVersionCode: config.artifact.versionCode,
      expectedVersionName: config.artifact.versionName,
      expectedSigningCertificateSha256: config.artifact.signingCertificateSha256,
    });
    return "installer-opened";
  }

  public async open(): Promise<void> {
    await requireNative(this.options.native).launchClient();
  }

  /**
   * 一键设置里除「安装」以外的各步（安装有下载进度，由界面自己走 install）。
   *
   * 中文注释：权限 / 启动服务两步要用服务器配置里的签名指纹去核对已装的 RustDesk，核对不过原生层直接拒绝；
   * 原生包太旧（没有对应函数）统一抛 REMOTE_ASSIST_NATIVE_OUTDATED，界面提示更新 HB POS 安装包。
   * 这里只负责「拉起」，电池优化 / 悬浮窗 / 无障碍 / 录屏授权都是店员本人在系统页面里点同意。
   */
  public async runSetupStep(step: Exclude<RemoteAssistSetupStep, "install">): Promise<void> {
    const native = requireNative(this.options.native);
    if (step === "open-client") {
      await native.launchClient();
      return;
    }
    if (step === "accessibility") {
      if (!native.openClientAccessibilitySettings) throw setupError("REMOTE_ASSIST_NATIVE_OUTDATED");
      await native.openClientAccessibilitySettings();
      return;
    }
    // 登录页拉不到配置时用本机记住的那份：这两步只拉起 RustDesk 自己的页面，签名指纹照样由原生层核对。
    const config = (await this.registrationConfig()) ?? (await this.rememberedConfig());
    if (!config) throw setupError("REMOTE_ASSIST_SERVER_NOT_READY");
    const request = { expectedSigningCertificateSha256: config.artifact.signingCertificateSha256 };
    if (step === "permissions") {
      if (!native.launchClientSetup) throw setupError("REMOTE_ASSIST_NATIVE_OUTDATED");
      await native.launchClientSetup(request);
      return;
    }
    if (!native.startClientService) throw setupError("REMOTE_ASSIST_NATIVE_OUTDATED");
    await native.startClientService(request);
  }

  /** 原生包能否直接打开 RustDesk 的应用信息页；旧安卓包不能，界面只给文字路径、不显示按钮。 */
  public get canOpenClientAppDetails(): boolean {
    return typeof this.options.native?.openClientAppDetailsSettings === "function";
  }

  /** 打开 RustDesk 的系统「应用信息」页（放行「受限制的设置」用）；原生包太旧时抛 REMOTE_ASSIST_NATIVE_OUTDATED。 */
  public async openClientAppDetails(): Promise<void> {
    const native = requireNative(this.options.native);
    if (!native.openClientAppDetailsSettings) throw setupError("REMOTE_ASSIST_NATIVE_OUTDATED");
    await native.openClientAppDetailsSettings();
  }

  /** 已装到最新版后清掉缓存里的安装包；失败不影响使用。 */
  public async cleanupDownloadedPackage(): Promise<void> {
    try {
      await this.options.native?.removeDownloadedClient();
    } catch {
      // 清理只是省空间，失败下次再试。
    }
  }

  private async loadServer(): Promise<RemoteAssistServerState> {
    try {
      const response = await this.options.transport.request<unknown>({
        method: "GET",
        url: REMOTE_ASSIST_CLIENT_CONFIG_PATH,
        // 这里的 401 只表示「当前收银员不能用远程协助」，不能顺手把收银员登出。
        authenticationFailurePolicy: "suppress-unauthorized",
      });
      const config = normalizeRemoteAssistClientConfig(response.data);
      await this.rememberConfig(response.data);
      return { status: "ready", config };
    } catch (error) {
      if (error instanceof HbposApiError && error.kind === "http" && error.status !== undefined) {
        // 4xx/503：中心没配好或本机不是登记过的安卓平板，重试也没用。
        if (error.status === 503 || (error.status >= 400 && error.status < 500)) {
          return { status: "not-ready" };
        }
      }
      if (error instanceof TypeError) return { status: "not-ready" };
      return { status: "unreachable" };
    }
  }

  /** 校验通过的配置原样记到本机；内容没变就不重写。存储失败只影响登录页，吞掉。 */
  private async rememberConfig(raw: unknown): Promise<void> {
    const secrets = this.options.secrets;
    if (!secrets) return;
    try {
      const text = JSON.stringify(raw);
      if (text === this.rememberedRaw) return;
      await secrets.set(REMOTE_ASSIST_LAST_CONFIG_KEY, text, { requireThisDeviceOnly: true });
      this.rememberedRaw = text;
    } catch {
      // 记不住下次再记。
    }
  }

  private async rememberedConfig(): Promise<RemoteAssistClientConfig | null> {
    const secrets = this.options.secrets;
    if (!secrets) return null;
    try {
      if (this.rememberedRaw === undefined) this.rememberedRaw = await secrets.get(REMOTE_ASSIST_LAST_CONFIG_KEY);
      // 读出来照样走一遍校验：包名不是公司版、指纹格式不对的一律不用。
      return this.rememberedRaw ? normalizeRemoteAssistClientConfig(JSON.parse(this.rememberedRaw)) : null;
    } catch {
      return null;
    }
  }

  private async download(
    artifact: RemoteAssistArtifact,
    onProgress: ((progress: RemoteAssistProgress) => void) | undefined,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const files = this.options.files;
    // 残片按内容哈希命名：服务器换了新版本时旧残片不会被拼进来。
    const partName = `hb-rustdesk-${artifact.sha256.slice(0, 16)}.apk.part`;
    const total = artifact.sizeBytes;
    let offset = (await files.size(partName)) ?? 0;
    if (offset > total) {
      await files.truncate(partName);
      offset = 0;
    }
    onProgress?.({ bytesWritten: offset, totalBytes: total });
    while (offset < total) {
      if (signal?.aborted) throw new Error("Remote assist download was cancelled.");
      const end = Math.min(offset + SEGMENT_BYTES, total) - 1;
      const response = await this.options.transport.request<ArrayBuffer>({
        method: "GET",
        url: REMOTE_ASSIST_ARTIFACT_PATH,
        headers: { Range: `bytes=${offset}-${end}` },
        responseType: "arraybuffer",
        timeoutMs: 0,
        authenticationFailurePolicy: "suppress-unauthorized",
        ...(signal ? { signal } : {}),
      });
      const bytes = new Uint8Array(response.data);
      if (response.status === 200) {
        // 服务端忽略了 Range、回了整包：整包长度对得上就直接用。
        if (bytes.length !== total) throw downloadError("Remote assist package length does not match.");
        await files.truncate(partName);
        await files.append(partName, bytes);
        offset = total;
      } else if (response.status === 206 && bytes.length === end - offset + 1) {
        await files.append(partName, bytes);
        offset += bytes.length;
      } else {
        await files.delete(partName);
        throw downloadError("Remote assist package segment is invalid.");
      }
      onProgress?.({ bytesWritten: offset, totalBytes: total });
    }
    if ((await files.size(partName)) !== total) {
      await files.delete(partName);
      throw downloadError("Remote assist package size does not match.");
    }
    // SHA-256 由原生层校验；不一致时它会拒装，这里删掉坏包让下次重下。
    await files.rename(partName, REMOTE_ASSIST_APK_FILE_NAME);
  }
}

export function resolveAction(
  installed: RemoteAssistInstalledStatus,
  server: RemoteAssistServerState,
): "install" | "update" | "open" | "conflict" | "none" {
  if (server.status !== "ready") return installed.installed ? "open" : "none";
  const artifact = server.config.artifact;
  // 受管平板：安装与更新都交给设备管家（它装的才不受「受限制的设置」限制），这里永远不给安装 / 更新。
  const managed = installed.managedByDeviceAgent === true;
  if (!installed.installed) return managed ? "none" : "install";
  if (
    installed.signingCertificateSha256 !== null &&
    installed.signingCertificateSha256 !== artifact.signingCertificateSha256
  ) {
    // 只拦「明确不同」的签名；读不出时交给原生层安装前再判断（它看得到签名轮换历史）。
    return "conflict";
  }
  if (!managed && (installed.versionCode ?? 0) < artifact.versionCode) return "update";
  return "open";
}

function requireNative(native: RemoteAssistNativePort | null): RemoteAssistNativePort {
  if (!native) throw new Error("Remote assist native module is unavailable.");
  return native;
}

function downloadError(message: string): Error {
  const error = new Error(message) as Error & { code: string };
  error.code = "REMOTE_ASSIST_DOWNLOAD_INVALID";
  return error;
}

function setupError(code: string): Error {
  const error = new Error(`Remote assist setup failed: ${code}`) as Error & { code: string };
  error.code = code;
  return error;
}
