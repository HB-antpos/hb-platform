// 按服务端错误码给提示；认不出的一律当网络问题，不显示原始报错。
const KNOWN = [
  "AVATAR_NOT_OPEN",
  "AVATAR_FORBIDDEN",
  "AVATAR_NOT_FOUND",
  "AVATAR_CONFLICT",
  "AVATAR_STORAGE_FAILED",
  "AVATAR_IMAGE_INVALID",
  "AVATAR_CHECK_FAILED",
];

export function avatarErrorCode(error: unknown): string | null {
  const source = error as { code?: unknown; response?: { data?: { errorCode?: unknown; ErrorCode?: unknown } } } | null | undefined;
  const code = source?.response?.data?.errorCode ?? source?.response?.data?.ErrorCode ?? source?.code;
  return KNOWN.find((known) => known === code) ?? null;
}

/** employeeAvatar 文案里的键。 */
export const avatarErrorKey = (error: unknown) => `errors.${avatarErrorCode(error) ?? "network"}`;
