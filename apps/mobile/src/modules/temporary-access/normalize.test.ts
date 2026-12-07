import assert from "node:assert/strict";
import test from "node:test";
import { normalizeStoreUserTemporaryAccess, normalizeTemporaryAccessItems } from "./normalize";

test("当前账号的临时权限：驼峰与帕斯卡都认，缺的名称用代码补", () => {
  assert.deepEqual(
    normalizeTemporaryAccessItems([
      {
        featureKey: "product-query",
        routeName: "product-query",
        storeCode: "1002",
        storeName: "Glendale",
        status: "active",
        expiresOn: "2026-12-07",
        expiresToday: true,
      },
      { FeatureKey: "packing", StoreCode: "1003", Status: "WaitingClockIn", ExpiresOn: "2026-12-10T00:00:00", ExpiresToday: false },
    ]),
    [
      {
        featureKey: "product-query",
        routeName: "product-query",
        storeCode: "1002",
        storeName: "Glendale",
        status: "active",
        expiresOn: "2026-12-07",
        expiresToday: true,
      },
      {
        featureKey: "packing",
        routeName: "packing",
        storeCode: "1003",
        storeName: "1003",
        status: "waitingClockIn",
        // 只取日期，不按设备时区换算。
        expiresOn: "2026-12-10",
        expiresToday: false,
      },
    ],
  );
});

test("旧后端没有字段时为空；不认识的功能、状态和缺分店的记录忽略，不当成可用", () => {
  assert.deepEqual(normalizeTemporaryAccessItems(undefined), []);
  assert.deepEqual(normalizeTemporaryAccessItems({}), []);
  assert.deepEqual(
    normalizeTemporaryAccessItems([
      null,
      "active",
      { featureKey: "cash", storeCode: "1002", status: "active" },
      { featureKey: "packing", storeCode: "1002", status: "paused" },
      { featureKey: "packing", status: "active" },
    ]),
    [],
  );
});

test("店长查看某个店员：解析开关、日期范围和每个功能的授权", () => {
  assert.deepEqual(
    normalizeStoreUserTemporaryAccess({
      enabled: true,
      storeCode: "1002",
      storeToday: "2026-12-07",
      maxExpiresOn: "2027-12-07",
      features: [
        {
          featureKey: "product-query",
          hasPermanentAccess: false,
          canGrant: true,
          grant: { status: "active", expiresOn: "2026-12-10", expiresToday: false, grantedByName: "Amy", grantedAtUtc: "2026-12-07T01:00:00Z" },
        },
        { featureKey: "price-updates", hasPermanentAccess: true, canGrant: true, grant: null },
        { featureKey: "future-feature", hasPermanentAccess: false, canGrant: true },
      ],
    }),
    {
      enabled: true,
      storeCode: "1002",
      storeToday: "2026-12-07",
      maxExpiresOn: "2027-12-07",
      features: [
        {
          featureKey: "product-query",
          hasPermanentAccess: false,
          canGrant: true,
          grant: { status: "active", expiresOn: "2026-12-10", expiresToday: false, grantedByName: "Amy", grantedAtUtc: "2026-12-07T01:00:00Z" },
        },
        { featureKey: "price-updates", hasPermanentAccess: true, canGrant: true, grant: null },
      ],
    },
  );
});

test("返回结构不对时抛错，不能把「没读到」显示成「没授权」", () => {
  for (const payload of [null, undefined, [], {}, { features: null }]) {
    assert.throws(() => normalizeStoreUserTemporaryAccess(payload), /Invalid temporary access response/);
  }
});
