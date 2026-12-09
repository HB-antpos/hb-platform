// 收银屏消息 · 写消息：发到哪里（分店 + 全店收银设备 / 指定设备）→ 内容（文字 + 最多 3 张图）→ 紧急 / 显示到 / 谁确认算数 → 「发送到 N 台设备」。
// - 分店默认是 App 当前所在门店；离线、版本太旧的设备照常列出、照常可选，行内写明原因（上线后只要消息没过期、没被确认就会显示）。
// - 图片沿用现金单据照片的组件与压缩（长边 2048、不超过 5 MiB），点发送时才上传；上传与发送失败都可以原地重试。
// - 发送带 clientRequestId：一次填写只生成一个，失败重试沿用同一个，服务端据此不会重复发。
// - 写了字或选了图以后，返回 / 侧滑 / 底部导航离开都先确认一次。
// - 路由参数 from=<消息编号> 是「再发一次」：带上原消息的内容，图片不带（页面顶部有说明）。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput as NativeTextInput,
  View,
} from "react-native";
import { useLocalSearchParams, useNavigation, useRouter, type Href } from "expo-router";
// SDK 54：usePreventRemove 从 @react-navigation/native 引入（与本线 device-agent/enroll-screen.tsx 一致）。
import { usePreventRemove, type NavigationAction } from "@react-navigation/native";
import { useQueryClient } from "@tanstack/react-query";
import { Icon, Switch, Text } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusTag } from "@/components/device-management/primitives";
import { OptionPickerSheet } from "@/components/ui/OptionPickerSheet";
import { StorePickerModal } from "@/components/ui/StorePickerModal";
import {
  ActionButton,
  DeviceAgentBanner,
  DeviceAgentHeader,
  DeviceAgentLoading,
  DeviceAgentMessage,
  HintText,
  SectionCard,
  deviceAgentStyles,
} from "@/modules/device-agent/ui";
import { createRuntimeClientRequestIdHolder } from "@/modules/store-cash/client-request-id-runtime";
import { PhotoField } from "@/modules/store-cash/PhotoField";
import { appendPhotos, hasUploadingPhoto, patchPhoto, removePhoto, type PhotoDraft } from "@/modules/store-cash/photo-drafts";
import type { PhotoUploadPatch } from "@/modules/store-cash/photo-upload";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { useAuthStore } from "@/store/auth-store";
import { useCartStore } from "@/store/cart-store";
import { sendPosMessage } from "./api";
import { resolvePosMessageErrorMessage } from "./errors";
import { useMinuteNow, usePosMessageDetail, usePosMessageDevices, usePosMessagesAccess, usePosMessageStores } from "./hooks";
import {
  buildPosMessageFormFromMessage,
  buildPosMessageSendRequest,
  getPosMessageSendSignature,
  describePosMessageDeviceRow,
  EMPTY_POS_MESSAGE_FORM,
  formatPosMessageBodyCount,
  getPosMessageDeviceIcon,
  getPosMessageSendLabel,
  isPosMessageFormDirty,
  POS_MESSAGE_ACK_MODE_OPTIONS,
  POS_MESSAGE_BODY_MAX,
  POS_MESSAGE_EXPIRY_OPTIONS,
  POS_MESSAGE_MAX_DEVICES,
  POS_MESSAGE_MAX_IMAGES,
  renderPosMessageText,
  resolvePosMessageDefaultStore,
  resolvePosMessageTargets,
  sortPosMessageDevices,
  togglePosMessageDevice,
  validatePosMessageForm,
  type PosMessageForm,
  type PosMessageFormError,
} from "./logic";
import { uploadPosMessagePhotos } from "./photo-upload";
import { posMessagePhotoUploadDeps } from "./photo-upload-runtime";
import { buildPosMessageDetailHref, firstParam, normalizePosMessageId, POS_MESSAGES_ROUTES, posMessageKeys } from "./routes";
import type { PosMessageAckMode, PosMessageDevice, PosMessageExpiry, PosMessageStore } from "./types";
import { PosMessageBottomBar, resolvePosMessageText, type PosMessageTranslate } from "./ui";

