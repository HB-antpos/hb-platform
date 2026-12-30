/**
 * 公司版 RustDesk 的自动登记与心跳：让总部在公司地址簿里点一下就能远程连这台平板。
 *
 * 中文注释：
 * - 固定密码由本机随机生成，和操作号一起先写进安全存储（类似 WPF 的安装日志），再交给 RustDesk、提交中心；
 * - 同一操作号重复提交用同一密码，RustDesk 重装换了 ID 时中心刷新登记；
 * - 中心不认现有登记（令牌失效 / 改绑 / 序号落后）就换操作号重新登记，中心按设备覆盖旧记录；
 * - 收银员没有在线票据（离线 / 应急登录）时接口返回 403，这里只记状态、不重试轰炸。
 */
import { HbposApiError, type HbposTransport } from "@hb/pos-api-client/transport";


import {
  normalizeRemoteAssistClientState,
  normalizeRemoteAssistRegistration,
  REMOTE_ASSIST_HEARTBEAT_PATH,
  REMOTE_ASSIST_REGISTER_PATH,
  type RemoteAssistClientConfig,
  type RemoteAssistClientState,
  type RemoteAssistRegistration,
} from "./remote-assist-contract";
import type { RemoteAssistNativePort } from "./remote-assist-service";

import type { SecureStorePort } from "@/core/security/secure-storage";

export const REMOTE_ASSIST_REGISTRATION_KEY = "hbpos.android.remote-assist-registration.v1";

/** 中心明确拒绝（总开关关闭 / 设备不符）后多久再试，避免每个心跳周期都打一次。 */
const REJECTED_RETRY_MS = 10 * 60 * 1000;

export type RemoteAssistRegistrationStatus =
  /** 已登记且最近一次心跳成功。 */
  | "registered"
  /** 本次没能完成（网络等），下个周期重试。 */
  | "pending"
  /** 原生包没有登记能力，需要更新 HB POS 安装包。 */
  | "unsupported"
  /** 总部还没配好安装包或本机不是登记过的安卓平板。 */
  | "server-not-ready"
  | "not-installed"
  /** 已装的 RustDesk 没有登记服务，需要更新远程协助。 */
  | "client-outdated"
  /** RustDesk 签名与公司版不同。 */
  | "signer-conflict"
  /** 需要先打开一次 RustDesk，它才有配置。 */
  | "open-client-once"
  | "registration-disabled"
  | "not-eligible"
  /** 当前收银员没有在线票据（离线或应急登录）。 */
  | "cashier-offline";

export type RemoteAssistReadiness = Readonly<{
  registration: RemoteAssistRegistrationStatus;
  /** 读到 RustDesk 状态时才有；读不到为 null。 */
  client: RemoteAssistClientState | null;
  /** 平板锁屏是否设了 PIN / 密码 / 图案；读不到为 null。 */
  deviceSecure: boolean | null;
}>;

export type RemoteAssistRegistrarOptions = Readonly<{
  transport: HbposTransport;
  secrets: SecureStorePort;
  createId: () => string;
  randomBytes: (length: number) => Promise<Uint8Array>;
  now: () => number;
}>;

type StoredRegistration = Readonly<{
  version: 1;
  operationId: string;
  password: string;
  registration?: RemoteAssistRegistration & Readonly<{ rustdeskId: string; clientVersion: string }>;
}>;

export class RemoteAssistRegistrar {
  private provisionedThisRun = false;
  private rejected: Readonly<{ status: "registration-disabled" | "not-eligible"; until: number }> | null = null;
  private lastSequence = 0;
  private inFlight: Promise<RemoteAssistReadiness> | null = null;

  public constructor(private readonly options: RemoteAssistRegistrarOptions) {}

