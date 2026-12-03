import type { SecureStorePort } from "@/core/security/secure-storage";

/**
 * 顾客在线小票（付款后扫客显二维码查看 / 保存）的令牌与链接。
 *
 * 令牌由本机派生、不存库：
 *   mac   = HMAC-SHA256(key = 本机密钥(32 字节), message = ASCII("hb.pos.receipt.v1:" + 订单 GUID 小写带横杠))
 *   令牌  = mac 的前 12 个字节，每个字节取低 5 位查字母表，共 12 位
 * 同一台设备对同一张订单永远算出同一个令牌，所以「上传订单时带的令牌」与「客显二维码里的令牌」天然一致，
 * 上传重试也不会换令牌。必须与服务端 BlazorApp.Shared PosReceiptTokenFormat 逐字节一致，改这里要同步改服务端。
 *
 * 令牌等同「可打开这张小票的凭据」：不写日志、审计或错误上报。
 */

/** 小票页面的站点。写死为常量：不从接口返回值或请求头里取，避免被引到别的域名。 */
export const RECEIPT_SHARE_WEB_ORIGIN = "https://hotbargain.vip";
/** 小票短链路径前缀：完整链接 = 站点 + 前缀 + 令牌。 */
export const RECEIPT_SHARE_PATH_PREFIX = "/r/";

export const RECEIPT_SHARE_TOKEN_LENGTH = 12;
/** Crockford Base32（去掉易混的 I L O U）；32 个符号恰好对应 5 位，无取模偏差。 */
export const RECEIPT_SHARE_TOKEN_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 本机密钥的字节数（256 位）。 */
export const RECEIPT_SHARE_SECRET_BYTES = 32;

/** 派生消息的用途前缀：这把密钥以后挪作他用时，算出来的值也不会与小票令牌相同。 */
const DERIVATION_PURPOSE = "hb.pos.receipt.v1:";
const SHA256_BLOCK_BYTES = 64;
/** 本机密钥在系统安全存储（Keychain / Keystore）里的键名。 */
const RECEIPT_SHARE_SECRET_KEY = "hbpos.ipad.receipt-share-secret.v1";
const THIS_DEVICE_ONLY = { requireThisDeviceOnly: true } as const;
const guidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** 由运行时注入的 SHA-256（字节进、字节出）；生产用 Expo 原生摘要，测试用 Node。 */
export type Sha256Bytes = (data: Uint8Array) => Promise<Uint8Array>;

export interface ReceiptShareRandomPort {
  getRandomBytes(length: number): Promise<Uint8Array>;
}

/**
 * 按 RFC 2104 用现成的 SHA-256 摘要拼出 HMAC-SHA256（项目里只有摘要，没有现成的 HMAC）：
 *   HMAC(K, m) = H((K' ^ opad) || H((K' ^ ipad) || m))
 * K' = 密钥超过一个分组（64 字节）先做一次摘要，再右侧补零到 64 字节。
 */
export async function hmacSha256(
  key: Uint8Array,
  message: Uint8Array,
  sha256: Sha256Bytes,
): Promise<Uint8Array> {
  const normalizedKey =
    key.length > SHA256_BLOCK_BYTES ? await sha256(key) : key;
  const innerPad = new Uint8Array(SHA256_BLOCK_BYTES);
  const outerPad = new Uint8Array(SHA256_BLOCK_BYTES);
  for (let index = 0; index < SHA256_BLOCK_BYTES; index += 1) {
    // 密钥不足一个分组时右侧按 0 补齐。
    const keyByte = normalizedKey[index] ?? 0;
    innerPad[index] = keyByte ^ 0x36;
    outerPad[index] = keyByte ^ 0x5c;
  }
  const innerDigest = await sha256(concatBytes(innerPad, message));
  return sha256(concatBytes(outerPad, innerDigest));
}

/** 把字节映射成令牌：只用前 12 个字节，每个字节取低 5 位查字母表。 */
export function receiptShareTokenFromBytes(bytes: Uint8Array): string {
  if (bytes.length < RECEIPT_SHARE_TOKEN_LENGTH) {
    throw new Error("Receipt share token needs at least 12 bytes.");
  }
  let token = "";
  for (let index = 0; index < RECEIPT_SHARE_TOKEN_LENGTH; index += 1) {
    token += RECEIPT_SHARE_TOKEN_ALPHABET[bytes[index]! & 0x1f];
  }
  return token;
}

