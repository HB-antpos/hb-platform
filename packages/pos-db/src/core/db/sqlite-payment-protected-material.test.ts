import assert from "node:assert/strict";
import test from "node:test";

import type { CardSyncEvidenceV1 } from "@hb/pos-domain/core/contracts/payment";

import { ProtectedMaterialIntegrityError } from "./protected-material-integrity-error";
import {
  encryptPaymentProtectedMaterial,
  SqlitePaymentProtectedMaterialReader,
  type PaymentProtectedMaterialBinding,
} from "./sqlite-payment-protected-material";
import type {
  SqliteConnectionPort,
  SqlRunResult,
  SqlValue,
} from "./types";

const binding: PaymentProtectedMaterialBinding = {
  attemptId: "attempt-1",
  orderGuid: "order-1",
  provider: "square",
  operation: "refund",
  amountCents: -500,
};

const evidence: CardSyncEvidenceV1 = {
  version: 1,
  provider: "square",
  operation: "refund",
  processor: "Square",
  txnRef: "txn-1",
  authCode: "AUTH-1",
  cardType: "VISA",
  cardBin: 411111,
  maskedCardNumber: "411111******1111",
  merchantId: "merchant-1",
  responseCode: "00",
  responseText: "APPROVED",
  stan: "123456",
  bankDateTimeIso: "2026-07-28T00:00:00.000Z",
  amountCents: 500,
  refundReference: "refund-1",
};

const identityEncryptor = {
  async encrypt(plaintext: string) {
    return new TextEncoder().encode(plaintext);
  },
  async decrypt(ciphertext: Uint8Array) {
    return new TextDecoder().decode(ciphertext);
  },
};

test("卡号检查不把付款编号里的十六进制当卡号，真实卡号的常见写法仍拦截", async () => {
  // 2026-12-02 Kotara 卡单的真实编号：去掉字母后得到 203203234998735948（18 位，恰好通过 Luhn），旧规则误判为卡号。
  const kotaraAttemptId = "2f03e2a0-323f-49b9-a873-594dcbc8bfca";
  const notPan = [
    `MANUAL:${kotaraAttemptId}`,
    `HBZ-${kotaraAttemptId.replaceAll("-", "")}`,
    `HBZR-${kotaraAttemptId.replaceAll("-", "")}`,
  ];
  for (const txnRef of notPan) {
    const encrypted = await encryptPaymentProtectedMaterial(identityEncryptor, {
      voucherReservationToken: null,
      cardSyncEvidence: { ...evidence, txnRef },
    });
    assert.ok(encrypted instanceof Uint8Array, `${txnRef} 不应被判为卡号`);
  }

  const pan = [
    "4111111111111111",
    "4111 1111 1111 1111",
    "4111-1111-1111-1111",
    "4111.1111.1111.1111",
    "card 4111 1111 1111 1111 approved",
    "{\"approved\":true,\"pan\":\"4111111111111111\"}",
    "STAN 123456 4111111111111111",
  ];
  for (const responseText of pan) {
    await assert.rejects(
      () => encryptPaymentProtectedMaterial(identityEncryptor, {
        voucherReservationToken: null,
        cardSyncEvidence: { ...evidence, responseText },
      }),
      /unmasked PAN/,
      `${responseText} 应被判为卡号`,
    );
  }
});

test("卡号检查不把 UUID 连字符分段拼成卡号，UUID 旁边的真实卡号仍拦截", async () => {
  // 2026-12-06 Glendale 卡单的真实编号：4605026-7969-48 去掉连字符得 4605026796948（13 位，恰好通过 Luhn）。
  const glendaleAttemptId = "b4605026-7969-48a4-a84a-d6f7a4cd3aba";
  const notPan = [
    `MANUAL:${glendaleAttemptId}`,
    glendaleAttemptId,
    glendaleAttemptId.toUpperCase(),
    `HBZ-${glendaleAttemptId.replaceAll("-", "")}`,
  ];
  // 大批 UUIDv4 形状的编号一律不能被判为卡号（修复前约 0.2% 的手动刷卡参考号会中招）。
  // 用固定种子的线性同余生成器造编号，结果可复现，也不引入新的模块依赖。
  let seed = 20_261_206;
  const hex = (length: number): string => {
    let out = "";
    while (out.length < length) {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      out += (seed >>> 28).toString(16);
    }
    return out;
  };
  for (let index = 0; index < 5_000; index += 1) {
    const variant = "89ab"[Number.parseInt(hex(1), 16) % 4];
    const attemptId = `${hex(8)}-${hex(4)}-4${hex(3)}-${variant}${hex(3)}-${hex(12)}`;
    notPan.push(`MANUAL:${attemptId}`, `HBZ-${attemptId.replaceAll("-", "")}`);
  }
  for (const txnRef of notPan) {
    const encrypted = await encryptPaymentProtectedMaterial(identityEncryptor, {
      voucherReservationToken: null,
      cardSyncEvidence: { ...evidence, txnRef },
    });
    assert.ok(encrypted instanceof Uint8Array, `${txnRef} 不应被判为卡号`);
  }

  const pan = [
    `MANUAL:${glendaleAttemptId} 4111 1111 1111 1111`,
    `4111-1111-1111-1111 ${glendaleAttemptId}`,
    `ref ${glendaleAttemptId} card 4111111111111111`,
    `${glendaleAttemptId}#4111.1111.1111.1111`,
  ];
  for (const responseText of pan) {
    await assert.rejects(
      () => encryptPaymentProtectedMaterial(identityEncryptor, {
        voucherReservationToken: null,
        cardSyncEvidence: { ...evidence, responseText },
      }),
      /unmasked PAN/,
      `${responseText} 应被判为卡号`,
    );
  }
});

