import assert from "node:assert/strict";
import {
  buildCreateEntryInput,
  createEmptyEntryForm,
  ENTRY_FORM_FIELD_ORDER,
  firstEntryFormErrorField,
  hasEntryFormErrors,
  isEntryFormDirty,
  isRenewAtMax,
  normalizeText,
  renewMinDay,
  validateDisputeNote,
  validateEntryForm,
  validateExpiry,
  validatePhotoSet,
  validateRenewExpiry,
  validateWithdrawReason,
  type EntryFormValues,
  parseCaptureSource,
} from "./entry-form";
import type { FacePhotoDraft } from "./types";

const NOW = new Date(2026, 9, 13, 12, 0, 0, 0); // 2026-10-13 本地中午

function photo(overrides: Partial<FacePhotoDraft> = {}): FacePhotoDraft {
  return { key: "p1", base64: "AAAA", byteSize: 1024, width: 800, height: 600, previewDataUri: "data:image/jpeg;base64,AAAA", ...overrides };
}

function valid(overrides: Partial<EntryFormValues> = {}): EntryFormValues {
  return {
    incidentCategory: 1,
    categoryNote: "",
    evidenceRef: "INC-2026-001",
    storeScope: ["1008"],
    expiresOn: "2026-12-31",
    ...overrides,
  };
}

// ───────── 通过的基线 ─────────
assert.deepEqual(validateEntryForm(valid(), [photo()], NOW), {});

// ───────── 事件类别：枚举，没有「一般偷窃」 ─────────
assert.equal(validateEntryForm(valid({ incidentCategory: null }), [photo()], NOW).incidentCategory?.key, "validation.categoryRequired");
assert.equal(validateEntryForm(valid({ incidentCategory: 4 }), [photo()], NOW).incidentCategory?.key, "validation.categoryRequired", "不存在的类别（如一般偷窃）被拒绝");
assert.equal(validateEntryForm(valid({ incidentCategory: 0 }), [photo()], NOW).incidentCategory?.key, "validation.categoryRequired");
for (const category of [1, 2, 3]) {
  const errors = validateEntryForm(valid({ incidentCategory: category, categoryNote: category === 3 ? "说明" : "" }), [photo()], NOW);
  assert.equal(errors.incidentCategory, undefined);
}

// ───────── Other 必须说明；说明 ≤200 ─────────
assert.equal(validateEntryForm(valid({ incidentCategory: 3, categoryNote: "   " }), [photo()], NOW).categoryNote?.key, "validation.categoryNoteRequired");
assert.equal(validateEntryForm(valid({ incidentCategory: 3, categoryNote: "x".repeat(200) }), [photo()], NOW).categoryNote, undefined);
assert.equal(validateEntryForm(valid({ incidentCategory: 3, categoryNote: "x".repeat(201) }), [photo()], NOW).categoryNote?.key, "validation.categoryNoteTooLong");
assert.equal(validateEntryForm(valid({ incidentCategory: 1, categoryNote: "x".repeat(201) }), [photo()], NOW).categoryNote?.key, "validation.categoryNoteTooLong");

// ───────── 证据编号必填，≤100 ─────────
assert.equal(validateEntryForm(valid({ evidenceRef: "  " }), [photo()], NOW).evidenceRef?.key, "validation.evidenceRefRequired");
assert.equal(validateEntryForm(valid({ evidenceRef: "E".repeat(100) }), [photo()], NOW).evidenceRef, undefined);
assert.deepEqual(validateEntryForm(valid({ evidenceRef: "E".repeat(101) }), [photo()], NOW).evidenceRef, { key: "validation.evidenceRefTooLong", params: { max: 100 } });

// ───────── 至少一家生效门店 ─────────
assert.equal(validateEntryForm(valid({ storeScope: [] }), [photo()], NOW).storeScope?.key, "validation.storeScopeRequired");

// ───────── 到期日：必填，明天 ~ 12 个月 ─────────
assert.equal(validateExpiry("", NOW)?.key, "validation.expiresRequired");
assert.equal(validateExpiry("2026-02-30", NOW)?.key, "validation.expiresRequired");
assert.equal(validateExpiry("2026-10-13", NOW)?.key, "validation.expiresPast", "今天不行，必须晚于今天");
assert.equal(validateExpiry("2026-10-12", NOW)?.key, "validation.expiresPast");
assert.equal(validateExpiry("2026-10-14", NOW), null, "明天是最早可选");
assert.equal(validateExpiry("2027-10-13", NOW), null, "今天起 12 个月是最晚可选");
assert.deepEqual(validateExpiry("2027-10-14", NOW), { key: "validation.expiresTooFar", params: { months: 12 } });

