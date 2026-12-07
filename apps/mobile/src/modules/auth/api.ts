import { apiClient } from "@/shared/api/client";
import type {
  LoginRequest,
  TokenResponse,
  CurrentUser,
  UserStoreDto,
} from "@/modules/auth/types";
import { normalizeTemporaryAccessItems } from "@/modules/temporary-access/normalize";

function normalizeUserStores(payload: unknown): UserStoreDto[] {
  if (!Array.isArray(payload)) {
    return [];
  }

  return payload
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => {
      const storeCode =
        (typeof item.storeCode === "string" && item.storeCode) ||
        (typeof item.StoreCode === "string" && item.StoreCode) ||
        "";

      return {
        storeGUID:
          (typeof item.storeGUID === "string" && item.storeGUID) ||
          (typeof item.storeGuid === "string" && item.storeGuid) ||
          (typeof item.StoreGUID === "string" && item.StoreGUID) ||
          (typeof item.StoreGuid === "string" && item.StoreGuid) ||
          undefined,
        storeCode,
        isActive:
          typeof item.isActive === "boolean"
            ? item.isActive
            : typeof item.IsActive === "boolean"
              ? item.IsActive
              : undefined,
        storeName:
          (typeof item.storeName === "string" && item.storeName) ||
          (typeof item.StoreName === "string" && item.StoreName) ||
          storeCode,
        postcode:
          (typeof item.postcode === "string" && item.postcode) ||
          (typeof item.postCode === "string" && item.postCode) ||
          (typeof item.Postcode === "string" && item.Postcode) ||
          (typeof item.PostCode === "string" && item.PostCode) ||
          undefined,
        stateCode:
          (typeof item.stateCode === "string" && item.stateCode) ||
          (typeof item.StateCode === "string" && item.StateCode) ||
          (typeof item.state === "string" && item.state) ||
          (typeof item.State === "string" && item.State) ||
          undefined,
        isPrimary:
          typeof item.isPrimary === "boolean"
            ? item.isPrimary
            : typeof item.IsPrimary === "boolean"
              ? item.IsPrimary
              : undefined,
        assignedAt:
          (typeof item.assignedAt === "string" && item.assignedAt) ||
          (typeof item.AssignedAt === "string" && item.AssignedAt) ||
          undefined,
      };
    })
    .filter((item) => Boolean(item.storeCode));
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function normalizeCurrentUser(payload: unknown): CurrentUser {
  const data = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const userGuid =
    (typeof data.userGuid === "string" && data.userGuid) ||
    (typeof data.userGUID === "string" && data.userGUID) ||
    (typeof data.UserGuid === "string" && data.UserGuid) ||
    (typeof data.UserGUID === "string" && data.UserGUID) ||
    "";

  return {
    userGuid,
    userGUID: userGuid,
    username:
      (typeof data.username === "string" && data.username) ||
      (typeof data.userName === "string" && data.userName) ||
      (typeof data.UserName === "string" && data.UserName) ||
      "",
    email:
      (typeof data.email === "string" && data.email) ||
      (typeof data.Email === "string" && data.Email) ||
      "",
    fullName:
      (typeof data.fullName === "string" && data.fullName) ||
      (typeof data.FullName === "string" && data.FullName) ||
      undefined,
    // 个人码标签按「昵称 + 姓 / 名 + 姓首字母」打印，需要拆分字段；缺省保持 undefined。
    givenName: optionalText(data.givenName ?? data.GivenName),
    middleName: optionalText(data.middleName ?? data.MiddleName),
    familyName: optionalText(data.familyName ?? data.FamilyName),
    nickname: optionalText(data.nickname ?? data.Nickname),
    phone:
      (typeof data.phone === "string" && data.phone) ||
      (typeof data.Phone === "string" && data.Phone) ||
      undefined,
    permissions: Array.isArray(data.permissions)
      ? (data.permissions as string[])
      : Array.isArray(data.Permissions)
        ? (data.Permissions as string[])
        : [],
    roleNames: Array.isArray(data.roleNames)
      ? (data.roleNames as string[])
      : Array.isArray(data.RoleNames)
        ? (data.RoleNames as string[])
        : [],
    storeNames: Array.isArray(data.storeNames)
      ? (data.storeNames as string[])
      : Array.isArray(data.StoreNames)
        ? (data.StoreNames as string[])
        : [],
    stores: normalizeUserStores(data.stores ?? data.Stores),
    mustChangePassword: data.mustChangePassword === true || data.MustChangePassword === true,
    hasAllStoreScope: optionalBoolean(data.hasAllStoreScope ?? data.HasAllStoreScope),
    hasWarehouseWideScope: optionalBoolean(data.hasWarehouseWideScope ?? data.HasWarehouseWideScope),
    temporaryAccess: normalizeTemporaryAccessItems(data.temporaryAccess ?? data.TemporaryAccess),
  };
}

