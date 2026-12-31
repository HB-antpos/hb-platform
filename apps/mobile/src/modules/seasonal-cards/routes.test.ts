import assert from "node:assert/strict";
import {
  buildSeasonalCardCountHref,
  buildSeasonalCardsHref,
  isSeasonalCardsPath,
  parseSeasonalCardCountParams,
  parseSeasonalCardsParams,
  resolveSeasonalCardNotificationHref,
} from "./routes";

assert.equal(buildSeasonalCardsHref(), "/(shell)/seasonal-cards");
assert.equal(buildSeasonalCardsHref(null), "/(shell)/seasonal-cards");
assert.equal(buildSeasonalCardsHref("1013"), "/(shell)/seasonal-cards?storeCode=1013");
assert.deepEqual(parseSeasonalCardsParams({ storeCode: ["1013", "1014"] }), { storeCode: "1013" });
assert.deepEqual(parseSeasonalCardsParams({ storeCode: "../x" }), { storeCode: "" });
assert.deepEqual(parseSeasonalCardsParams({}), { storeCode: "" });

const target = { taskGuid: "t 1", storeCode: "1013", supplierCode: "A&B" };
const href = buildSeasonalCardCountHref(target);
assert.equal(href, "/(shell)/seasonal-card-count?taskGuid=t%201&storeCode=1013&supplierCode=A%26B");
assert.deepEqual(
  parseSeasonalCardCountParams(Object.fromEntries(new URLSearchParams(href.split("?")[1]))),
  target,
  "供应商编码里的特殊字符来回不变",
);

assert.equal(resolveSeasonalCardNotificationHref("system.test", { storeCode: "1013" }), null);
assert.equal(
  resolveSeasonalCardNotificationHref("seasonal-card.task", { storeCode: " 1013 " }),
  "/(shell)/seasonal-cards?storeCode=1013",
);
for (const bad of [undefined, null, "x", {}, { storeCode: 1013 }, { storeCode: "../settings" }, { storeCode: "" }]) {
  assert.equal(resolveSeasonalCardNotificationHref("seasonal-card.task", bad), "/(shell)/seasonal-cards");
}

assert.equal(isSeasonalCardsPath("/seasonal-cards"), true);
assert.equal(isSeasonalCardsPath("/seasonal-card-count"), true);
assert.equal(isSeasonalCardsPath("/seasonal-product-insights"), false);
assert.equal(isSeasonalCardsPath(null), false);

console.log("routes.test.ts: ok");
