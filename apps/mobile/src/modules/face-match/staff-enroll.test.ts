import assert from "node:assert/strict";
import {
  EMPTY_CONSENT_FORM,
  isNswNoticeSufficient,
  pickReusableConsent,
  resolveStaffEnrollPlan,
  submitStaffEnrollment,
  validateConsentForm,
  type StaffEnrollApi,
  type StaffEnrollSubmission,
} from "./staff-enroll";
import type { FaceCaptureEnrollmentInput, FaceConsent, FaceElectronicConsentInput, FaceStaffCandidate } from "./types";

// 本地时区的 2026-12-03 中午：自然日计算不受运行机器时区影响。
const NOW = new Date(2026, 11, 3, 12, 0, 0);

const staff = (patch: Partial<FaceStaffCandidate> = {}): FaceStaffCandidate => ({
  userGuid: "U-1",
  displayName: "Alex",
  email: null,
  enrollmentState: "none",
  requiresNswNotice: false,
  ...patch,
});

const consent = (patch: Partial<FaceConsent> = {}): FaceConsent => ({
  consentId: "c1",
  userGuid: "u-1",
  consentVersion: "v1",
  signedAtUtc: "2026-11-01T00:00:00Z",
  method: "electronic",
  nswNoticeDate: null,
  active: true,
  ...patch,
});

// ───────── NSW 通知满 14 天 ─────────
assert.equal(isNswNoticeSufficient("2026-11-19", NOW), true, "正好 14 天");
assert.equal(isNswNoticeSufficient("2026-11-20", NOW), false, "13 天");
assert.equal(isNswNoticeSufficient("2026-11-19T00:00:00", NOW), true);
assert.equal(isNswNoticeSufficient(null, NOW), false);
assert.equal(isNswNoticeSufficient("2026-02-30", NOW), false);

// ───────── 可复用的同意记录与路径 ─────────
{
  const older = consent({ consentId: "old", signedAtUtc: "2026-10-01T00:00:00Z" });
  const newer = consent({ consentId: "new", signedAtUtc: "2026-11-02T00:00:00Z" });
  assert.equal(pickReusableConsent([older, newer], staff(), NOW)?.consentId, "new", "取最新签署的");
  assert.equal(pickReusableConsent([consent({ active: false })], staff(), NOW), null, "已撤回的不能用");
  assert.equal(pickReusableConsent([consent({ userGuid: "u-2" })], staff(), NOW), null, "别人的不能用");
  assert.equal(pickReusableConsent([consent()], staff({ requiresNswNotice: true }), NOW), null, "NSW 缺通知日期的记录要重新记");
  assert.notEqual(pickReusableConsent([consent({ nswNoticeDate: "2026-11-01" })], staff({ requiresNswNotice: true }), NOW), null);

  assert.deepEqual(resolveStaffEnrollPlan(staff({ enrollmentState: "active" }), [], NOW), { kind: "append" });
  assert.deepEqual(resolveStaffEnrollPlan(staff(), [newer], NOW), { kind: "reuseConsent", consent: newer });
  assert.deepEqual(resolveStaffEnrollPlan(staff(), [], NOW), { kind: "newConsent" });
}

// ───────── 电子同意表单校验 ─────────
{
  const empty = validateConsentForm(EMPTY_CONSENT_FORM, staff(), NOW);
  assert.deepEqual(Object.keys(empty).sort(), ["agreed", "consentVersion"], "非 NSW 不要求通知日期");
  const ok = { consentVersion: "v1", nswNoticeDate: "", agreed: true };
  assert.deepEqual(validateConsentForm(ok, staff(), NOW), {});
  assert.equal(validateConsentForm({ ...ok, consentVersion: "x".repeat(33) }, staff(), NOW).consentVersion?.key, "staffEnroll.validation.versionTooLong");
  const nsw = staff({ requiresNswNotice: true });
  assert.equal(validateConsentForm(ok, nsw, NOW).nswNoticeDate?.key, "staffEnroll.validation.noticeRequired");
  assert.equal(validateConsentForm({ ...ok, nswNoticeDate: "2026-11-25" }, nsw, NOW).nswNoticeDate?.key, "staffEnroll.validation.noticeTooRecent");
  assert.deepEqual(validateConsentForm({ ...ok, nswNoticeDate: "2026-11-01" }, nsw, NOW), {});
}

// ───────── 提交顺序：先记同意再登记；登记失败后重试不得再记一份 ─────────
async function run() {
  const consentCalls: FaceElectronicConsentInput[] = [];
  const enrollCalls: FaceCaptureEnrollmentInput[] = [];
  let failEnroll = true;
  const api: StaffEnrollApi = {
    createElectronicConsent: async (input) => {
      consentCalls.push(input);
      return consent({ consentId: "created", userGuid: input.userGuid, consentVersion: input.consentVersion, signedAtUtc: input.signedAtUtc });
    },
    enrollFromCapture: async (input) => {
      enrollCalls.push(input);
      if (failEnroll) throw new Error("FACE_MATCH_PHOTO_UNUSABLE");
      return { enrollmentId: "e1", userGuid: input.userGuid, photoCount: 1 };
    },
  };
  const recorded: FaceConsent[] = [];
  const base: StaffEnrollSubmission = {
    staff: staff(),
    plan: { kind: "newConsent" },
    form: { consentVersion: " v2 ", nswNoticeDate: "2026-11-01", agreed: true },
    source: { captureId: "cap1", imageId: "img1" },
    onConsentRecorded: (value) => recorded.push(value),
    now: NOW,
  };

  await assert.rejects(() => submitStaffEnrollment(api, base));
  assert.deepEqual(consentCalls, [{ userGuid: "U-1", consentVersion: "v2", signedAtUtc: NOW.toISOString(), nswNoticeDate: "" }], "非 NSW 员工不带通知日期");
  assert.equal(recorded.length, 1);

  // 记下的同意并进现有记录后，路径变成复用，重试只发登记请求。
  failEnroll = false;
  const plan = resolveStaffEnrollPlan(base.staff, recorded, NOW);
  assert.equal(plan.kind, "reuseConsent");
  await submitStaffEnrollment(api, { ...base, plan });
  assert.equal(consentCalls.length, 1);
  assert.deepEqual(enrollCalls[1], { userGuid: "U-1", consentId: "created", captureId: "cap1", imageId: "img1" });

  // 追加照片：不带同意记录编号
  await submitStaffEnrollment(api, { ...base, plan: { kind: "append" } });
  assert.equal(enrollCalls[2].consentId, null);
  assert.equal(consentCalls.length, 1);
}

run().then(
  () => console.log("staff-enroll.test.ts: ok"),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
