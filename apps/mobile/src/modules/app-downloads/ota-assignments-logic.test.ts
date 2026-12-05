import assert from "node:assert/strict";
import {
  assignmentFormFrom,
  buildCreateAssignmentRequest,
  buildToggleEnabledRequest,
  buildUpdateAssignmentRequest,
  classifyAssignmentError,
  describeAssignmentTarget,
  filterAssignableReleases,
  formatLocalDateTimeInput,
  formatPosOtaReleaseLabel,
  mergeDevicePages,
  parseLocalDateTimeInput,
  parseUtcTimestamp,
  resolvePosOtaPlatformError,
  resolvePosOtaUpdateId,
  shiftExpiryTime,
  shouldCloseSheetAfterAssignmentError,
  shouldReloadAfterAssignmentError,
  sortAssignments,
  splitExpiryInput,
  validateAssignmentForm,
  withExpiryDate,
} from "./ota-assignments-logic";
import type {
  IpadOtaAssignment,
  IpadOtaAssignmentForm,
  IpadOtaRelease,
  IpadOtaTargetDevice,
} from "./types";

const release = (overrides: Partial<IpadOtaRelease> = {}): IpadOtaRelease => ({
  id: "r1",
  environment: "production",
  platform: "ios",
  updateGroupId: "group",
  iosUpdateId: "0f4c1a2b-ios",
  androidUpdateId: null,
  channel: "production",
  runtimeVersion: "1.0.15",
  dashboardUrl: null,
  publishedAtUtc: "2026-12-01T00:00:00Z",
  isRollback: false,
  ...overrides,
});
const assignment = (
  overrides: Partial<IpadOtaAssignment> = {},
): IpadOtaAssignment => ({
  id: "a1",
  platform: "ios",
  targetType: "store",
  storeGuid: "s1",
  storeCode: "1042",
  storeName: "Glendale",
  deviceRegistrationId: null,
  deviceNumber: null,
  deviceRemarks: null,
  deviceAppVersion: null,
  enabled: true,
  expiresAtUtc: null,
  isExpired: false,
  policyVersion: 4,
  releaseId: "r1",
  release: release(),
  forceUpdate: true,
  releaseMessage: "说明",
  note: "试点",
  updatedAt: null,
  updatedBy: null,
  ...overrides,
});
const form = (
  overrides: Partial<IpadOtaAssignmentForm> = {},
): IpadOtaAssignmentForm => ({ ...assignmentFormFrom(null), ...overrides });

// ---- 平台对应的 Update ID ----
assert.equal(resolvePosOtaUpdateId(release()), "0f4c1a2b-ios");
assert.equal(
  resolvePosOtaUpdateId(release({ platform: "android", iosUpdateId: null, androidUpdateId: "9d8e7c6b-android" })),
  "9d8e7c6b-android",
);
assert.equal(formatPosOtaReleaseLabel(release()), "production · 1.0.15 · 0f4c1a2b");
assert.equal(
  formatPosOtaReleaseLabel(release({ platform: "android", iosUpdateId: "ios-only" })),
  "production · 1.0.15 · —",
  "安卓发布不拿 iOS 的 Update ID 充数",
);

// ---- 时间：后端 UTC 可能不带 Z；输入框是本地时区 ----
assert.equal(parseUtcTimestamp("2026-12-01 08:00:00")?.toISOString(), "2026-12-01T08:00:00.000Z");
assert.equal(parseUtcTimestamp("2026-12-01T08:00:00+10:00")?.toISOString(), "2026-11-30T22:00:00.000Z");
assert.equal(parseUtcTimestamp(" "), null);
assert.equal(parseUtcTimestamp("garbage"), null);
assert.equal(formatLocalDateTimeInput(new Date(2026, 11, 5, 9, 3)), "2026-12-05 09:03");
assert.equal(parseLocalDateTimeInput("  "), null, "留空 = 长期有效");
{
  const parsed = parseLocalDateTimeInput("2026-12-31 18:05");
  assert.ok(parsed instanceof Date);
  assert.equal(formatLocalDateTimeInput(parsed), "2026-12-31 18:05");
  const dateOnly = parseLocalDateTimeInput("2026-12-31");
  assert.ok(dateOnly instanceof Date);
  assert.equal(formatLocalDateTimeInput(dateOnly), "2026-12-31 23:59", "只写日期按当天最后一分钟");
}
for (const bad of ["2026-02-30 10:00", "2026-13-01", "2026-12-01 25:00", "12/31/2026", "tomorrow"])
  assert.equal(parseLocalDateTimeInput(bad), "invalid", bad);