const DEVICE_ERRORS: readonly PosMessageFormError[] = ["devicesNotReady", "noDevices", "devicesRequired", "tooManyDevices"];
const BODY_ERRORS: readonly PosMessageFormError[] = ["bodyRequired", "bodyTooLong"];

export function PosMessageComposeScreen() {
  const router = useRouter();
  const { t, language } = useAppTranslation(["posMessages", "common"]);
  const params = useLocalSearchParams<{ from?: string | string[] }>();
  const fromId = normalizePosMessageId(firstParam(params.from));
  const access = usePosMessagesAccess();
  const storesQuery = usePosMessageStores(access.canSend);
  // 「再发一次」：原消息的详情一般已在缓存里（刚从详情页过来）；不自动刷新。
  const sourceQuery = usePosMessageDetail(fromId, { enabled: access.canSend, focused: false });

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(POS_MESSAGES_ROUTES.home as Href);
  };
  const shell = (body: ReactNode) => (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right", "bottom"]}>
      <DeviceAgentHeader title={t("compose.title")} onBack={goBack} />
      {body}
    </SafeAreaView>
  );

  if (!access.canSend) return shell(<DeviceAgentMessage text={t("compose.notAllowed")} />);
  // 要带原内容时先等原消息读到（读不到就按空白表单写，并提示一句），避免用户写到一半被原内容盖掉。
  if (storesQuery.isPending || (fromId && sourceQuery.isPending)) return shell(<DeviceAgentLoading />);
  // 只看有没有数据：已经在填表时后台重读失败不能把表单换成报错页（写的内容会丢）。
  if (!storesQuery.data) {
    return shell(
      <DeviceAgentMessage
        text={resolvePosMessageErrorMessage(storesQuery.error, { t, language })}
        actionLabel={t("common:actions.retry")}
        onAction={() => void storesQuery.refetch()}
      />,
    );
  }
  if (storesQuery.data.length === 0) return shell(<DeviceAgentMessage text={t("compose.noStores")} />);

  const source = fromId ? sourceQuery.data ?? null : null;
  return (
    <ComposeForm
      stores={storesQuery.data}
      initialForm={source ? buildPosMessageFormFromMessage(source) : EMPTY_POS_MESSAGE_FORM}
      resend={fromId ? (source ? (source.images.length > 0 ? "withImages" : "plain") : "missing") : null}
      onBack={goBack}
    />
  );
}

/** resend：null = 新消息；plain / withImages = 已带上原消息内容（后者原消息有图，提示图片要重新选）；missing = 原消息没读到。 */
type ResendState = "plain" | "withImages" | "missing" | null;

