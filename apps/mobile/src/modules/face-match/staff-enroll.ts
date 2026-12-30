// 抓拍详情「设为员工」的纯逻辑（不依赖 React Native，可在 Node 下测试）：
// 能复用哪份同意记录、就地电子同意的校验、提交顺序（先记同意，再建登记 / 追加照片）。
import { CONSENT_VERSION_MAX_LENGTH, NSW_NOTICE_MIN_DAYS } from "./constants";
import { addDaysYmd, parseYmd, todayYmd } from "./dates";
import type { ValidationIssue } from "./entry-form";
import type { FaceCaptureEnrollmentInput, FaceConsent, FaceElectronicConsentInput, FaceEnrollment, FaceStaffCandidate } from "./types";

/** NSW 书面通知是否已满 14 天（与服务端一样按自然日比较；没填或日期不存在视为不满足）。 */
export function isNswNoticeSufficient(noticeDate: string | null | undefined, now: Date): boolean {
  const day = (noticeDate ?? "").slice(0, 10);
  return parseYmd(day) !== null && day <= addDaysYmd(todayYmd(now), -NSW_NOTICE_MIN_DAYS);
}

/**
 * 该员工现有记录里能直接用来建登记的那一份：未撤回、属于本人；NSW 员工还要求记录里的通知日期已满 14 天
 *（否则服务端会拒绝，应当重新记录同意）。多份时取签署时间最新的。
 */
export function pickReusableConsent(consents: readonly FaceConsent[], staff: FaceStaffCandidate, now: Date): FaceConsent | null {
  const usable = consents.filter(
    (consent) =>
      consent.active &&
      consent.userGuid.toLowerCase() === staff.userGuid.toLowerCase() &&
      (!staff.requiresNswNotice || isNswNoticeSufficient(consent.nswNoticeDate, now)),
  );
  return [...usable].sort((a, b) => b.signedAtUtc.localeCompare(a.signedAtUtc))[0] ?? null;
}

/**
 * 选中员工后要走的路径：
 * - append：已有有效登记，这张照片追加进去（沿用原同意记录，不用再问）；
 * - reuseConsent：没有登记但已有可用的同意记录；
 * - newConsent：需要员工本人当场同意，就地记录一份电子同意。
 */
export type StaffEnrollPlan = { kind: "append" } | { kind: "reuseConsent"; consent: FaceConsent } | { kind: "newConsent" };

export function resolveStaffEnrollPlan(staff: FaceStaffCandidate, consents: readonly FaceConsent[], now: Date): StaffEnrollPlan {
  if (staff.enrollmentState === "active") return { kind: "append" };
  const consent = pickReusableConsent(consents, staff, now);
  return consent ? { kind: "reuseConsent", consent } : { kind: "newConsent" };
}

export interface ConsentFormValues {
  consentVersion: string;
  /** yyyy-MM-dd；非 NSW 员工不用填。 */
  nswNoticeDate: string;
  /** 员工本人在场，已阅读并同意。 */
  agreed: boolean;
}

export const EMPTY_CONSENT_FORM: ConsentFormValues = { consentVersion: "", nswNoticeDate: "", agreed: false };

export type ConsentFormErrors = Partial<Record<keyof ConsentFormValues, ValidationIssue>>;

export function validateConsentForm(values: ConsentFormValues, staff: FaceStaffCandidate, now: Date): ConsentFormErrors {
  const errors: ConsentFormErrors = {};
  const version = values.consentVersion.trim();
  if (!version) errors.consentVersion = { key: "staffEnroll.validation.versionRequired" };
  else if (version.length > CONSENT_VERSION_MAX_LENGTH) {
    errors.consentVersion = { key: "staffEnroll.validation.versionTooLong", params: { max: CONSENT_VERSION_MAX_LENGTH } };
  }
  if (staff.requiresNswNotice) {
    if (!values.nswNoticeDate) errors.nswNoticeDate = { key: "staffEnroll.validation.noticeRequired" };
    else if (!isNswNoticeSufficient(values.nswNoticeDate, now)) {
      errors.nswNoticeDate = { key: "staffEnroll.validation.noticeTooRecent", params: { days: NSW_NOTICE_MIN_DAYS } };
    }
  }
  if (!values.agreed) errors.agreed = { key: "staffEnroll.validation.agreeRequired" };
  return errors;
}

export interface StaffEnrollApi {
  createElectronicConsent(input: FaceElectronicConsentInput): Promise<FaceConsent>;
  enrollFromCapture(input: FaceCaptureEnrollmentInput): Promise<FaceEnrollment>;
}

export interface StaffEnrollSubmission {
  staff: FaceStaffCandidate;
  plan: StaffEnrollPlan;
  form: ConsentFormValues;
  source: { captureId: string; imageId: string };
  /**
   * 新记的同意记录写成后立即交回调用方并进现有记录列表：随后登记失败（例如照片不合格）时，
   * 路径自动变成 reuseConsent，重试不会再记一份。
   */
  onConsentRecorded: (consent: FaceConsent) => void;
  now: Date;
}

export async function submitStaffEnrollment(api: StaffEnrollApi, input: StaffEnrollSubmission): Promise<FaceEnrollment> {
  const { staff, plan, form, source } = input;
  let consentId: string | null = null;
  if (plan.kind === "reuseConsent") consentId = plan.consent.consentId;
  else if (plan.kind === "newConsent") {
    const consent = await api.createElectronicConsent({
      userGuid: staff.userGuid,
      consentVersion: form.consentVersion.trim(),
      signedAtUtc: input.now.toISOString(),
      nswNoticeDate: staff.requiresNswNotice ? form.nswNoticeDate : "",
    });
    consentId = consent.consentId;
    input.onConsentRecorded(consent);
  }
  return api.enrollFromCapture({ userGuid: staff.userGuid, consentId, captureId: source.captureId, imageId: source.imageId });
}
