// 员工真实头像的接口。HTTP 客户端由外部注入：生产用 apiClient，测试用假客户端。
// 照片直接作为请求正文（image/jpeg）发出，不经过存储桶直传：检查没过的照片服务端不保存。
import type { AxiosRequestConfig } from "axios";
import { unwrapApiEnvelope } from "@/shared/api/api-envelope";
import {
  AVATAR_ISSUES,
  AVATAR_REJECT_REASONS,
  AVATAR_STATUSES,
  type AvatarCheck,
  type AvatarMissingPerson,
  type AvatarPerson,
  type AvatarRejectReason,
  type AvatarReviewItem,
  type AvatarReviewSummary,
  type AvatarThumbnails,
  type MyAvatar,
} from "./types";

export interface AvatarHttp {
  get(url: string, config?: AxiosRequestConfig): Promise<{ data: unknown }>;
  post(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<{ data: unknown }>;
  delete(url: string, config?: AxiosRequestConfig): Promise<{ data: unknown }>;
}

const BASE = "/employee-avatars";
/** 门店网络慢，几百 KB 的照片要给足时间。 */
const UPLOAD_CONFIG: AxiosRequestConfig = {
  headers: { "Content-Type": "image/jpeg" },
  timeout: 60_000,
  // 字节原样发出，不让 axios 再转换。
  transformRequest: [(data: unknown) => data],
};

type Raw = Record<string, unknown>;

const asRaw = (value: unknown): Raw => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Raw) : {});
const open = (response: { data: unknown }): unknown => unwrapApiEnvelope(response.data);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const texts = (value: unknown): string[] => list(value).flatMap((item) => text(item) ?? []);
/** 只认识得的代码：后端以后新增的原因，旧 App 不会显示成一串英文。 */
const known = <T extends string>(all: readonly T[], value: unknown): T | null => all.find((item) => item === value) ?? null;
/** 服务端的 UTC 时间不带时区标记，直接解析会差 10 个小时。 */
const utc = (value: unknown): string | null => {
  const raw = text(value);
  return raw ? (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw}Z`) : null;
};

function toMine(value: unknown): MyAvatar {
  const raw = asRaw(value);
  return {
    enabled: raw.enabled === true,
    status: known(AVATAR_STATUSES, raw.status) ?? "None",
    dueAt: utc(raw.dueAtUtc),
    hasCurrent: raw.hasCurrent === true,
    currentThumbUrl: text(raw.currentThumbUrl),
    currentPhotoUrl: text(raw.currentPhotoUrl),
    pendingPhotoUrl: text(raw.pendingPhotoUrl),
    submittedAt: utc(raw.submittedAtUtc),
    decidedAt: utc(raw.decidedAtUtc),
    decidedByName: text(raw.decidedByName),
    rejectReason: known(AVATAR_REJECT_REASONS, raw.rejectReason),
    rejectNote: text(raw.rejectNote),
  };
}

function toPerson(raw: Raw): AvatarPerson {
  return {
    userGuid: text(raw.userGuid) ?? "",
    name: text(raw.fullName) ?? text(raw.displayName) ?? text(raw.username) ?? "?",
    storeNames: texts(raw.storeNames),
  };
}

const toIssues = (value: unknown) => AVATAR_ISSUES.filter((issue) => list(value).includes(issue));

function toReviewItem(value: unknown): AvatarReviewItem {
  const raw = asRaw(value);
  return {
    ...toPerson(raw),
    id: text(raw.id) ?? "",
    status: text(raw.status) ?? "",
    submittedAt: utc(raw.submittedAtUtc),
    autoChecked: raw.autoChecked === true,
    checkIssues: toIssues(raw.checkIssues),
    thumbUrl: text(raw.thumbUrl),
    photoUrl: text(raw.photoUrl),
    currentPhotoUrl: text(raw.currentPhotoUrl),
  };
}

export function createEmployeeAvatarApi(http: AvatarHttp) {
  const reviewPath = (id: string) => `${BASE}/reviews/${encodeURIComponent(id)}`;
  return {
    getMine: async (): Promise<MyAvatar> => toMine(open(await http.get(`${BASE}/me`))),

    check: async (photo: ArrayBuffer): Promise<AvatarCheck> => {
      const raw = asRaw(open(await http.post(`${BASE}/me/check`, photo, UPLOAD_CONFIG)));
      const thumb = text(raw.thumbBase64);
      return {
        passed: raw.passed === true,
        autoChecked: raw.autoChecked === true,
        issues: toIssues(raw.issues),
        thumbUri: thumb ? `data:image/jpeg;base64,${thumb}` : null,
      };
    },

    /** forceReview：自动检查连续没过，本人仍要交给店长看。 */
    submit: async (photo: ArrayBuffer, forceReview: boolean): Promise<MyAvatar> =>
      toMine(open(await http.post(`${BASE}/me/submissions?forceReview=${forceReview}`, photo, UPLOAD_CONFIG))),

    withdraw: async (): Promise<MyAvatar> => toMine(open(await http.delete(`${BASE}/me/pending`))),
    removeCurrent: async (): Promise<MyAvatar> => toMine(open(await http.delete(`${BASE}/me/current`))),

    getThumbnails: async (userGuids: readonly string[]): Promise<AvatarThumbnails> => {
      const raw = asRaw(open(await http.post(`${BASE}/thumbnails`, { userGuids })));
      return {
        enabled: raw.enabled === true,
        items: list(raw.items).flatMap((item) => {
          const { userGuid, url } = asRaw(item);
          return text(userGuid) && text(url) ? [{ userGuid: text(userGuid)!, url: text(url)! }] : [];
        }),
      };
    },

    getPhotoUrl: async (userGuid: string): Promise<string | null> =>
      text(asRaw(open(await http.get(`${BASE}/users/${encodeURIComponent(userGuid)}/photo`))).url),

    getReviewSummary: async (): Promise<AvatarReviewSummary> => {
      const raw = asRaw(open(await http.get(`${BASE}/reviews/summary`)));
      return { enabled: raw.enabled === true, pendingCount: count(raw.pendingCount), missingCount: count(raw.missingCount) };
    },
    getPending: async (): Promise<AvatarReviewItem[]> => list(open(await http.get(`${BASE}/reviews/pending`))).map(toReviewItem),
    getMissing: async (): Promise<AvatarMissingPerson[]> =>
      list(open(await http.get(`${BASE}/reviews/missing`))).map((item) => {
        const raw = asRaw(item);
        return { ...toPerson(raw), dueAt: utc(raw.dueAtUtc), lastRejected: raw.lastRejected === true };
      }),
    getReview: async (id: string): Promise<AvatarReviewItem> => toReviewItem(open(await http.get(reviewPath(id)))),
    approve: async (id: string): Promise<void> => void open(await http.post(`${reviewPath(id)}/approve`)),
    reject: async (id: string, reason: AvatarRejectReason, note: string): Promise<void> =>
      void open(await http.post(`${reviewPath(id)}/reject`, { reason, note: note.trim() || null })),
  };
}
