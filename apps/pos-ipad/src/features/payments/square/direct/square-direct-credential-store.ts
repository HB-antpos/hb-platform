import type { SecureStorePort } from "@/core/security/secure-storage";

import { squareEnvironmentName, type SquareEnvironmentName } from "./square-direct-wire";

/** 本机令牌最长保留 12 小时；服务端给得更长也只信到这里。 */
export const SQUARE_DIRECT_CREDENTIAL_MAX_AGE_MS = 12 * 60 * 60_000;
/** 系统对时会有小幅回拨，1 分钟以内不算「时间被调早」。 */
const CLOCK_ROLLBACK_TOLERANCE_MS = 60_000;
const ENVIRONMENTS: readonly SquareEnvironmentName[] = ["Production", "Sandbox"];

export type SquareDirectDevice = Readonly<{ storeCode: string; deviceCode: string }>;

export type SquareDirectCredential = Readonly<{
  environment: SquareEnvironmentName;
  accessToken: string;
  issuedAtMs: number;
  validUntilMs: number;
}>;

/**
 * Square 访问令牌的本机存储。令牌只写进系统加密存储（iPad 钥匙串 / 安卓 Keystore），固定「仅限本机」，
 * 不进 SQLite、日志和异常。写不进去就当没有令牌、走 POS API，绝不退回明文保存。
 *
 * 和门店号、设备号存在一起，读取时对不上就删：换门店、重新注册、iPad 卸载重装后钥匙串里的残留都不会被误用。
 * 所有方法都不抛异常，付款流程不能被令牌存储的故障打断。
 */
export class SquareDirectCredentialStore {
  private readonly cached = new Map<SquareEnvironmentName, SquareDirectCredential>();
  /** 已经决定删除的环境。系统存储删不掉时，本进程也不能再读回来用。 */
  private readonly removed = new Set<SquareEnvironmentName>();

  public constructor(
    private readonly secureStore: SecureStorePort,
    private readonly device: SquareDirectDevice | null,
    private readonly nowMs: () => number,
  ) {}

  /** 读取仍然有效的令牌；过期、时间被调早、门店或设备对不上、读不出，一律删除并返回 null。 */
  public async load(environment: SquareEnvironmentName): Promise<SquareDirectCredential | null> {
    if (this.removed.has(environment)) return null;
    const cached = this.cached.get(environment);
    if (cached) {
      if (this.isUsable(cached)) return cached;
      await this.remove(environment);
      return null;
    }
    let raw: string | null;
    try {
      raw = await this.secureStore.get(storageKey(environment));
    } catch {
      await this.remove(environment);
      return null;
    }
    if (raw === null || raw === "") return null;
    // 读取期间可能刚好删过或重新领过，以后来的结果为准。
    if (this.removed.has(environment)) return null;
    const newer = this.cached.get(environment);
    if (newer) return newer;
    const stored = this.parse(environment, raw);
    if (!stored || !this.isUsable(stored)) {
      await this.remove(environment);
      return null;
    }
    this.cached.set(environment, stored);
    return stored;
  }

  /**
   * 不读系统存储，只看本进程里已经读出来的令牌此刻还能不能用。
   * 启动时会把还有效的令牌读进来，重新领到的也会放进来；给「服务器断开时 Square 还能不能刷」这种同步判断用。
   */
  public hasUsableCached(environment: SquareEnvironmentName): boolean {
    if (this.removed.has(environment)) return false;
    const cached = this.cached.get(environment);
    return cached !== undefined && this.isUsable(cached);
  }