/** 订单 GUID 规范成服务端 Guid.ToString("D") 的形式：小写、带横杠；不是 GUID 直接抛错。 */
export function normalizeReceiptOrderGuid(orderGuid: string): string {
  const normalized = orderGuid.trim().toLowerCase();
  if (!guidPattern.test(normalized)) {
    throw new Error("Receipt share token requires an order GUID.");
  }
  return normalized;
}

export async function deriveReceiptShareToken(
  secret: Uint8Array,
  orderGuid: string,
  sha256: Sha256Bytes,
): Promise<string> {
  if (secret.length < RECEIPT_SHARE_SECRET_BYTES) {
    throw new Error("Receipt share secret must be at least 32 bytes.");
  }
  const message = asciiBytes(
    DERIVATION_PURPOSE + normalizeReceiptOrderGuid(orderGuid),
  );
  return receiptShareTokenFromBytes(await hmacSha256(secret, message, sha256));
}

/** 顾客扫码打开的小票链接。 */
export function receiptShareUrl(token: string): string {
  return `${RECEIPT_SHARE_WEB_ORIGIN}${RECEIPT_SHARE_PATH_PREFIX}${token}`;
}

/**
 * 本机小票令牌服务：管理本机密钥并按订单派生令牌。
 *
 * 本机密钥首次需要时用系统 CSPRNG 生成 32 字节，写入系统安全存储（仅本机可读、不随备份迁移），
 * 之后一直复用；与字段加密密钥（SensitivePayloadEncryptor）同一种存放方式。
 * 上传订单与显示二维码必须共用同一个实例：首次生成密钥靠这里的单飞保证两边拿到同一把。
 */
export class ReceiptShareTokenService {
  private secretPromise: Promise<Uint8Array> | null = null;

  public constructor(
    private readonly secureStore: SecureStorePort,
    private readonly dependencies: Readonly<{
      random: ReceiptShareRandomPort;
      sha256: Sha256Bytes;
    }>,
  ) {}

  public async tokenForOrder(orderGuid: string): Promise<string> {
    // 先校验订单号：不是 GUID 时不必去碰安全存储，更不该为它生成密钥。
    const normalized = normalizeReceiptOrderGuid(orderGuid);
    const secret = await this.getOrCreateSecret();
    return deriveReceiptShareToken(
      secret,
      normalized,
      this.dependencies.sha256,
    );
  }

  private getOrCreateSecret(): Promise<Uint8Array> {
    if (this.secretPromise) return this.secretPromise;
    const loading = this.loadOrCreateSecret().catch((error: unknown) => {
      // 读写失败不缓存：下次调用重新尝试。
      if (this.secretPromise === loading) this.secretPromise = null;
      throw error;
    });
    this.secretPromise = loading;
    return loading;
  }

  private async loadOrCreateSecret(): Promise<Uint8Array> {
    const stored = await this.secureStore.get(RECEIPT_SHARE_SECRET_KEY);
    const parsed = stored === null ? null : parseSecret(stored);
    if (parsed !== null) return parsed;

    // 没有（或已损坏）就重新生成并覆盖：已登记到服务端的旧令牌不受影响，之后的订单用新密钥。
    const secret = await this.dependencies.random.getRandomBytes(
      RECEIPT_SHARE_SECRET_BYTES,
    );
    if (
      !(secret instanceof Uint8Array) ||
      secret.length !== RECEIPT_SHARE_SECRET_BYTES
    ) {
      throw new Error("Secure random receipt share secret must be 32 bytes.");
    }
    await this.secureStore.set(
      RECEIPT_SHARE_SECRET_KEY,
      encodeHex(secret),
      THIS_DEVICE_ONLY,
    );
    return secret.slice();
  }
}

function parseSecret(value: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/u.test(value)) return null;
  const secret = new Uint8Array(RECEIPT_SHARE_SECRET_BYTES);
  for (let index = 0; index < RECEIPT_SHARE_SECRET_BYTES; index += 1) {
    secret[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return secret;
}

function encodeHex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

function asciiBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code > 0x7f) throw new Error("Receipt share message must be ASCII.");
    bytes[index] = code;
  }
  return bytes;
}

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const output = new Uint8Array(left.length + right.length);
  output.set(left, 0);
  output.set(right, left.length);
  return output;
}