// ───────── 续期的新到期日：晚于今天、晚于原到期日、最晚今天起 12 个月 ─────────
{
  /** 手机本地时区某天 0 点对应的 UTC 时刻（条目的到期时刻就是这样存的）。 */
  const localMidnight = (year: number, month: number, day: number) => new Date(year, month - 1, day, 0, 0, 0, 0).toISOString();
  // 生效中、12 月 1 日到期：最早可选 12 月 2 日（选 12 月 1 日当天不晚于原到期时刻）
  const activeExpiry = localMidnight(2026, 12, 1);
  assert.equal(renewMinDay(activeExpiry, NOW), "2026-12-02");
  assert.equal(validateRenewExpiry("", activeExpiry, NOW)?.key, "validation.expiresRequired");
  assert.equal(validateRenewExpiry("2026-10-13", activeExpiry, NOW)?.key, "validation.expiresPast");
  assert.equal(validateRenewExpiry("2026-11-15", activeExpiry, NOW)?.key, "validation.renewNotLater", "比原到期日还早");
  assert.equal(validateRenewExpiry("2026-12-01", activeExpiry, NOW)?.key, "validation.renewNotLater", "等于原到期日也不行");
  assert.equal(validateRenewExpiry("2026-12-02", activeExpiry, NOW), null);
  assert.equal(validateRenewExpiry("2027-10-13", activeExpiry, NOW), null, "今天起 12 个月是最晚可选");
  assert.deepEqual(validateRenewExpiry("2027-10-14", activeExpiry, NOW), { key: "validation.expiresTooFar", params: { months: 12 } });
  assert.equal(isRenewAtMax(activeExpiry, NOW), false);

  // 已到期（保留期内续期）：原到期日在过去，最早可选就是明天
  const expired = localMidnight(2026, 10, 1);
  assert.equal(renewMinDay(expired, NOW), "2026-10-14");
  assert.equal(validateRenewExpiry("2026-10-14", expired, NOW), null);
  // 原到期时刻不在本地 0 点（别的时区提交的，或被收敛到上限前一分钟）：当天一样不行，从后一天起
  assert.equal(renewMinDay(new Date(2026, 11, 1, 15, 30).toISOString(), NOW), "2026-12-02");
  // 原到期日解析不了：退回明天，由服务端兜底
  assert.equal(renewMinDay("", NOW), "2026-10-14");
  assert.equal(renewMinDay("not-a-date", NOW), "2026-10-14");

  // 原到期日已经顶到上限：没有可选日期
  const atCap = localMidnight(2027, 10, 13);
  assert.equal(isRenewAtMax(atCap, NOW), true);
  assert.equal(validateRenewExpiry("2027-10-13", atCap, NOW)?.key, "validation.renewNotLater");
  assert.equal(isRenewAtMax(localMidnight(2027, 10, 12), NOW), false, "差一天还能延到上限当天");
}

// ───────── 照片 1–5 张、每张 ≤5MB ─────────
assert.equal(validatePhotoSet([])?.key, "validation.photoCountRange");
assert.deepEqual(validatePhotoSet([])?.params, { min: 1, max: 5 });
assert.equal(validatePhotoSet([photo()]), null);
assert.equal(validatePhotoSet(Array.from({ length: 5 }, () => photo())), null);
assert.equal(validatePhotoSet(Array.from({ length: 6 }, () => photo()))?.key, "validation.photoCountRange");
assert.equal(validatePhotoSet([photo({ byteSize: 5 * 1024 * 1024 })]), null, "恰好 5MB 通过");
assert.equal(validatePhotoSet([photo({ byteSize: 5 * 1024 * 1024 + 1 })])?.key, "validation.photoTooLarge");
assert.equal(validatePhotoSet([photo({ byteSize: 0 })])?.key, "validation.photoEmpty");
assert.equal(validateEntryForm(valid(), [], NOW).photos?.key, "validation.photoCountRange");

// ───────── 空表单一次报全 ─────────
{
  const errors = validateEntryForm(createEmptyEntryForm(), [], NOW);
  assert.deepEqual(Object.keys(errors).sort(), ["evidenceRef", "expiresOn", "incidentCategory", "photos", "storeScope"]);
  assert.equal(hasEntryFormErrors(errors), true);
  assert.equal(hasEntryFormErrors({}), false);
}