  /** 同时只跑一轮；定时器、回到前台与打开设置页撞在一起时共用结果。 */
  public sync(
    native: RemoteAssistNativePort,
    loadConfig: () => Promise<RemoteAssistClientConfig | null>,
  ): Promise<RemoteAssistReadiness> {
    this.inFlight ??= this.run(native, loadConfig).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async run(
    native: RemoteAssistNativePort,
    loadConfig: () => Promise<RemoteAssistClientConfig | null>,
  ): Promise<RemoteAssistReadiness> {
    if (!native.getProvisioningStatus || !native.provisionClient || !native.getDeviceInfo) {
      return readiness("unsupported");
    }
    const device = await native.getDeviceInfo().catch(() => null);
    const deviceSecure = device ? device.deviceSecure === true : null;
    const done = (registration: RemoteAssistRegistrationStatus, client: RemoteAssistClientState | null = null) =>
      readiness(registration, client, deviceSecure);

    const config = await loadConfig();
    if (!config) return done("server-not-ready");
    const installed = await native.getClientStatus();
    if (!installed.installed) {
      await this.reportNotInstalled();
      return done("not-installed");
    }
    const certificate = config.artifact.signingCertificateSha256;
    let client: RemoteAssistClientState;
    try {
      client = normalizeRemoteAssistClientState(
        await native.getProvisioningStatus({ expectedSigningCertificateSha256: certificate }),
      );
    } catch (error) {
      return done(nativeStatus(error));
    }
    if (!client.configReady) return done("open-client-once", client);

    let record = await this.loadRecord();
    // 每次进程启动设一次密码；之后只在有人改掉密码或接受方式时补设，保证地址簿里的密码一直可用。
    // 开机自启偏好同理：RustDesk 自己的设置页只要在缺授权时被打开过，就会把偏好悄悄改回关；
    // 之后一键设置补齐了电池优化与悬浮窗，偏好却不会自己恢复，清单就一直显示「开机自动启动：需处理」。
    // 授权已齐、偏好却是关的，就补设一次（登记服务的 provision 会把偏好写回开）。
    if (
      !this.provisionedThisRun ||
      !client.permanentPasswordSet ||
      client.verificationMethod !== "use-permanent-password" ||
      client.approveMode !== "password" ||
      (client.canStartOnBoot && !client.startOnBoot)
    ) {
      try {
        client = normalizeRemoteAssistClientState(
          await native.provisionClient({
            expectedSigningCertificateSha256: certificate,
            password: record.password,
          }),
        );
      } catch (error) {
        return done(nativeStatus(error), client);
      }
      this.provisionedThisRun = true;
    }
    const rustdeskId = client.id;
    if (!rustdeskId) return done("open-client-once", client);

    if (this.rejected && this.options.now() < this.rejected.until) return done(this.rejected.status, client);
    const clientVersion = `${installed.versionName ?? "unknown"}+${client.versionCode}`;
    const current = record.registration;
    if (!current || current.rustdeskId !== rustdeskId || current.clientVersion !== clientVersion) {
      try {
        const response = await this.options.transport.request<unknown>({
          method: "POST",
          url: REMOTE_ASSIST_REGISTER_PATH,
          data: {
            operationId: record.operationId,
            rustdeskId,
            clientVersion,
            password: record.password,
            deviceModel: device?.model?.slice(0, 120) || "Android",
          },
          authenticationFailurePolicy: "suppress-unauthorized",
        });
        record = {
          ...record,
          registration: { ...normalizeRemoteAssistRegistration(response.data), rustdeskId, clientVersion },
        };
        await this.saveRecord(record);
        this.rejected = null;
      } catch (error) {
        return done(await this.handleRegisterError(error), client);
      }
    }
    const heartbeat = await this.heartbeat(
      record,
      clientVersion,
      client.screenCaptureReady ? "running" : "stopped",
    );
    return done(heartbeat, client);
  }

  private async reportNotInstalled(): Promise<void> {
    const stored = await this.readStored();
    if (!stored?.registration) return;
    await this.heartbeat(stored, stored.registration.clientVersion, "notInstalled");
  }

  private async heartbeat(
    record: StoredRegistration,
    clientVersion: string,
    serviceStatus: "running" | "stopped" | "notInstalled",
  ): Promise<RemoteAssistRegistrationStatus> {
    const registration = record.registration;
    if (!registration) return "pending";
    // 用毫秒时间戳做序号，进程重启后仍然递增，不必每次心跳都写安全存储。
    this.lastSequence = Math.max(this.lastSequence + 1, this.options.now());
    try {
      await this.options.transport.request<unknown>({
        method: "POST",
        url: REMOTE_ASSIST_HEARTBEAT_PATH,
        data: {
          deviceId: registration.deviceId,
          monitorToken: registration.monitorToken,
          sequence: this.lastSequence,
          clientVersion,
          serviceStatus,
        },
        authenticationFailurePolicy: "suppress-unauthorized",
      });
      return "registered";
    } catch (error) {
      if (!(error instanceof HbposApiError) || error.kind !== "http") return "pending";
      // 中心核对过令牌与登记之后才限速：说明十秒内刚收过一次心跳，登记仍然有效。
      if (error.code === "REMOTE_MAINTENANCE_RATE_LIMITED") return "registered";
      if (error.code && HEARTBEAT_STALE_CODES.has(error.code)) {
        // 中心不再认这条登记：换操作号，下个周期重新登记（覆盖旧记录）。
        await this.saveRecord(await this.newRecord());
        return "pending";
      }
      if (error.status === 403) return "cashier-offline";
      return "pending";
    }
  }

  private async handleRegisterError(error: unknown): Promise<RemoteAssistRegistrationStatus> {
    if (!(error instanceof HbposApiError) || error.kind !== "http") return "pending";
    if (error.code === "REMOTE_MAINTENANCE_ANDROID_REGISTRATION_DISABLED" || error.code === "REMOTE_MAINTENANCE_DISABLED") {
      return this.reject("registration-disabled");
    }
    if (error.code === "REMOTE_MAINTENANCE_DEVICE_NOT_ELIGIBLE") return this.reject("not-eligible");
    if (error.code === "REMOTE_MAINTENANCE_PASSWORD_MISMATCH") {
      await this.saveRecord(await this.newRecord());
      return "pending";
    }
    // 无业务错误码的 403：POS API 的收银员票据策略没通过（离线 / 应急登录）。
    if (error.status === 403 && !error.code) return "cashier-offline";
    return "pending";
  }

  private reject(status: "registration-disabled" | "not-eligible"): RemoteAssistRegistrationStatus {
    this.rejected = { status, until: this.options.now() + REJECTED_RETRY_MS };
    return status;
  }

  private async loadRecord(): Promise<StoredRegistration> {
    const stored = await this.readStored();
    if (stored) return stored;
    const created = await this.newRecord();
    // 先落盘再用：进程中途退出时下次仍用同一操作号与密码，不会让中心和 RustDesk 对不上。
    await this.saveRecord(created);
    return created;
  }

  private async newRecord(): Promise<StoredRegistration> {
    const bytes = await this.options.randomBytes(24);
    const password = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    // 换了密码后要重新写进 RustDesk。
    this.provisionedThisRun = false;
    return { version: 1, operationId: this.options.createId(), password };
  }

  private async readStored(): Promise<StoredRegistration | null> {
    const raw = await this.options.secrets.get(REMOTE_ASSIST_REGISTRATION_KEY);
    if (!raw) return null;
    try {
      const value = JSON.parse(raw) as Partial<StoredRegistration>;
      if (value.version !== 1 || typeof value.operationId !== "string" || typeof value.password !== "string") return null;
      return value as StoredRegistration;
    } catch {
      return null;
    }
  }

  private async saveRecord(record: StoredRegistration): Promise<void> {
    await this.options.secrets.set(REMOTE_ASSIST_REGISTRATION_KEY, JSON.stringify(record), {
      requireThisDeviceOnly: true,
    });
  }
}

const HEARTBEAT_STALE_CODES = new Set([
  "REMOTE_MAINTENANCE_TOKEN_INVALID",
  "REMOTE_MAINTENANCE_SEQUENCE_REJECTED",
  "REMOTE_MAINTENANCE_DEVICE_DISABLED",
  "REMOTE_MAINTENANCE_DEVICE_NOT_FOUND",
]);

export function readiness(
  registration: RemoteAssistRegistrationStatus,
  client: RemoteAssistClientState | null = null,
  deviceSecure: boolean | null = null,
): RemoteAssistReadiness {
  return Object.freeze({ registration, client, deviceSecure });
}

function nativeStatus(error: unknown): RemoteAssistRegistrationStatus {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  if (code === "REMOTE_ASSIST_PROVISIONING_UNAVAILABLE") return "client-outdated";
  if (code === "REMOTE_ASSIST_INSTALLED_SIGNER_CONFLICT") return "signer-conflict";
  if (code === "REMOTE_ASSIST_PROVISIONING_CONFIG_NOT_READY") return "open-client-once";
  return "pending";
}