function ComposeForm({
  stores,
  initialForm,
  resend,
  onBack,
}: {
  stores: PosMessageStore[];
  initialForm: PosMessageForm;
  resend: ResendState;
  onBack: () => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t, language } = useAppTranslation(["posMessages", "common"]);
  const now = useMinuteNow();
  const cartStoreCode = useCartStore((state) => state.selectedStore?.storeCode);

  const [form, setForm] = useState<PosMessageForm>(initialForm);
  const [photos, setPhotos] = useState<PhotoDraft[]>([]);
  const [formError, setFormError] = useState<PosMessageFormError | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [storePickerVisible, setStorePickerVisible] = useState(false);
  const [optionPicker, setOptionPicker] = useState<"expiry" | "ackMode" | null>(null);
  // 同样的内容只用一个请求号：发送失败（弱网、超时、校验不过）后原样重试沿用同一个，服务端据此不会重复发。
  const [requestIdHolder] = useState(createRuntimeClientRequestIdHolder);
  // 上一次发出去的内容指纹：失败后改了内容再发要换新请求号，见 submit。
  const attemptedSignatureRef = useRef<string | null>(null);
  const submitLockRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 默认选 App 当前所在门店（在可选列表里才算）；用户选过（或「再发一次」带来的）以它为准。
  const storeCode = resolvePosMessageDefaultStore(stores, form.storeCode, cartStoreCode);
  const activeStore = stores.find((store) => store.storeCode === storeCode) ?? null;
  const devicesQuery = usePosMessageDevices(storeCode, true);
  const loadedDevices = devicesQuery.isSuccess ? devicesQuery.data : null;
  const devices = useMemo(() => sortPosMessageDevices(loadedDevices ?? []), [loadedDevices]);
  const effectiveForm = useMemo(() => ({ ...form, storeCode }), [form, storeCode]);
  const targets = resolvePosMessageTargets(effectiveForm, loadedDevices);
  const picked = new Set(targets ?? []);

  // 「再发一次」带进来的原文不算用户写的内容：没改正文、没选图就返回，不用再确认一次。
  const dirty = (isPosMessageFormDirty(form) && form.body !== initialForm.body) || photos.length > 0;
  const { leaveWith } = useComposeLeaveGuard(dirty, t);

  const update = (patch: Partial<PosMessageForm>) => {
    setForm((current) => ({ ...current, ...patch }));
    setFormError(null);
  };
  const patchPhotoState = (key: string, patch: PhotoUploadPatch) => setPhotos((current) => patchPhoto(current, key, patch));

  // 键盘弹起后把「内容」卡片滚到可视区（等键盘动画走完再滚）：指定设备多的时候输入框在很下面。
  const scrollRef = useRef<ScrollView>(null);
  const bodyCardY = useRef(0);
  const revealBody = () => {
    setTimeout(() => {
      scrollRef.current?.scrollTo({ y: Math.max(0, bodyCardY.current - HB_SPACING.sm), animated: true });
    }, 300);
  };

  const retryPhoto = (key: string) => {
    if (submitting) return;
    void uploadPosMessagePhotos(photos, posMessagePhotoUploadDeps, patchPhotoState, key);
  };

  const submit = async () => {
    if (submitLockRef.current || hasUploadingPhoto(photos)) return;
    const error = validatePosMessageForm(effectiveForm, loadedDevices);
    if (error || !loadedDevices) {
      setFormError(error);
      return;
    }
    submitLockRef.current = true;
    setFormError(null);
    setSubmitError(null);
    setSubmitting(true);
    try {
      // 先把还没传的图片传上去；已传成功的不重复传。状态更新是异步的，这里另记一份「照片 → 图片编号」供发送用。
      const imageIdByKey = new Map<string, string>();
      for (const photo of photos) {
        if (photo.status === "uploaded" && photo.attachmentGuid) imageIdByKey.set(photo.key, photo.attachmentGuid);
      }
      const upload = await uploadPosMessagePhotos(photos, posMessagePhotoUploadDeps, (key, patch) => {
        if (patch.status === "uploaded" && patch.attachmentGuid) imageIdByKey.set(key, patch.attachmentGuid);
        if (mountedRef.current) patchPhotoState(key, patch);
      });
      const imageIds = photos.map((photo) => imageIdByKey.get(photo.key));
      if (!upload.allUploaded || imageIds.some((id) => !id)) {
        if (mountedRef.current) setSubmitError(t("compose.errors.photoUpload"));
        return;
      }
      // 失败后改了内容再发：换新请求号。否则上一次若其实已经发出去（只是响应丢了），服务端会原样返回旧消息，改过的内容就没发出去。
      const signature = getPosMessageSendSignature(
        buildPosMessageSendRequest(effectiveForm, loadedDevices, "", imageIds as string[]),
      );
      if (attemptedSignatureRef.current !== null && attemptedSignatureRef.current !== signature) requestIdHolder.rotate();
      attemptedSignatureRef.current = signature;
      const sent = await sendPosMessage(
        buildPosMessageSendRequest(effectiveForm, loadedDevices, requestIdHolder.current(), imageIds as string[]),
      );
      requestIdHolder.rotate();
      attemptedSignatureRef.current = null;
      void queryClient.invalidateQueries({ queryKey: posMessageKeys.lists() });
      // 发完直接看这条消息的回执；从详情返回就是消息记录。先解除离开确认再跳转。
      const sentId = normalizePosMessageId(sent.id);
      leaveWith(() => {
        if (sentId) router.replace(buildPosMessageDetailHref(sentId) as Href);
        else onBack();
      });
    } catch (cause) {
      if (mountedRef.current) {
        setSubmitError(resolvePosMessageErrorMessage(cause, { t, language, fallbackKey: "posMessages:compose.errors.sendFailed" }));
      }
    } finally {
      submitLockRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const deviceError = formError && DEVICE_ERRORS.includes(formError) ? formError : null;
  const bodyError = formError && BODY_ERRORS.includes(formError) ? formError : null;
  const targetCount = targets ? targets.length : null;
  // 设备没读到、这家店没有收银设备时没法发；其余问题（没写字、没勾设备）点了再就地提示。
  const cannotSend = !storeCode || !loadedDevices || loadedDevices.length === 0;
  const pickerStores = useMemo(() => stores.map((store) => ({ storeCode: store.storeCode, storeName: store.storeName || store.storeCode })), [stores]);

  return (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right"]}>
      <DeviceAgentHeader title={t("compose.title")} onBack={onBack} />
      {/* 输入正文时键盘会盖住底部的发送按钮：iOS 整块随键盘上移（安卓窗口本身会缩，不用处理）。 */}
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView ref={scrollRef} contentContainerStyle={deviceAgentStyles.scrollContent} keyboardShouldPersistTaps="handled">
          {resend === "missing" ? <DeviceAgentBanner tone="warn" title={t("compose.resendMissing")} /> : null}
          {resend === "plain" || resend === "withImages" ? (
            <DeviceAgentBanner
              tone="info"
              title={t("compose.resendTitle")}
              lines={[t(resend === "withImages" ? "compose.resendImagesHint" : "compose.resendHint")]}
            />
          ) : null}

          <SectionCard title={t("compose.targetTitle")}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${t("compose.store")} ${activeStore?.storeName ?? t("compose.storePlaceholder")}`}
              disabled={submitting || stores.length <= 1}
              onPress={() => setStorePickerVisible(true)}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
            >
              <Text style={styles.rowLabel}>{t("compose.store")}</Text>
              <View style={styles.rowValue}>
                <Text style={[styles.rowValueText, activeStore ? styles.rowValueStrong : null]} numberOfLines={1}>
                  {activeStore?.storeName ?? t("compose.storePlaceholder")}
                </Text>
                {stores.length > 1 ? <Icon source="chevron-right" size={20} color={HB_COLORS.textSecondary} /> : null}
              </View>
            </Pressable>
            {formError === "storeRequired" ? <HintText tone="danger">{t("compose.errors.storeRequired")}</HintText> : null}

            <View style={styles.segment} accessibilityRole="radiogroup">
              {[true, false].map((all, index) => {
                const selected = form.targetAllDevices === all;
                return (
                  <Pressable
                    key={String(all)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected, disabled: submitting }}
                    disabled={submitting}
                    onPress={() => update({ targetAllDevices: all })}
                    style={({ pressed }) => [styles.segmentItem, index > 0 && styles.segmentDivider, selected && styles.segmentSelected, pressed && styles.pressed]}
                  >
                    <Text style={[styles.segmentText, selected && styles.segmentTextSelected]} numberOfLines={1}>
                      {t(all ? "compose.targetAll" : "compose.targetPicked")}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {!storeCode ? <HintText>{t("compose.pickStoreFirst")}</HintText> : null}
            {storeCode && devicesQuery.isPending ? <HintText>{t("compose.devicesLoading")}</HintText> : null}
            {storeCode && devicesQuery.isError ? (
              <View style={styles.inlineState}>
                <HintText tone="danger">{resolvePosMessageErrorMessage(devicesQuery.error, { t, language })}</HintText>
                <ActionButton label={t("common:actions.retry")} icon="refresh" onPress={() => void devicesQuery.refetch()} />
              </View>
            ) : null}
            {loadedDevices && loadedDevices.length === 0 ? <HintText tone="warn">{t("compose.errors.noDevices")}</HintText> : null}
            {devices.length > 0 ? (
              <View>
                {devices.map((device, index) => (
                  <DeviceRow
                    key={device.deviceCode}
                    device={device}
                    now={now}
                    t={t}
                    first={index === 0}
                    selectable={!form.targetAllDevices}
                    checked={picked.has(device.deviceCode)}
                    disabled={submitting}
                    onToggle={() => update({ deviceCodes: togglePosMessageDevice(targets ?? [], device.deviceCode) })}
                  />
                ))}
              </View>
            ) : null}
            {deviceError && deviceError !== "noDevices" ? (
              <HintText tone="danger">{t(`compose.errors.${deviceError}`, { max: POS_MESSAGE_MAX_DEVICES })}</HintText>
            ) : null}
          </SectionCard>

          <View onLayout={(event) => { bodyCardY.current = event.nativeEvent.layout.y; }}>
            <SectionCard title={t("compose.bodyTitle")}>
              <NativeTextInput
                value={form.body}
                onChangeText={(body) => update({ body })}
                onFocus={revealBody}
                placeholder={t("compose.bodyPlaceholder")}
                placeholderTextColor={HB_COLORS.textSecondary}
                maxLength={POS_MESSAGE_BODY_MAX}
                multiline
                editable={!submitting}
                accessibilityLabel={t("compose.bodyTitle")}
                style={[styles.body, bodyError && styles.fieldError]}
              />
              <View style={styles.bodyFoot}>
                <Text style={styles.bodyHint}>{t("compose.bodyHint")}</Text>
                <Text style={styles.bodyCount}>{formatPosMessageBodyCount(form.body)}</Text>
              </View>
              {bodyError ? <HintText tone="danger">{t(`compose.errors.${bodyError}`, { max: POS_MESSAGE_BODY_MAX })}</HintText> : null}
              <PhotoField
                label={t("compose.photos")}
                hint={t("compose.photosHint", { max: POS_MESSAGE_MAX_IMAGES })}
                photos={photos}
                maxCount={POS_MESSAGE_MAX_IMAGES}
                disabled={submitting}
                onAppend={(incoming) => {
                  setPhotos((current) => appendPhotos(current, incoming, POS_MESSAGE_MAX_IMAGES).photos);
                  setSubmitError(null);
                }}
                onRemove={(key) => setPhotos((current) => removePhoto(current, key))}
                onRetry={retryPhoto}
              />
            </SectionCard>
          </View>

          <SectionCard padded={false}>
            <View style={styles.options}>
              <View style={styles.row}>
                <View style={styles.rowText}>
                  <Text style={styles.rowLabel}>{t("compose.urgent")}</Text>
                  <Text style={styles.rowHint}>{t("compose.urgentHint")}</Text>
                </View>
                <Switch
                  value={form.isUrgent}
                  disabled={submitting}
                  onValueChange={(isUrgent) => update({ isUrgent })}
                  color={HB_COLORS.brand}
                  accessibilityLabel={t("compose.urgent")}
                />
              </View>
              <OptionRow
                label={t("compose.expiry")}
                value={t(`expiry.${form.expiry}`)}
                disabled={submitting}
                onPress={() => setOptionPicker("expiry")}
              />
              <OptionRow
                label={t("compose.ackMode")}
                value={t(`ackMode.${form.ackMode}`)}
                disabled={submitting}
                onPress={() => setOptionPicker("ackMode")}
              />
            </View>
          </SectionCard>
        </ScrollView>

        <PosMessageBottomBar>
          {submitError ? <DeviceAgentBanner tone="danger" title={submitError} lines={[t("compose.errors.retryHint")]} /> : null}
          <ActionButton
            label={submitting ? t("compose.sending") : renderPosMessageText(t, getPosMessageSendLabel(targetCount))}
            variant="primary"
            loading={submitting}
            disabled={cannotSend}
            onPress={() => void submit()}
          />
        </PosMessageBottomBar>
      </KeyboardAvoidingView>

      <StorePickerModal
        visible={storePickerVisible}
        presentation="sheet"
        stores={pickerStores}
        selectedStoreCode={storeCode || null}
        title={t("common:labels.selectStore")}
        cancelLabel={t("common:actions.cancel")}
        onDismiss={() => setStorePickerVisible(false)}
        onSelectStore={(store) => {
          setStorePickerVisible(false);
          // 换了分店：原来勾的设备不属于新分店，清掉重新勾。
          if (store && store.storeCode !== storeCode) update({ storeCode: store.storeCode, deviceCodes: [] });
        }}
      />
      <OptionPickerSheet
        visible={optionPicker === "expiry"}
        title={t("compose.expiry")}
        cancelLabel={t("common:actions.cancel")}
        options={POS_MESSAGE_EXPIRY_OPTIONS.map((value) => ({ value, label: t(`expiry.${value}`) }))}
        selectedValue={form.expiry}
        onSelect={(value) => {
          setOptionPicker(null);
          update({ expiry: value as PosMessageExpiry });
        }}
        onDismiss={() => setOptionPicker(null)}
      />
      <OptionPickerSheet
        visible={optionPicker === "ackMode"}
        title={t("compose.ackMode")}
        cancelLabel={t("common:actions.cancel")}
        options={POS_MESSAGE_ACK_MODE_OPTIONS.map((value) => ({ value, label: t(`ackModeOption.${value}`) }))}
        selectedValue={form.ackMode}
        onSelect={(value) => {
          setOptionPicker(null);
          update({ ackMode: value as PosMessageAckMode });
        }}
        onDismiss={() => setOptionPicker(null)}
      />
    </SafeAreaView>
  );
}

/**
 * 离开守卫：写了字或选了图以后，返回键 / 侧滑 / 底部导航离开都先问一次；发送成功后的跳转不问。
 * 写法照 device-agent/enroll-screen.tsx：先解除拦截，等拦截真的解除了再在 effect 里继续离开，
 * 并显式写回 source（SDK 58 会给没有 source 的动作补上本页的 key，发给外层栈的动作就会静默失效）。
 */
function useComposeLeaveGuard(dirty: boolean, t: PosMessageTranslate) {
  const navigation = useNavigation();
  // 登出、换账号时页面必须能被移走，不拦。
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const [released, setReleased] = useState(false);
  const guarded = isAuthenticated && dirty && !released;
  const pendingActionRef = useRef<NavigationAction | null>(null);
  const pendingRunRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (guarded) return;
    const action = pendingActionRef.current;
    if (action) {
      pendingActionRef.current = null;
      navigation.dispatch({ ...action, source: action.source });
      return;
    }
    const run = pendingRunRef.current;
    if (run) {
      pendingRunRef.current = null;
      run();
    }
  }, [guarded, navigation]);

  usePreventRemove(guarded, ({ data }) => {
    Alert.alert(t("compose.leaveTitle"), t("compose.leaveContent"), [
      { text: t("compose.leaveStay"), style: "cancel" },
      {
        text: t("compose.leaveConfirm"),
        style: "destructive",
        onPress: () => {
          pendingActionRef.current = data.action;
          setReleased(true);
        },
      },
    ]);
  });

  /** 发送成功后的离开：拦截还在就先解除，等解除后再执行 run。 */
  const leaveWith = (run: () => void) => {
    if (!guarded) {
      run();
      return;
    }
    pendingRunRef.current = run;
    setReleased(true);
  };
  return { leaveWith };
}

function OptionRow({ label, value, disabled, onPress }: { label: string; value: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label} ${value}`}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, styles.rowBorder, pressed && styles.pressed]}
    >
      <Text style={styles.rowLabel}>{label}</Text>
      <View style={styles.rowValue}>
        <Text style={styles.rowValueText} numberOfLines={1}>{value}</Text>
        <Icon source="chevron-right" size={20} color={HB_COLORS.textSecondary} />
      </View>
    </Pressable>
  );
}

