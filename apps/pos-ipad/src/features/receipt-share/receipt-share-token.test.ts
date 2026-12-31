import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import test from "node:test";

import {
  RECEIPT_SHARE_TOKEN_ALPHABET,
  ReceiptShareTokenService,
  deriveReceiptShareToken,
  hmacSha256,
  normalizeReceiptOrderGuid,
  receiptShareTokenFromBytes,
  receiptShareUrl,
  type Sha256Bytes,
} from "./receipt-share-token";

import type {
  SecureStorePort,
  SecureStoreWriteOptions,
} from "@/core/security/secure-storage";

const nodeSha256: Sha256Bytes = async (data) =>
  new Uint8Array(createHash("sha256").update(data).digest());

const ORDER_GUID = "6f1d2c4e-8a3b-4f7e-9c21-5b0e7f3a9c2e";
/** 与服务端 PosReceiptTokenFormat 共用的测试向量：密钥 = 字节 0x00..0x1F。 */
const VECTOR_SECRET = Uint8Array.from({ length: 32 }, (_value, index) => index);
const VECTOR_TOKEN = "PVB5A3S1KCWH";

class MemorySecureStore implements SecureStorePort {
  public readonly values = new Map<string, string>();
  public readonly writes: { key: string; options: SecureStoreWriteOptions }[] = [];
  public reads = 0;
  public failNextGet = false;

  public async get(key: string): Promise<string | null> {
    this.reads += 1;
    if (this.failNextGet) {
      this.failNextGet = false;
      throw new Error("keychain unavailable");
    }
    return this.values.get(key) ?? null;
  }

  public async set(
    key: string,
    value: string,
    options: SecureStoreWriteOptions,
  ): Promise<void> {
    this.writes.push({ key, options });
    this.values.set(key, value);
  }