  /** 保存新领到的令牌。返回 false 表示没存成，本机视为没有令牌。 */
  public async save(
    environment: SquareEnvironmentName,
    accessToken: string,
    validUntilMs: number,
  ): Promise<boolean> {
    const issuedAtMs = this.nowMs();
    const credential: SquareDirectCredential = Object.freeze({
      environment,
      accessToken,
      issuedAtMs,
      validUntilMs: Math.min(validUntilMs, issuedAtMs + SQUARE_DIRECT_CREDENTIAL_MAX_AGE_MS),
    });
    if (!this.device || !accessToken.trim() || !this.isUsable(credential)) return false;
    try {
      await this.secureStore.set(
        storageKey(environment),
        JSON.stringify({
          version: 1,
          ...credential,
          storeCode: this.device.storeCode,
          deviceCode: this.device.deviceCode,
        }),
        { requireThisDeviceOnly: true },
      );
    } catch {
      await this.remove(environment);
      return false;
    }
    this.removed.delete(environment);
    this.cached.set(environment, credential);
    return true;
  }

  public async remove(environment: SquareEnvironmentName): Promise<void> {
    this.cached.delete(environment);
    this.removed.add(environment);
    try {
      await this.secureStore.remove(storageKey(environment));
    } catch {
      // 中文注释：系统存储暂时删不掉时，本进程已经不再读它；下次启动会再清一次，最长 12 小时后也会过期。
    }
  }

  public async removeAll(): Promise<void> {
    for (const environment of ENVIRONMENTS) await this.remove(environment);
  }

  /** 启动时清掉过期的和对不上的。 */
  public async purgeUnusable(): Promise<void> {
    for (const environment of ENVIRONMENTS) await this.load(environment);
  }

  private isUsable(credential: SquareDirectCredential): boolean {
    const nowMs = this.nowMs();
    return (
      nowMs >= credential.issuedAtMs - CLOCK_ROLLBACK_TOLERANCE_MS &&
      nowMs < credential.validUntilMs &&
      credential.validUntilMs - credential.issuedAtMs <= SQUARE_DIRECT_CREDENTIAL_MAX_AGE_MS
    );
  }

  private parse(environment: SquareEnvironmentName, raw: string): SquareDirectCredential | null {
    let value: Readonly<Record<string, unknown>>;
    try {
      value = JSON.parse(raw) as Readonly<Record<string, unknown>>;
    } catch {
      return null;
    }
    if (
      typeof value !== "object" ||
      value === null ||
      value.version !== 1 ||
      squareEnvironmentName(value.environment) !== environment ||
      typeof value.accessToken !== "string" ||
      !value.accessToken.trim() ||
      typeof value.issuedAtMs !== "number" ||
      !Number.isFinite(value.issuedAtMs) ||
      typeof value.validUntilMs !== "number" ||
      !Number.isFinite(value.validUntilMs) ||
      !this.device ||
      value.storeCode !== this.device.storeCode ||
      value.deviceCode !== this.device.deviceCode
    ) {
      return null;
    }
    return Object.freeze({
      environment,
      accessToken: value.accessToken,
      issuedAtMs: value.issuedAtMs,
      validUntilMs: value.validUntilMs,
    });
  }
}

/** 注销设备时用：不需要知道门店和设备，直接删掉两个环境的令牌。 */
export async function clearSquareDirectCredentials(secureStore: SecureStorePort): Promise<void> {
  for (const environment of ENVIRONMENTS) await secureStore.remove(storageKey(environment));
}

/**
 * 总部停用了这台设备就删掉令牌：平板丢了，停用设备之后令牌不该还留在上面。
 * 启动和收到「设备无权」时调用；恢复使用后，进付款页会重新领。失败不抛，不影响锁机。
 */
export async function clearSquareDirectCredentialsIfLocked(
  deviceLock: Readonly<{ isLocked(): Promise<boolean> }>,
  secureStore: SecureStorePort,
): Promise<void> {
  try {
    if (await deviceLock.isLocked()) await clearSquareDirectCredentials(secureStore);
  } catch {
    // 下次启动会再删一次。
  }
}

function storageKey(environment: SquareEnvironmentName): string {
  return `hbpos.ipad.square-direct-credential.${environment.toLowerCase()}.v1`;
}
