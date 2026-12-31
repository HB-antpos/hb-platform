import type { EmployeeProfile } from "./types";
import { normalizeBirthday } from "./birthday";

// 资料完整度只看已确认的正式资料：待审申请未批准前不算已填写，避免员工误以为资料已生效。
export const PROFILE_COMPLETENESS_ITEMS = [
  "phone",
  "email",
  "gender",
  "address",
  "birthday",
  "banking",
  "superannuation",
  "identity",
  "identityPhoto",
] as const;

export type ProfileCompletenessItem = (typeof PROFILE_COMPLETENESS_ITEMS)[number] | "avatar";

/** 每一项对应的 employeeProfile 命名空间文案键，复用字段/分组标题。 */
export const PROFILE_COMPLETENESS_LABEL_KEYS: Record<ProfileCompletenessItem, string> = {
  avatar: "fields.avatarUrl",
  phone: "fields.phone",
  email: "fields.email",
  gender: "fields.gender",
  address: "fields.address",
  birthday: "fields.birthday",
  banking: "sections.banking",
  superannuation: "sections.superannuation",
  identity: "fields.identityId",
  identityPhoto: "fields.identityPhotoUrl",
};

type CompletenessSource = Pick<
  EmployeeProfile,
  | "phone"
  | "email"
  | "gender"
  | "address"
  | "birthday"
  | "bankBsb"
  | "bankAccountNumber"
  | "superannuationCompanyName"
  | "superannuationAccountNumber"
  | "identityId"
  | "identityPhotoUrl"
>;

function hasValue(value: string | null | undefined) {
  return Boolean(value?.trim());
}

/** hasAvatar：有没有审核通过的头像；没对这个人开放头像功能时不传，也就不算这一项。 */
export function getProfileCompleteness(profile: Partial<CompletenessSource> | null | undefined, hasAvatar?: boolean) {
  const checks: Record<ProfileCompletenessItem, boolean> = {
    avatar: hasAvatar === true,
    phone: hasValue(profile?.phone),
    email: hasValue(profile?.email),
    gender: hasValue(profile?.gender),
    address: hasValue(profile?.address),
    birthday: Boolean(normalizeBirthday(profile?.birthday)),
    // 银行和养老金都要「机构 + 账号」齐全才算完成，只填一半发不了工资。
    banking: hasValue(profile?.bankBsb) && hasValue(profile?.bankAccountNumber),
    superannuation: hasValue(profile?.superannuationCompanyName) && hasValue(profile?.superannuationAccountNumber),
    identity: hasValue(profile?.identityId),
    identityPhoto: hasValue(profile?.identityPhotoUrl),
  };
  const items: readonly ProfileCompletenessItem[] =
    hasAvatar === undefined ? PROFILE_COMPLETENESS_ITEMS : ["avatar", ...PROFILE_COMPLETENESS_ITEMS];
  const missing = items.filter((item) => !checks[item]);
  const total = items.length;
  const filled = total - missing.length;
  return {
    filled,
    total,
    missing,
    percent: Math.round((filled / total) * 100),
    isComplete: missing.length === 0,
  };
}