/** 只认真正的布尔值；旧后端没有这个字段（undefined / null）时保持缺省，由 access 按角色回退。 */
function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export async function loginApi(payload: LoginRequest): Promise<TokenResponse> {
  const res = await apiClient.post("/auth/login", payload);
  return res.data as TokenResponse;
}

export async function refreshTokenApi(
  refreshToken: string
): Promise<TokenResponse> {
  const res = await apiClient.post("/auth/refresh", { refreshToken });
  return res.data as TokenResponse;
}

export async function getCurrentUserApi(): Promise<CurrentUser> {
  const res = await apiClient.get("/auth/current");
  return normalizeCurrentUser(res.data);
}

export async function getUserStoresApi(userGuid: string): Promise<UserStoreDto[]> {
  const res = await apiClient.get(`/Users/guid/${encodeURIComponent(userGuid)}/stores`);
  return normalizeUserStores(res.data);
}

/** 改密成功后后端清除须改密标记，并吊销本账号其他会话，当前会话保留。 */
export async function changePasswordApi(payload: {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<void> {
  await apiClient.post("/auth/change-password", payload);
}

/** 登录页「设置 / 忘记密码」第一步：后端对未注册邮箱返回同一结果，不透露账号是否存在。 */
export async function requestPasswordResetCodeApi(email: string): Promise<string> {
  const res = await apiClient.post("/auth/password-reset/request", { email });
  return typeof res.data === "string" ? res.data : "";
}

/** 第二步：邮箱 + 验证码 + 新密码；成功后该账号所有已登录设备都会退出。回传登录名（老账号的登录名不是邮箱）。 */
export async function confirmPasswordResetApi(payload: {
  email: string;
  code: string;
  newPassword: string;
  confirmPassword: string;
}): Promise<{ loginName: string }> {
  const res = await apiClient.post("/auth/password-reset/confirm", payload);
  return { loginName: readStringField(res.data, "loginName") };
}

/** 绑定 / 更换邮箱第一步：给新邮箱发验证码，返回打码后的邮箱。验证通过前当前邮箱不变。 */
export async function requestEmailChangeCodeApi(newEmail: string): Promise<{ maskedEmail: string }> {
  const res = await apiClient.post("/auth/email-change/request", { newEmail });
  return { maskedEmail: readStringField(res.data, "maskedEmail") };
}

/** 第二步：新邮箱 + 验证码，通过后替换账号邮箱。 */
export async function confirmEmailChangeApi(payload: { newEmail: string; code: string }): Promise<{ email: string }> {
  const res = await apiClient.post("/auth/email-change/confirm", payload);
  return { email: readStringField(res.data, "email") || payload.newEmail.trim().toLowerCase() };
}

/** 兼容驼峰与帕斯卡命名的字符串字段读取；缺失时返回空串。 */
function readStringField(data: unknown, camelName: string) {
  if (!data || typeof data !== "object") return "";
  const record = data as Record<string, unknown>;
  const value = record[camelName] ?? record[camelName.charAt(0).toUpperCase() + camelName.slice(1)];
  return typeof value === "string" ? value : "";
}

export async function logoutApi(refreshToken: string): Promise<void> {
  await apiClient.post("/auth/logout", { refreshToken });
}