// ---- 到期时间选择器：日历定日期，步进定时分 ----
assert.deepEqual(splitExpiryInput("2026-12-31 18:05"), { date: "2026-12-31", time: "18:05" });
assert.equal(splitExpiryInput(""), null, "留空没有可拆的日期");
assert.equal(splitExpiryInput("2026-02-30 10:00"), null, "不存在的日期不拆");
assert.equal(withExpiryDate("", "2026-12-31"), "2026-12-31 23:59", "首次选日期默认当天最后一分钟");
assert.equal(withExpiryDate("2026-12-31 18:05", "2027-01-02"), "2027-01-02 18:05", "换日期保留时分");
assert.equal(withExpiryDate("乱写", "2026-12-31"), "2026-12-31 23:59", "原文本无效时按首次选择处理");
assert.equal(shiftExpiryTime("2026-12-31 18:05", 60), "2026-12-31 19:05");
assert.equal(shiftExpiryTime("2026-12-31 00:30", -60), "2026-12-31 23:30", "小时在当天内循环，不改日期");
assert.equal(shiftExpiryTime("2026-12-31 18:05", 5), "2026-12-31 18:10");
assert.equal(shiftExpiryTime("2026-12-31 23:59", 5), "2026-12-31 00:00", "先对齐到 5 分钟整数倍，再在当天内循环");
assert.equal(shiftExpiryTime("2026-12-31 23:59", -5), "2026-12-31 23:55");
assert.equal(shiftExpiryTime("2026-12-31 00:00", -5), "2026-12-31 23:55");
assert.equal(shiftExpiryTime("", 60), "", "没有到期时间时步进不生效");

// ---- 表单初值 ----
assert.deepEqual(form(), {
  targetType: "store",
  storeGuid: "",
  deviceRegistrationId: null,
  releaseId: "",
  forceUpdate: false,
  releaseMessage: "",
  note: "",
  expiresAt: "",
  enabled: true,
});
{
  const expires = new Date(2026, 11, 31, 18, 0);
  const edit = assignmentFormFrom(
    assignment({ expiresAtUtc: expires.toISOString() }),
    [release()],
  );
  assert.equal(edit.releaseId, "r1");
  assert.equal(edit.expiresAt, "2026-12-31 18:00");
  assert.equal(edit.forceUpdate, true);
  assert.equal(
    assignmentFormFrom(assignment({ releaseId: "gone" }), [release()]).releaseId,
    "",
    "原发布已不在列表：留空让管理员重选，不回显裸 ID",
  );
}