// ───────── 脏表单判断 ─────────
assert.equal(isEntryFormDirty(createEmptyEntryForm(), 0), false);
assert.equal(isEntryFormDirty(createEmptyEntryForm(), 1), true, "只选了照片也算有未提交内容");
assert.equal(isEntryFormDirty({ ...createEmptyEntryForm(), evidenceRef: " " }, 0), false, "纯空白不算");
assert.equal(isEntryFormDirty({ ...createEmptyEntryForm(), storeScope: ["1008"] }, 0), true);

// ───────── 提交内容构造 ─────────
{
  const input = buildCreateEntryInput(valid({ incidentCategory: 1, categoryNote: "遗留的说明", evidenceRef: "  INC-1  ", storeScope: ["1009", "1008", "1009", " "] }), [photo()], NOW);
  assert.equal(input.categoryNote, null, "只有 Other 才提交说明，其余类别残留的说明不提交");
  assert.equal(input.evidenceRef, "INC-1");
  assert.deepEqual(input.storeScope, ["1008", "1009"], "去重并排序");
  assert.equal(input.expiresAtUtc, new Date(2026, 11, 31, 0, 0, 0, 0).toISOString());
  const other = buildCreateEntryInput(valid({ incidentCategory: 3, categoryNote: "  情形说明  " }), [photo()], NOW);
  assert.equal(other.categoryNote, "情形说明");
  assert.equal(other.incidentCategory, 3);
}

// ───────── 撤回原因 / 申诉备注 ─────────
assert.equal(validateWithdrawReason("")?.key, "validation.textRequired");
assert.equal(validateWithdrawReason("  ")?.key, "validation.textRequired");
assert.equal(validateWithdrawReason("录入有误"), null);
assert.deepEqual(validateWithdrawReason("x".repeat(201)), { key: "validation.textTooLong", params: { max: 200 } });
assert.equal(validateWithdrawReason("x".repeat(200)), null);
assert.equal(validateDisputeNote(""), null, "申诉备注可清空");
assert.equal(validateDisputeNote("x".repeat(500)), null);
assert.deepEqual(validateDisputeNote("x".repeat(501)), { key: "validation.textTooLong", params: { max: 500 } });
assert.equal(normalizeText("  a "), "a");
assert.equal(normalizeText("   "), null);

// 由抓拍提交：服务端的那张占一个名额，自己可以 0 张，最多再加 4 张
{
  const photo = { byteSize: 10 };
  assert.equal(validatePhotoSet([], 1), null);
  assert.equal(validatePhotoSet([photo, photo, photo, photo], 1), null);
  assert.equal(validatePhotoSet([photo, photo, photo, photo, photo], 1)?.key, "validation.photoCountRange");
  assert.equal(validatePhotoSet([])?.key, "validation.photoCountRange");
  assert.deepEqual(parseCaptureSource({ captureId: "c1", imageId: "i1", storeCode: " 1013 " }), { captureId: "c1", imageId: "i1", storeCode: "1013" });
  assert.equal(parseCaptureSource({ captureId: "c1" }), null);
  assert.equal(parseCaptureSource({ captureId: "c1", imageId: "../x" }), null);
  assert.equal(parseCaptureSource({ captureId: ["c1"], imageId: "i1" }), null);
}

// 校验失败时滚到页面上最靠上的出错字段（提交按钮在长分店列表下面，上方的红字看不见）
{
  assert.equal(firstEntryFormErrorField({}), null);
  // 截图里的情形：只有照片没传 → 照片区（就在按钮上方）
  assert.equal(firstEntryFormErrorField(validateEntryForm(valid(), [], NOW)), "photos");
  // 类别、证据编号、分店都没填，照片也没传 → 先滚到最上面的类别
  const allMissing = validateEntryForm(valid({ incidentCategory: null, evidenceRef: "", storeScope: [] }), [], NOW);
  assert.equal(firstEntryFormErrorField(allMissing), "incidentCategory");
  // 只有分店和照片出错 → 分店在照片上面
  assert.equal(firstEntryFormErrorField(validateEntryForm(valid({ storeScope: [] }), [], NOW)), "storeScope");
  // 顺序覆盖全部可校验字段
  assert.deepEqual([...ENTRY_FORM_FIELD_ORDER].sort(), ["categoryNote", "evidenceRef", "expiresOn", "incidentCategory", "photos", "storeScope"]);
}

console.log("entry-form.test.ts: ok");