test("支付受保护 reader：明文 JSON、版本、shape 与双层 binding 损坏均分类为 typed integrity", async () => {
  const cases = [
    {
      expectedCode: "PROTECTED_MATERIAL_JSON_INVALID",
      row: paymentRow(new TextEncoder().encode("{")),
    },
    {
      expectedCode: "PROTECTED_MATERIAL_VERSION_INVALID",
      row: paymentRow(new TextEncoder().encode(JSON.stringify({
        version: 2,
        voucherReservationToken: null,
        cardSyncEvidence: evidence,
      }))),
    },
    {
      expectedCode: "PROTECTED_MATERIAL_SHAPE_INVALID",
      row: paymentRow(new TextEncoder().encode(JSON.stringify({
        version: 1,
        voucherReservationToken: null,
        cardSyncEvidence: {
          ...evidence,
          pan: "4111111111111111",
        },
      }))),
    },
    {
      expectedCode: "PROTECTED_MATERIAL_SHAPE_INVALID",
      row: paymentRow(envelope({
        ...evidence,
        responseText: "{\"pan\":\"4111111111111111\"}",
      })),
    },
    {
      expectedCode: "PROTECTED_MATERIAL_SHAPE_INVALID",
      row: {
        ...paymentRow(null),
        provider_payload_ciphertext: undefined,
      },
    },
    {
      expectedCode: "PROTECTED_MATERIAL_BINDING_MISMATCH",
      row: {
        ...paymentRow(envelope(evidence)),
        order_guid: "another-order",
      },
    },
    {
      expectedCode: "PROTECTED_MATERIAL_BINDING_MISMATCH",
      row: paymentRow(envelope({
        ...evidence,
        amountCents: 499,
      })),
    },
  ] as const;

  for (const item of cases) {
    const reader = new SqlitePaymentProtectedMaterialReader(
      connectionReturning(item.row),
      identityEncryptor,
    );
    await assert.rejects(
      () => reader.read(binding),
      (error: unknown) =>
        error instanceof ProtectedMaterialIntegrityError &&
        error.code === item.expectedCode,
      item.expectedCode,
    );
  }
});

test("支付受保护 reader：无 attempt 或无 evidence 返回 null，DB/decrypt 错误原样透传", async () => {
  assert.equal(
    await new SqlitePaymentProtectedMaterialReader(
      connectionReturning(null),
      identityEncryptor,
    ).read(binding),
    null,
  );
  assert.equal(
    await new SqlitePaymentProtectedMaterialReader(
      connectionReturning(paymentRow(null)),
      identityEncryptor,
    ).read(binding),
    null,
  );
  assert.equal(
    await new SqlitePaymentProtectedMaterialReader(
      connectionReturning(envelopeRow(null)),
      identityEncryptor,
    ).read(binding),
    null,
  );

  const databaseError = new Error("database unavailable");
  const databaseReader = new SqlitePaymentProtectedMaterialReader(
    connectionThrowing(databaseError),
    identityEncryptor,
  );
  await assert.rejects(
    () => databaseReader.read(binding),
    (error: unknown) => error === databaseError,
  );

  const decryptError = new Error("keychain unavailable");
  const decryptReader = new SqlitePaymentProtectedMaterialReader(
    connectionReturning(envelopeRow(evidence)),
    {
      ...identityEncryptor,
      async decrypt() {
        throw decryptError;
      },
    },
  );
  await assert.rejects(
    () => decryptReader.read(binding),
    (error: unknown) => error === decryptError,
  );
});

function paymentRow(ciphertext: Uint8Array | null): Record<string, unknown> {
  return {
    attempt_id: binding.attemptId,
    order_guid: binding.orderGuid,
    provider: binding.provider,
    operation: binding.operation,
    amount_cents: binding.amountCents,
    provider_payload_ciphertext: ciphertext,
  };
}

function envelopeRow(
  cardSyncEvidence: CardSyncEvidenceV1 | null,
): Record<string, unknown> {
  return paymentRow(envelope(cardSyncEvidence));
}

function envelope(
  cardSyncEvidence: CardSyncEvidenceV1 | null,
): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({
    version: 1,
    voucherReservationToken: null,
    cardSyncEvidence,
  }));
}

function connectionReturning(
  row: Record<string, unknown> | null,
): SqliteConnectionPort {
  return connectionWithGetFirst(async () => row);
}

function connectionThrowing(error: Error): SqliteConnectionPort {
  return connectionWithGetFirst(async () => {
    throw error;
  });
}

function connectionWithGetFirst(
  getFirst: () => Promise<Record<string, unknown> | null>,
): SqliteConnectionPort {
  const unsupported = (): Promise<never> =>
    Promise.reject(new Error("unsupported test connection operation"));
  return {
    exec: unsupported,
    run: unsupported as (
      sql: string,
      parameters?: readonly SqlValue[],
    ) => Promise<SqlRunResult>,
    async getFirst<T extends object>() {
      return await getFirst() as T | null;
    },
    getAll: unsupported,
    withExclusiveTransaction: unsupported,
    close: async () => undefined,
  };
}