// ---- 请求体 ----
assert.deepEqual(
  buildCreateAssignmentRequest(
    form({ targetType: "device", storeGuid: "filter-store", deviceRegistrationId: 9, releaseId: "r1", note: " 验证 " }),
  ),
  {
    targetType: "device",
    storeGuid: null,
    deviceRegistrationId: 9,
    releaseId: "r1",
    forceUpdate: false,
    releaseMessage: null,
    note: "验证",
    expiresAtUtc: null,
    enabled: true,
  },
  "设备覆盖不把筛选用的分店当目标提交",
);
assert.deepEqual(
  buildCreateAssignmentRequest(form({ storeGuid: " s1 ", deviceRegistrationId: 9, releaseId: "r1" })),
  {
    targetType: "store",
    storeGuid: "s1",
    deviceRegistrationId: null,
    releaseId: "r1",
    forceUpdate: false,
    releaseMessage: null,
    note: null,
    expiresAtUtc: null,
    enabled: true,
  },
);
{
  const local = new Date(2026, 11, 31, 18, 0);
  const update = buildUpdateAssignmentRequest(
    form({ releaseId: "r2", expiresAt: "2026-12-31 18:00", enabled: false, releaseMessage: " m " }),
    4,
  );
  assert.deepEqual(update, {
    expectedPolicyVersion: 4,
    releaseId: "r2",
    forceUpdate: false,
    releaseMessage: "m",
    note: null,
    expiresAtUtc: local.toISOString(),
    enabled: false,
  });
  assert.ok(!("targetType" in update) && !("storeGuid" in update), "目标不可变，修改请求不带目标");
}
assert.deepEqual(buildToggleEnabledRequest(assignment({ expiresAtUtc: "2026-12-31 08:00:00" }), false), {
  expectedPolicyVersion: 4,
  releaseId: "r1",
  forceUpdate: true,
  releaseMessage: "说明",
  note: "试点",
  expiresAtUtc: "2026-12-31T08:00:00.000Z",
  enabled: false,
});

// ---- 表单校验 ----
const now = new Date(2026, 11, 5, 12, 0).getTime();
assert.equal(validateAssignmentForm(form({ releaseId: "r1" }), "create", now), "storeRequired");
assert.equal(
  validateAssignmentForm(form({ targetType: "device", storeGuid: "s1", releaseId: "r1" }), "create", now),
  "deviceRequired",
);
assert.equal(validateAssignmentForm(form({ storeGuid: "s1" }), "create", now), "releaseRequired");
assert.equal(validateAssignmentForm(form({ releaseId: "r1" }), "edit", now), null, "编辑时目标不可变，不校验目标");
assert.equal(
  validateAssignmentForm(form({ storeGuid: "s1", releaseId: "r1", releaseMessage: "x".repeat(1001) }), "create", now),
  "messageTooLong",
);
assert.equal(
  validateAssignmentForm(form({ storeGuid: "s1", releaseId: "r1", note: "x".repeat(201) }), "create", now),
  "noteTooLong",
);
assert.equal(
  validateAssignmentForm(form({ storeGuid: "s1", releaseId: "r1", expiresAt: "明天" }), "create", now),
  "expiresAtFormat",
);
assert.equal(
  validateAssignmentForm(form({ storeGuid: "s1", releaseId: "r1", expiresAt: "2026-12-05 11:59" }), "create", now),
  "expiresAtInvalid",
  "启用的覆盖到期时间必须晚于当前",
);
assert.equal(
  validateAssignmentForm(
    form({ storeGuid: "s1", releaseId: "r1", expiresAt: "2026-12-05 11:59", enabled: false }),
    "create",
    now,
  ),
  null,
  "停用的覆盖允许保留已过去的到期时间",
);
assert.equal(
  validateAssignmentForm(form({ storeGuid: "s1", releaseId: "r1", expiresAt: "2026-12-05" }), "create", now),
  null,
  "只写今天的日期 = 今天 23:59，仍在未来",
);

// ---- 可选发布：runtime 与全局基线一致，已选中的始终保留，按发布时间倒序 ----
{
  const rows = [
    release({ id: "old", runtimeVersion: "1.0.14", publishedAtUtc: "2026-11-01T00:00:00Z" }),
    release({ id: "a", publishedAtUtc: "2026-12-01 00:00:00" }),
    release({ id: "b", publishedAtUtc: "2026-12-03T00:00:00Z" }),
  ];
  assert.deepEqual(filterAssignableReleases(rows, "1.0.15").map((item) => item.id), ["b", "a"]);
  assert.deepEqual(filterAssignableReleases(rows, "1.0.15", "old").map((item) => item.id), ["b", "a", "old"]);
  assert.deepEqual(
    filterAssignableReleases(rows, null).map((item) => item.id),
    ["b", "a", "old"],
    "基线没有指定发布时无从过滤，列出全部",
  );
}

