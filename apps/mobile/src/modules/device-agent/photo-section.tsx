// 详情 · 查找设备 · 远程拍照：
// - PhotoStatusCard：最近一条拍照指令的状态（随设备列表返回，能看查找设备的人都能看到，不需要 ViewPhoto）；
// - PhotoListSection：远程照片（要 ViewPhoto 才请求、才显示），按指令分组，缩略图点开全屏看。
// 照片字节只以 data: 地址放在本组件的内存里（photo-images.ts）：同一张图在本屏内只取一次，离开页面就释放；
// 不写文件、不存相册、不提供下载 / 分享 / 保全 / 删除（这几项去网页端做）。
// iOS 的系统 HTTP 缓存会把响应字节写进 Library/Caches（no-store 也拦不住），沿用人脸复核图片的缓解办法：
// 取图后按时间窗清掉缓存里新写入的图片文件，离开页面时再扫一遍（局限见 face-match/http-cache-scrub.ts）。
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { Icon, IconButton, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { TONE_COLORS } from "@/components/device-management/primitives";
import { createReviewImageScrubber } from "@/modules/face-match/http-cache-scrub-runtime";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import type { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { DEVICE_AGENT_DEFAULT_PHOTO_DAYS, fetchDeviceAgentPhotoDataUri } from "./api";
import { useDeviceAgentPhotos } from "./hooks";
import {
  DEVICE_AGENT_PHOTO_LENSES,
  getDeviceAgentKnownValue,
  getDeviceAgentLatestPhotoCommand,
  getDeviceAgentPhotoCommandState,
  isDeviceAgentPhotoViewable,
  resolveDeviceAgentErrorKey,
  sortDeviceAgentPhotos,
  type DeviceAgentPhotoCommandState,
} from "./logic";
import { formatDeviceAgentPhotoReason, formatDeviceAgentPhotoRequester } from "./lost-presentation";
import { createDeviceAgentPhotoImageLoader, type DeviceAgentPhotoImageLoader, type DeviceAgentPhotoImageState } from "./photo-images";
import {
  DEVICE_AGENT_ERROR_KEYS,
  describeDeviceAgentPhotoState,
  formatDeviceAgentDate,
  formatDeviceAgentDateTime,
  type DeviceAgentTone,
} from "./presentation";
import type { DeviceAgentCommand, DeviceAgentDevice, DeviceAgentPhoto, DeviceAgentPhotoGroup } from "./types";
import { ActionButton, HintText, SectionCard } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

// 一次先列这么多组（接口最多给 200 组），往下点「再显示」。
const GROUP_PAGE_SIZE = 10;
// 缩略图没有单独的接口：取的就是原图（约 250KB），所以只在人点「查看照片」后才取，不进页面就全取。
const THUMB_HEIGHT = 120;

/** 远程拍照相关的区块要不要出现：在拍照范围内，或者下过拍照指令（吊销、范围收回后仍能看历史）。 */
export function shouldShowDeviceAgentPhoto(device: DeviceAgentDevice): boolean {
  return device.photoInScope || getDeviceAgentLatestPhotoCommand(device) !== null;
}

// ───────────────────────── 最近一次拍照 ─────────────────────────

export function PhotoStatusCard({ device, canViewPhoto, t }: { device: DeviceAgentDevice; canViewPhoto: boolean; t: Translate }) {
  const command = getDeviceAgentLatestPhotoCommand(device);
  return (
    <SectionCard title={t("photo.title")}>
      {command ? (
        <PhotoCommandSummary command={command} uploadedCount={device.latestPhotoUploadedCount} canViewPhoto={canViewPhoto} t={t} />
      ) : (
        <HintText>{t("photo.none")}</HintText>
      )}
    </SectionCard>
  );
}

function stageHint(state: DeviceAgentPhotoCommandState, command: DeviceAgentCommand, canViewPhoto: boolean, t: Translate): string {
  switch (state.phase) {
    case "waiting":
      return t("photo.stageHint.waiting", { at: formatDeviceAgentDateTime(command.expiresAtUtc) });
    case "uploaded":
      return t(canViewPhoto ? "photo.stageHint.uploadedCanView" : "photo.stageHint.uploadedNoPermission");
    case "failed":
      return t("photo.stageHint.failed", { at: formatDeviceAgentDateTime(command.finishedAtUtc) });
    default:
      return t(`photo.stageHint.${state.phase}`);
  }
}

function PhotoCommandSummary({
  command,
  uploadedCount,
  canViewPhoto,
  t,
}: {
  command: DeviceAgentCommand;
  uploadedCount: number;
  canViewPhoto: boolean;
  t: Translate;
}) {
  const state = getDeviceAgentPhotoCommandState(command, uploadedCount);
  const summary = describeDeviceAgentPhotoState(state, t);
  return (
    <View style={styles.summary}>
      <Text style={styles.summaryTitle}>{t("photo.latest")}</Text>
      <SummaryPill tone={summary.tone} label={summary.label} />
      <Text style={styles.secondary}>
        {t("photo.requestedLine", { by: formatDeviceAgentPhotoRequester(command.requestedBy, t), at: formatDeviceAgentDateTime(command.requestedAtUtc) })}
      </Text>
      <Text style={styles.secondary}>{stageHint(state, command, canViewPhoto, t)}</Text>
      {summary.lines.map((line) => (
        <Text key={line} style={styles.result} selectable>{line}</Text>
      ))}
    </View>
  );
}

/** 结论标签：可换行（「拍照失败：前摄：相机被占用；后摄：相机出错」放不进一行的单行标签）。 */
function SummaryPill({ tone, label }: { tone: DeviceAgentTone; label: string }) {
  const colors = TONE_COLORS[tone];
  return (
    <View style={[styles.pill, { backgroundColor: colors.bg }]}>
      <Text style={[styles.pillText, { color: colors.fg }]}>{label}</Text>
    </View>
  );
}

// ───────────────────────── 远程照片 ─────────────────────────

/**
 * 本屏的图片内存缓存：挂载时建、卸载时释放（取消在途请求、丢掉全部 data: 地址、iOS 再清一遍系统 HTTP 缓存）。
 * 返回的 get 在首帧（缓存还没建好）返回 undefined，按「还没取」显示。
 */
function useDeviceAgentPhotoImages() {
  const [, setVersion] = useState(0);
  const loaderRef = useRef<DeviceAgentPhotoImageLoader | null>(null);
  useEffect(() => {
    const scrubber = createReviewImageScrubber();
    const loader = createDeviceAgentPhotoImageLoader({
      fetchImage: (photoId, signal) => scrubber.wrap(() => fetchDeviceAgentPhotoDataUri(photoId, signal)),
      onChange: () => setVersion((value) => value + 1),
    });
    loaderRef.current = loader;
    setVersion((value) => value + 1);
    return () => {
      loaderRef.current = null;
      loader.dispose();
      void scrubber.release();
    };
  }, []);
  return {
    load: (photoId: string) => loaderRef.current?.load(photoId),
    get: (photoId: string): DeviceAgentPhotoImageState | undefined => loaderRef.current?.get(photoId),
  };
}

type PhotoImages = ReturnType<typeof useDeviceAgentPhotoImages>;

export function PhotoListSection({ device, t }: { device: DeviceAgentDevice; t: Translate }) {
  const days = DEVICE_AGENT_DEFAULT_PHOTO_DAYS;
  const photosQuery = useDeviceAgentPhotos(device.deviceId, days, true);
  const images = useDeviceAgentPhotoImages();
  const [shown, setShown] = useState(GROUP_PAGE_SIZE);
  const [viewing, setViewing] = useState<DeviceAgentPhoto | null>(null);
  const title = t("photo.list.title");

  if (photosQuery.isLoading) {
    return (
      <SectionCard title={title}>
        <ActivityIndicator color={HB_COLORS.action} />
      </SectionCard>
    );
  }
  if (photosQuery.isError || !photosQuery.data) {
    return (
      <SectionCard title={title}>
        <HintText tone="warn">{t("photo.list.loadFailed")}</HintText>
      </SectionCard>
    );
  }

  const { groups, retentionDays } = photosQuery.data;
  const viewingState = viewing ? images.get(viewing.photoId) : undefined;

  return (
    <SectionCard title={title}>
      <HintText>{t("photo.list.viewOnly")}</HintText>
      {groups.length === 0 ? (
        <Text style={styles.strong}>{t("photo.list.empty", { days })}</Text>
      ) : (
        <View style={styles.groups}>
          {groups.slice(0, shown).map((group) => (
            <PhotoGroupCard key={group.commandId} group={group} images={images} t={t} onView={setViewing} />
          ))}
        </View>
      )}
      {groups.length > shown ? (
        <ActionButton
          label={t("photo.list.more", { count: Math.min(GROUP_PAGE_SIZE, groups.length - shown) })}
          icon="chevron-down"
          onPress={() => setShown((value) => value + GROUP_PAGE_SIZE)}
        />
      ) : null}
      {retentionDays ? <HintText>{t("photo.list.retention", { days: retentionDays })}</HintText> : null}
      <PhotoViewer
        photo={viewing}
        uri={viewingState?.status === "ready" ? viewingState.uri : null}
        t={t}
        onClose={() => setViewing(null)}
      />
    </SectionCard>
  );
}

function lensLabel(lens: string, t: Translate): string {
  const known = getDeviceAgentKnownValue(lens, DEVICE_AGENT_PHOTO_LENSES);
  return known ? t(`photo.lens.${known}`) : lens || "—";
}

function PhotoGroupCard({
  group,
  images,
  t,
  onView,
}: {
  group: DeviceAgentPhotoGroup;
  images: PhotoImages;
  t: Translate;
  onView: (photo: DeviceAgentPhoto) => void;
}) {
  // 照片表里有几张就算传上来几张（删掉、到期的也是传上来过的）。
  const summary = describeDeviceAgentPhotoState(getDeviceAgentPhotoCommandState(group, group.photos.length), t);
  const photos = sortDeviceAgentPhotos(group.photos);
  const notLoaded = photos.filter((photo) => isDeviceAgentPhotoViewable(photo) && !images.get(photo.photoId));
  const reason = formatDeviceAgentPhotoReason(group.reasonCode, t);

  return (
    <View style={styles.group}>
      <Text style={styles.groupHead}>
        {t("photo.requestedLine", { by: formatDeviceAgentPhotoRequester(group.requestedBy, t), at: formatDeviceAgentDateTime(group.requestedAtUtc) })}
      </Text>
      <SummaryPill tone={summary.tone} label={summary.label} />
      {reason ? (
        <Text style={styles.secondary} selectable>
          {group.reasonNote
            ? t("photo.list.reasonWithNote", { reason, note: group.reasonNote })
            : t("photo.list.reasonLine", { reason })}
        </Text>
      ) : null}
      {summary.lines.map((line) => (
        <Text key={line} style={styles.result} selectable>{line}</Text>
      ))}
      {group.viewCount > 0 ? (
        <Text style={styles.secondary}>
          {t("photo.list.viewedLine", { count: group.viewCount, viewers: group.viewers.join(", ") || "—" })}
        </Text>
      ) : null}
      {photos.length > 0 ? (
        <View style={styles.tiles}>
          {photos.map((photo) => (
            <PhotoTile key={photo.photoId} photo={photo} state={images.get(photo.photoId)} t={t} onLoad={images.load} onView={onView} />
          ))}
        </View>
      ) : null}
      {notLoaded.length > 0 ? (
        <>
          <ActionButton
            label={t("photo.list.show")}
            icon="image-outline"
            onPress={() => notLoaded.forEach((photo) => images.load(photo.photoId))}
          />
          <HintText>{t("photo.list.showHint")}</HintText>
        </>
      ) : null}
    </View>
  );
}

/** 一张照片：可看的按取图状态显示（没取 / 正在取 / 缩略图 / 失败可重试）；删掉、到期的只显示状态。 */
function PhotoTile({
  photo,
  state,
  t,
  onLoad,
  onView,
}: {
  photo: DeviceAgentPhoto;
  state: DeviceAgentPhotoImageState | undefined;
  t: Translate;
  onLoad: (photoId: string) => void;
  onView: (photo: DeviceAgentPhoto) => void;
}) {
  const lens = lensLabel(photo.lens, t);
  const viewable = isDeviceAgentPhotoViewable(photo);
  const tags = [
    photo.isDark ? t("photo.list.dark") : null,
    photo.held ? t("photo.list.held") : null,
    !viewable ? t(`photo.list.state.${photo.state}`) : null,
    viewable && !photo.held && photo.expiresAtUtc ? t("photo.list.expires", { at: formatDeviceAgentDate(photo.expiresAtUtc) }) : null,
  ].filter((item): item is string => Boolean(item));

  let body;
  if (!viewable) {
    body = (
      <View style={[styles.thumb, styles.thumbEmpty]}>
        <Icon source="image-off-outline" size={26} color={HB_COLORS.textSecondary} />
      </View>
    );
  } else if (state?.status === "ready") {
    body = (
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel={t("photo.list.imageAria", { lens })}
        onPress={() => onView(photo)}
        style={({ pressed }) => [styles.thumb, pressed && styles.pressed]}
      >
        <Image source={{ uri: state.uri }} style={styles.thumbImage} resizeMode="cover" />
      </Pressable>
    );
  } else if (state?.status === "loading") {
    body = (
      <View style={[styles.thumb, styles.thumbEmpty]}>
        <ActivityIndicator color={HB_COLORS.action} />
      </View>
    );
  } else {
    // 没取过，或取失败：点一下取（失败可重试）。
    const failed = state?.status === "error";
    body = (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={failed ? t("photo.list.imageFailed") : t("photo.list.show")}
        onPress={() => onLoad(photo.photoId)}
        style={({ pressed }) => [styles.thumb, styles.thumbEmpty, pressed && styles.pressed]}
      >
        <Icon source={failed ? "image-broken-variant" : "image-outline"} size={26} color={failed ? HB_COLORS.warning : HB_COLORS.textSecondary} />
        {failed ? (
          <Text style={styles.thumbError} numberOfLines={3}>
            {t(resolveDeviceAgentErrorKey(state.error, "deviceAgent:photo.list.imageFailed", DEVICE_AGENT_ERROR_KEYS))}
          </Text>
        ) : null}
      </Pressable>
    );
  }

  return (
    <View style={styles.tile}>
      {body}
      <Text style={styles.tileLens} numberOfLines={1}>{lens}</Text>
      {tags.length > 0 ? <Text style={styles.tileMeta}>{tags.join(" · ")}</Text> : null}
    </View>
  );
}

/** 全屏看大图：黑底、等比缩放；iOS 可双指放大。图就是缩略图那份 data: 地址，不重复取。 */
function PhotoViewer({ photo, uri, t, onClose }: { photo: DeviceAgentPhoto | null; uri: string | null; t: Translate; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  if (!photo || !uri) return null;
  const lens = lensLabel(photo.lens, t);
  const caption = [
    lens,
    t("photo.list.capturedAt", { at: formatDeviceAgentDateTime(photo.capturedAtUtc ?? photo.receivedAtUtc) }),
    photo.isDark ? t("photo.list.dark") : null,
  ].filter(Boolean).join(" · ");
  const imageHeight = Math.max(200, height - insets.top - insets.bottom - 120);

  return (
    <Modal visible transparent={false} animationType="fade" presentationStyle="fullScreen" statusBarTranslucent onRequestClose={onClose}>
      <View style={[styles.viewer, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={styles.viewerBar}>
          <Text style={styles.viewerCaption} numberOfLines={2}>{caption}</Text>
          <IconButton icon="close" iconColor={HB_COLORS.white} size={26} accessibilityLabel={t("photo.list.close")} onPress={onClose} />
        </View>
        <ScrollView
          style={styles.viewerScroll}
          contentContainerStyle={styles.viewerContent}
          maximumZoomScale={4}
          minimumZoomScale={1}
          centerContent
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
        >
          <Image
            source={{ uri }}
            style={{ width, height: imageHeight }}
            resizeMode="contain"
            accessible
            accessibilityLabel={caption}
          />
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  strong: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  summary: { gap: 4, alignItems: "flex-start" },
  summaryTitle: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary },
  secondary: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textSecondary },
  result: { fontSize: 13, lineHeight: 19, color: HB_COLORS.textPrimary },
  pill: { alignSelf: "flex-start", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  pillText: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  groups: { gap: HB_SPACING.sm },
  group: {
    gap: 6,
    paddingTop: HB_SPACING.sm,
    borderTopWidth: 1,
    borderTopColor: HB_COLORS.outlineMuted,
  },
  groupHead: { fontSize: 14, lineHeight: 20, fontWeight: "600", color: HB_COLORS.textPrimary, fontVariant: ["tabular-nums"] },
  tiles: { flexDirection: "row", gap: HB_SPACING.xs, marginTop: 2 },
  tile: { flex: 1, minWidth: 0, gap: 2 },
  thumb: {
    height: THUMB_HEIGHT,
    borderRadius: HB_RADIUS.control,
    overflow: "hidden",
    backgroundColor: "#0B0F14",
  },
  thumbEmpty: {
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: HB_SPACING.xs,
    backgroundColor: HB_COLORS.surfaceMuted,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
  },
  thumbImage: { width: "100%", height: "100%" },
  thumbError: { fontSize: 12, lineHeight: 16, color: HB_COLORS.warning, textAlign: "center" },
  tileLens: { fontSize: 13, lineHeight: 18, fontWeight: "600", color: HB_COLORS.textPrimary },
  tileMeta: { fontSize: 12, lineHeight: 17, color: HB_COLORS.textSecondary },
  viewer: { flex: 1, backgroundColor: "#000000" },
  viewerBar: { flexDirection: "row", alignItems: "center", paddingLeft: HB_SPACING.md, minHeight: 56 },
  viewerCaption: { flex: 1, fontSize: 14, lineHeight: 20, color: HB_COLORS.white },
  viewerScroll: { flex: 1 },
  viewerContent: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
});
