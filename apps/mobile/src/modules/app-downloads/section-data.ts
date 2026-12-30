import { appDownloadsApi } from "./api";
import { mergeHandheldPolicyCandidates } from "./logic";
import type {
  AndroidNativePolicy,
  AppDownloadEnvironment,
  AppDownloadPlatform,
  AppDownloadsSection,
  HandheldCandidate,
  HandheldPolicy,
  IpadOtaRelease,
  IpadOtaRollout,
  NativePolicy,
  NativeRelease,
  OtaPolicy,
  OtaRelease,
  PosOtaPlatform,
  Revision,
  StoreOption,
} from "./types";

export type SectionData =
  | {
      kind: "native";
      app: "mobile-ios" | "pos-ipad";
      releases: NativeRelease[];
      policy: NativePolicy;
      stores: StoreOption[];
      /**
       * 员工端安卓原生「最低构建号」策略（仅员工端分区读取，iPad 恒为 null）。
       * 读取失败不拖垮 iOS 策略：置 null 并把 androidPolicyFailed 标为 true，界面单独提示重试。
       */
      androidPolicy: AndroidNativePolicy | null;
      androidPolicyFailed: boolean;
    }
  | {
      // 安卓平板原生：没有 App Store 登记，目标就是最新公开 APK，只设最低构建号（可按分店 / 设备灰度）。
      kind: "android-native";
      app: "pos-ipad-android";
      policy: AndroidNativePolicy;
      stores: StoreOption[];
    }
  | {
      kind: "mobile-ota";
      releases: OtaRelease[];
      policy: OtaPolicy;
      revisions: Revision[];
    }
  | {
      // iPad 与安卓平板共用同一套大屏 OTA 界面，按 platform 隔离取数与保存。
      kind: "ipad-ota";
      platform: PosOtaPlatform;
      releases: IpadOtaRelease[];
      rollout: IpadOtaRollout;
      stores: StoreOption[];
    }
  | {
      kind: "handheld";
      policies: HandheldPolicy[];
      candidates: HandheldCandidate[];
      revisions: Revision[];
    };

const HANDHELD_LANES = [
  "android-native",
  "ios-native",
  "android-ota",
  "ios-ota",
] as const;

/** 大屏收银 OTA 分店 / 设备覆盖列表的查询键：按平台隔离；下拉刷新按根键整体失效。 */
export const OTA_ASSIGNMENTS_QUERY_ROOT = "app-downloads-ota-assignments";
export function otaAssignmentsQueryKey(platform: PosOtaPlatform) {
  return [OTA_ASSIGNMENTS_QUERY_ROOT, platform] as const;
}

/** 只有 Mobile OTA 依赖环境和平台；其余分区的查询键不带它们，切换环境时不重复请求。 */
export function sectionQueryKey(
  section: AppDownloadsSection,
  profile: AppDownloadEnvironment,
  platform: AppDownloadPlatform,
) {
  return section === "mobile-ota"
    ? (["app-downloads-section", section, profile, platform] as const)
    : (["app-downloads-section", section] as const);
}

export async function loadSectionData(
  section: AppDownloadsSection,
  profile: AppDownloadEnvironment,
  platform: AppDownloadPlatform,
): Promise<SectionData> {
  if (section === "mobile-native" || section === "ipad-native") {
    const app = section === "mobile-native" ? "mobile-ios" : "pos-ipad";
    const [releases, policy, stores, androidPolicy] = await Promise.all([
      appDownloadsApi.getIosReleases(app),
      appDownloadsApi.getNativePolicy(app),
      section === "ipad-native"
        ? appDownloadsApi.getStoreOptions()
        : Promise.resolve([]),
      section === "mobile-native"
        ? appDownloadsApi
            .getAndroidNativePolicy("mobile-android")
            .catch(() => "failed" as const)
        : Promise.resolve(null),
    ]);
    return {
      kind: "native",
      app,
      releases,
      policy,
      stores,
      androidPolicy: androidPolicy === "failed" ? null : androidPolicy,
      androidPolicyFailed: androidPolicy === "failed",
    };
  }
  if (section === "android-pad-native") {
    const [policy, stores] = await Promise.all([
      appDownloadsApi.getAndroidNativePolicy("pos-ipad-android"),
      appDownloadsApi.getStoreOptions(),
    ]);
    return { kind: "android-native", app: "pos-ipad-android", policy, stores };
  }
  if (section === "mobile-ota") {
    const [releases, policy, revisions] = await Promise.all([
      appDownloadsApi.getMobileOtaReleases(profile, platform),
      appDownloadsApi.getMobileOtaPolicy(profile, platform),
      appDownloadsApi.getMobileOtaRevisions(profile, platform),
    ]);
    return { kind: "mobile-ota", releases, policy, revisions };
  }
  if (section === "ipad-ota" || section === "android-pad-ota") {
    const otaPlatform: PosOtaPlatform =
      section === "android-pad-ota" ? "android" : "ios";
    const [releases, rollout, stores] = await Promise.all([
      appDownloadsApi.getIpadOtaReleases(otaPlatform),
      appDownloadsApi.getIpadOtaRollout(otaPlatform),
      appDownloadsApi.getStoreOptions(),
    ]);
    // 旧版主后台不认 platform 时，安卓请求会拿到 iPad 的基线：宁可报读取失败，
    // 也不能把 iPad 策略当成安卓平板的显示出来，更不能据此保存（同 Web）。
    if (rollout.platform !== otaPlatform)
      throw new Error(
        `POS OTA rollout platform mismatch: expected ${otaPlatform}, got ${rollout.platform}`,
      );
    return { kind: "ipad-ota", platform: otaPlatform, releases, rollout, stores };
  }
  const [policies, candidates, revisions] = await Promise.all([
    appDownloadsApi.getHandheldPolicies(),
    Promise.all(
      HANDHELD_LANES.map((lane) =>
        appDownloadsApi.getHandheldCandidates(
          lane.startsWith("ios") ? "ios" : "android",
          lane.endsWith("ota") ? "ota" : "native",
        ),
      ),
    ).then((values) => values.flat()),
    Promise.all(
      HANDHELD_LANES.map((lane) =>
        appDownloadsApi
          .getHandheldRevisions(lane)
          // 按请求的通道补齐 lane，界面按通道筛选修订记录
          .then((rows) =>
            rows.map((row) => ({ ...row, lane: row.lane ?? lane })),
          ),
      ),
    ).then((values) => values.flat()),
  ]);
  return {
    kind: "handheld",
    policies,
    candidates: mergeHandheldPolicyCandidates(candidates, policies),
    revisions,
  };
}