function DeviceRow({
  device,
  now,
  t,
  first,
  selectable,
  checked,
  disabled,
  onToggle,
}: {
  device: PosMessageDevice;
  now: Date;
  t: PosMessageTranslate;
  first: boolean;
  /** 「指定设备」时每行前面有勾选框；「全店收银设备」时只是列出来看。 */
  selectable: boolean;
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  const view = describePosMessageDeviceRow(device, now);
  const subtitle = view.subtitle.map((part) => resolvePosMessageText(t, part)).join(" · ");
  const tag = renderPosMessageText(t, view.tag.text);
  const content = (
    <>
      {selectable ? (
        <Icon
          source={checked ? "checkbox-marked" : "checkbox-blank-outline"}
          size={24}
          color={checked ? HB_COLORS.brand : HB_COLORS.textSecondary}
        />
      ) : null}
      <View style={styles.deviceIcon}>
        <Icon source={getPosMessageDeviceIcon(device.deviceSystem)} size={19} color={HB_COLORS.textSecondary} />
      </View>
      <View style={styles.deviceText}>
        <Text style={styles.deviceCode} numberOfLines={1}>{device.deviceCode}</Text>
        <Text style={styles.deviceSub} numberOfLines={2}>{subtitle}</Text>
      </View>
      <StatusTag tone={view.tag.tone} label={tag} />
    </>
  );
  const rowStyle = [styles.device, !first && styles.rowBorder];
  if (!selectable) {
    return <View style={rowStyle} accessible accessibilityLabel={`${device.deviceCode} ${subtitle} ${tag}`}>{content}</View>;
  }
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      accessibilityLabel={`${device.deviceCode} ${subtitle} ${tag}`}
      disabled={disabled}
      onPress={onToggle}
      style={({ pressed }) => [...rowStyle, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  fill: { flex: 1 },
  fieldError: { borderColor: HB_COLORS.danger },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: HB_SPACING.sm, minHeight: 48 },
  rowBorder: { borderTopWidth: 1, borderTopColor: HB_COLORS.outlineMuted },
  rowText: { flex: 1, minWidth: 0, paddingVertical: HB_SPACING.xs },
  rowLabel: { fontSize: 15, lineHeight: 21, color: HB_COLORS.textPrimary },
  rowHint: { marginTop: 1, fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  rowValue: { flexShrink: 1, flexDirection: "row", alignItems: "center", gap: 4 },
  rowValueText: { flexShrink: 1, fontSize: 15, lineHeight: 21, color: HB_COLORS.textSecondary },
  rowValueStrong: { fontWeight: "600", color: HB_COLORS.textPrimary },
  options: { paddingHorizontal: HB_SPACING.md },
  segment: {
    flexDirection: "row",
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    overflow: "hidden",
    backgroundColor: HB_COLORS.white,
  },
  segmentItem: { flex: 1, minHeight: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
  segmentDivider: { borderLeftWidth: 1, borderLeftColor: HB_COLORS.outline },
  segmentSelected: { backgroundColor: "#EAF2FF" },
  segmentText: { fontSize: 14, lineHeight: 20, color: HB_COLORS.textPrimary },
  segmentTextSelected: { color: HB_COLORS.action, fontWeight: "700" },
  inlineState: { gap: HB_SPACING.xs },
  device: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 52, paddingVertical: 7 },
  deviceIcon: {
    width: 34,
    height: 34,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.surfaceMuted,
    alignItems: "center",
    justifyContent: "center",
  },
  deviceText: { flex: 1, minWidth: 0 },
  deviceCode: {
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    fontSize: 14.5,
    lineHeight: 20,
    fontWeight: "600",
    color: HB_COLORS.textPrimary,
  },
  deviceSub: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  body: {
    minHeight: 96,
    paddingHorizontal: HB_SPACING.sm,
    paddingTop: 10,
    paddingBottom: 10,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
    fontSize: 15,
    lineHeight: 22,
    color: HB_COLORS.textPrimary,
    textAlignVertical: "top",
  },
  bodyFoot: { flexDirection: "row", justifyContent: "space-between", gap: HB_SPACING.xs },
  bodyHint: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 17, color: HB_COLORS.textSecondary },
  bodyCount: { fontSize: 12, lineHeight: 17, color: HB_COLORS.textSecondary, fontVariant: ["tabular-nums"] },
});