  public async remove(key: string): Promise<void> {
    this.values.delete(key);
  }
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

test("HMAC-SHA256（RFC 2104 自拼）与 RFC 4231 测试向量一致", async () => {
  // RFC 4231 Test Case 1
  assert.equal(
    hex(
      await hmacSha256(
        new Uint8Array(20).fill(0x0b),
        new TextEncoder().encode("Hi There"),
        nodeSha256,
      ),
    ),
    "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
  );
  // RFC 4231 Test Case 2：密钥比分组短
  assert.equal(
    hex(
      await hmacSha256(
        new TextEncoder().encode("Jefe"),
        new TextEncoder().encode("what do ya want for nothing?"),
        nodeSha256,
      ),
    ),
    "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
  );
  // RFC 4231 Test Case 6：密钥 131 字节，超过一个分组，必须先做一次摘要
  assert.equal(
    hex(
      await hmacSha256(
        new Uint8Array(131).fill(0xaa),
        new TextEncoder().encode(
          "Test Using Larger Than Block-Size Key - Hash Key First",
        ),
        nodeSha256,
      ),
    ),
    "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54",
  );
});

test("HMAC-SHA256 对各种密钥 / 消息长度都与 Node 内置实现逐字节一致", async () => {
  for (const keyLength of [0, 1, 31, 32, 63, 64, 65, 200]) {
    for (const messageLength of [0, 1, 55, 56, 64, 119, 300]) {
      const key = new Uint8Array(randomBytes(keyLength));
      const message = new Uint8Array(randomBytes(messageLength));
      assert.equal(
        hex(await hmacSha256(key, message, nodeSha256)),
        createHmac("sha256", key).update(message).digest("hex"),
        `key=${keyLength} message=${messageLength}`,
      );
    }
  }
});

test("令牌派生：与服务端共用的测试向量", async () => {
  assert.equal(
    await deriveReceiptShareToken(VECTOR_SECRET, ORDER_GUID, nodeSha256),
    VECTOR_TOKEN,
  );
  // 订单 GUID 大小写、首尾空白不影响结果（服务端用小写带横杠文本）。
  assert.equal(
    await deriveReceiptShareToken(
      VECTOR_SECRET,
      `  ${ORDER_GUID.toUpperCase()} `,
      nodeSha256,
    ),
    VECTOR_TOKEN,
  );
  assert.equal(
    receiptShareUrl(VECTOR_TOKEN),
    "https://hotbargain.vip/r/PVB5A3S1KCWH",
  );
});

test("令牌映射只用前 12 个字节的低 5 位；字母表不含 I L O U", () => {
  assert.equal(RECEIPT_SHARE_TOKEN_ALPHABET.length, 32);
  assert.doesNotMatch(RECEIPT_SHARE_TOKEN_ALPHABET, /[ILOU]/u);
  const bytes = Uint8Array.from([
    0x00, 0x1f, 0x20, 0x3f, 0xff, 0xe0, 0x0a, 0x12, 0x13, 0x14, 0x15, 0x16,
    // 第 13 个字节起不参与
    0x01, 0x02,
  ]);
  assert.equal(receiptShareTokenFromBytes(bytes), "0Z0ZZ0AJKMNP");
  assert.throws(() => receiptShareTokenFromBytes(new Uint8Array(11)));
});

test("不是订单 GUID 或密钥不足 32 字节时拒绝派生", async () => {
  assert.throws(() => normalizeReceiptOrderGuid("not-a-guid"));
  assert.throws(() => normalizeReceiptOrderGuid(ORDER_GUID.replaceAll("-", "")));
  await assert.rejects(
    deriveReceiptShareToken(new Uint8Array(31), ORDER_GUID, nodeSha256),
  );
  await assert.rejects(
    deriveReceiptShareToken(VECTOR_SECRET, "payment:1:2", nodeSha256),
  );
});

test("本机密钥：首次用 CSPRNG 生成 32 字节并写入仅本机可读的安全存储，之后一直复用", async () => {
  const store = new MemorySecureStore();
  let generated = 0;
  const service = new ReceiptShareTokenService(store, {
    random: {
      getRandomBytes: async (length) => {
        generated += 1;
        assert.equal(length, 32);
        return VECTOR_SECRET.slice();
      },
    },
    sha256: nodeSha256,
  });

  // 并发首次调用（上传订单与显示二维码同时触发）只生成一把密钥。
  const [first, second] = await Promise.all([
    service.tokenForOrder(ORDER_GUID),
    service.tokenForOrder(ORDER_GUID),
  ]);
  assert.equal(first, VECTOR_TOKEN);
  assert.equal(second, VECTOR_TOKEN);
  assert.equal(generated, 1);
  assert.equal(store.writes.length, 1);
  assert.deepEqual(store.writes[0]?.options, { requireThisDeviceOnly: true });
  assert.equal(store.writes[0]?.key, "hbpos.ipad.receipt-share-secret.v1");
  assert.equal(
    store.values.get("hbpos.ipad.receipt-share-secret.v1"),
    hex(VECTOR_SECRET),
  );

  // 新实例（App 重启）读回同一把密钥，同一订单得到同一令牌，不再生成。
  const restarted = new ReceiptShareTokenService(store, {
    random: {
      getRandomBytes: async () => {
        throw new Error("must reuse the stored secret");
      },
    },
    sha256: nodeSha256,
  });
  assert.equal(await restarted.tokenForOrder(ORDER_GUID), VECTOR_TOKEN);
  // 不同订单得到不同令牌。
  assert.notEqual(
    await restarted.tokenForOrder("018f1b9b-47c5-7c1b-9f8e-39c5cb3b9d01"),
    VECTOR_TOKEN,
  );
});

test("本机密钥：存储值损坏时重新生成；读取失败不缓存，下次重试", async () => {
  const store = new MemorySecureStore();
  store.values.set("hbpos.ipad.receipt-share-secret.v1", "corrupted");
  const service = new ReceiptShareTokenService(store, {
    random: { getRandomBytes: async () => VECTOR_SECRET.slice() },
    sha256: nodeSha256,
  });
  store.failNextGet = true;
  await assert.rejects(service.tokenForOrder(ORDER_GUID));
  assert.equal(store.writes.length, 0, "读取失败时不能误生成并覆盖密钥");

  assert.equal(await service.tokenForOrder(ORDER_GUID), VECTOR_TOKEN);
  assert.equal(store.writes.length, 1, "损坏的值被新密钥覆盖");
});

test("订单号不是 GUID 时不触碰安全存储，也不生成密钥", async () => {
  const store = new MemorySecureStore();
  const service = new ReceiptShareTokenService(store, {
    random: {
      getRandomBytes: async () => {
        throw new Error("must not generate");
      },
    },
    sha256: nodeSha256,
  });
  await assert.rejects(service.tokenForOrder("not-a-guid"));
  assert.equal(store.reads, 0);
  assert.equal(store.writes.length, 0);
});

test("随机源返回的长度不对时拒绝落盘", async () => {
  const store = new MemorySecureStore();
  const service = new ReceiptShareTokenService(store, {
    random: { getRandomBytes: async () => new Uint8Array(16) },
    sha256: nodeSha256,
  });
  await assert.rejects(service.tokenForOrder(ORDER_GUID));
  assert.equal(store.writes.length, 0);
});