// ---- 列表与目标描述 ----
{
  const sorted = sortAssignments([
    assignment({ id: "store-b", storeCode: "1042" }),
    assignment({ id: "store-a", storeCode: "1012" }),
    assignment({ id: "device", targetType: "device", storeCode: "1042", deviceNumber: "POS_1042_0047" }),
  ]);
  assert.deepEqual(sorted.map((item) => item.id), ["device", "store-a", "store-b"], "设备覆盖优先级最高排最前");
}
assert.equal(describeAssignmentTarget(assignment(), "未知分店"), "Glendale (1042)");
assert.equal(describeAssignmentTarget(assignment({ storeName: null }), "未知分店"), "1042");
assert.equal(describeAssignmentTarget(assignment({ storeName: null, storeCode: null }), "未知分店"), "未知分店");
assert.equal(
  describeAssignmentTarget(
    assignment({ targetType: "device", deviceNumber: "POS_1042_0047", deviceRegistrationId: 9 }),
    "未知分店",
  ),
  "POS_1042_0047 · Glendale",
);
assert.equal(
  describeAssignmentTarget(assignment({ targetType: "device", deviceRegistrationId: 9 }), "未知分店"),
  "#9 · Glendale",
);

// ---- 设备候选翻页去重 ----
{
  const device = (id: number): IpadOtaTargetDevice => ({
    deviceRegistrationId: id,
    systemDeviceNumber: `POS_${id}`,
    storeCode: null,
    storeName: null,
    remarks: null,
    appVersion: null,
    isOnline: false,
    lastHeartbeatAt: null,
  });
  assert.deepEqual(
    mergeDevicePages([device(1), device(2)], [device(2), device(3)]).map((item) => item.deviceRegistrationId),
    [1, 2, 3],
  );
}

// ---- 错误分类 ----
const http = (status: number, errorCode?: string) => ({ response: { status, data: { errorCode } } });
assert.equal(classifyAssignmentError(http(409, "APP_UPDATE_POLICY_VERSION_CONFLICT")), "versionConflict");
assert.equal(
  classifyAssignmentError(http(409, "OTA_ASSIGNMENT_TARGET_EXISTS")),
  "targetExists",
  "目标重复也是 409，不能当成版本冲突",
);
assert.equal(classifyAssignmentError(http(409)), "versionConflict", "没有错误码的 409 按版本冲突");
assert.equal(classifyAssignmentError(http(404, "OTA_ASSIGNMENT_NOT_FOUND")), "notFound");
assert.equal(classifyAssignmentError(http(400, "OTA_ASSIGNMENT_EXPIRES_INVALID")), "expiresInvalid");
assert.equal(classifyAssignmentError(http(400, "OTA_RELEASE_PLATFORM_MISMATCH")), "platformMismatch");
assert.equal(classifyAssignmentError(http(400, "TARGET_DEVICES_INVALID")), "targetInvalid");
assert.equal(
  classifyAssignmentError(Object.assign(new Error("x"), { code: "OTA_RELEASE_INVALID" })),
  "releaseInvalid",
  "HTTP 200 的业务失败同样识别",
);
assert.equal(classifyAssignmentError(new Error("network")), "unknown");

assert.deepEqual(
  (["versionConflict", "notFound", "targetExists", "releaseInvalid", "unknown"] as const).map(
    shouldReloadAfterAssignmentError,
  ),
  [true, true, true, false, false],
);
assert.deepEqual(
  (["versionConflict", "notFound", "targetExists", "expiresInvalid"] as const).map(
    shouldCloseSheetAfterAssignmentError,
  ),
  [true, true, false, false],
  "目标重复时保留表单，让管理员换目标或去改原覆盖",
);

assert.equal(resolvePosOtaPlatformError(http(400, "OTA_RELEASE_PLATFORM_MISMATCH")), "platformMismatch");
assert.equal(resolvePosOtaPlatformError(http(400, "OTA_PLATFORM_INVALID")), "platformInvalid");
assert.equal(resolvePosOtaPlatformError(http(409, "APP_UPDATE_POLICY_VERSION_CONFLICT")), null);

console.log("pos ota assignments logic tests: ok");
