// 设备管家 · 开通新平板：填写（门店 / 有效期 / 备注）→ 生成开通码 → 同一页换成结果。
// 结果按两种扫码方式分页签（网页弹窗里上下两个二维码，手机一屏放不下两个）：
//   全新 / 恢复出厂的平板：开机欢迎页扫的大码（服务器没放管家安装包时没有这一页签）；
//   已装好管家的平板：只含开通码的小码 + 5 位一组的明文，可复制、可分享（只分享文字）。
// 明文开通码只放在本页组件状态里：不进查询缓存、不存本机，离开页面就丢；所以返回 / 侧滑先确认，点「完成」直接走。
// 规则与网页端 EnrollmentTokenModal 一致，接口同为 POST device-agent/admin/enrollment-tokens（DeviceRegistration.Manage）。
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  TextInput as NativeTextInput,
  useWindowDimensions,
  View,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import { useNavigation, useRouter } from "expo-router";
// SDK 54：usePreventRemove 从 @react-navigation/native 引入（与本线 policy-shell.tsx 一致）。
import { usePreventRemove, type NavigationAction } from "@react-navigation/native";
import { Icon, Text } from "react-native-paper";
import QRCode from "react-native-qrcode-svg";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusTag } from "@/components/device-management/primitives";
import { BusinessSheet } from "@/components/ui/BusinessSheet";
import { useAppTranslation } from "@/shared/i18n/use-app-translation";
import { HB_COLORS, HB_RADIUS, HB_SPACING } from "@/shared/theme/tokens";
import { useAuthStore } from "@/store/auth-store";
import { createDeviceAgentEnrollmentToken } from "./api";
import {
  buildDeviceAgentEnrollRequest,
  buildDeviceAgentEnrollShareMessage,
  DEVICE_AGENT_ENROLL_NOTE_MAX,
  DEVICE_AGENT_ENROLL_VALIDITY_MINUTES,
  EMPTY_DEVICE_AGENT_ENROLL_FORM,
  filterDeviceAgentEnrollStores,
  formatDeviceAgentEnrollExpiry,
  formatDeviceAgentEnrollStore,
  isDeviceAgentEnrollmentExpired,
  listDeviceAgentEnrollModes,
  type DeviceAgentEnrollForm,
  type DeviceAgentEnrollFormError,
  type DeviceAgentEnrollMode,
} from "./enroll-logic";
import { useDeviceAgentAccess, useMinuteClock } from "./hooks";
import { resolveDeviceAgentErrorKey } from "./logic";
import { useDeviceAgentStores } from "./policy-hooks";
import { DEVICE_AGENT_ROUTES } from "./routes";
import { useDeviceAgentScreenAwake } from "./screen-awake";
import type { DeviceAgentEnrollmentToken } from "./types";
import { ActionButton, DeviceAgentBanner, DeviceAgentHeader, DeviceAgentMessage, HintText, deviceAgentStyles } from "./ui";

type Translate = ReturnType<typeof useAppTranslation>["t"];

// 生成时可能遇到的错误码（与网页端弹窗同一组）；其余回退到通用失败，不把服务端原文透传到界面。
const ENROLL_ERROR_KEYS: Record<string, string> = {
  DEVICE_AGENT_INVALID_REQUEST: "deviceAgent:errors.DEVICE_AGENT_INVALID_REQUEST",
  DEVICE_AGENT_STORE_NOT_FOUND: "deviceAgent:errors.DEVICE_AGENT_STORE_NOT_FOUND",
};

// 大码内容约 600 字节、85 个点宽：在 390 宽的手机上铺到约 300，每个点约 3.5pt，平板相机才认得出。
const PROVISION_QR_MAX = 320;
const CODE_QR_SIZE = 176;

interface CreatedEnrollment {
  token: DeviceAgentEnrollmentToken;
  /** 生成时用的设置：到期后「按同样设置再生成」用。 */
  form: DeviceAgentEnrollForm;
}

export function DeviceAgentEnrollScreen() {
  const router = useRouter();
  const { t } = useAppTranslation(["deviceAgent", "common"]);
  const access = useDeviceAgentAccess();
  const storesQuery = useDeviceAgentStores(access.canCreateEnrollmentToken);
  const now = useMinuteClock();

  const [form, setForm] = useState<DeviceAgentEnrollForm>(EMPTY_DEVICE_AGENT_ENROLL_FORM);
  const [formError, setFormError] = useState<DeviceAgentEnrollFormError | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<CreatedEnrollment | null>(null);
  const [storeSheetOpen, setStoreSheetOpen] = useState(false);
  // 页面卸载后才回来的结果不再写进状态（明文随之丢弃）。开发模式下 effect 会先卸再装一次，所以装上时要重新置 true。
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const stores = useMemo(() => storesQuery.data ?? [], [storesQuery.data]);
  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(DEVICE_AGENT_ROUTES.home);
  };

  const { leave } = useEnrollLeaveGuard(created, t, goBack);
  useDeviceAgentScreenAwake(Boolean(created));

  const generate = async (source: DeviceAgentEnrollForm) => {
    const built = buildDeviceAgentEnrollRequest(source);
    if (built.error) {
      setFormError(built.error);
      return;
    }
    setFormError(null);
    setSubmitError(null);
    setSubmitting(true);
    try {
      const token = await createDeviceAgentEnrollmentToken(built.request);
      if (!mountedRef.current) return;
      setCreated({ token, form: source });
    } catch (error) {
      if (!mountedRef.current) return;
      setSubmitError(t(resolveDeviceAgentErrorKey(error, "deviceAgent:enroll.failed", ENROLL_ERROR_KEYS)));
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  if (!access.canCreateEnrollmentToken) {
    return (
      <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right"]}>
        <DeviceAgentHeader title={t("enroll.title")} onBack={goBack} />
        <DeviceAgentMessage text={t("enroll.notAllowed")} />
      </SafeAreaView>
    );
  }

  if (created) {
    return (
      <EnrollResult
        // 换了新码（到期后再生成）就整块重来：页签回到第一个，「已复制」也清掉。
        key={created.token.token}
        created={created}
        stores={stores}
        now={now}
        t={t}
        regenerating={submitting}
        regenerateError={submitError}
        onRegenerate={() => void generate(created.form)}
        onBack={goBack}
        onDone={leave}
      />
    );
  }

  return (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right"]}>
      <DeviceAgentHeader title={t("enroll.title")} subtitle={t("enroll.subtitle")} onBack={goBack} />
      <EnrollForm
        form={form}
        stores={stores}
        t={t}
        formError={formError}
        submitError={submitError}
        submitting={submitting}
        onChange={(next) => {
          setForm(next);
          if (formError === "storeRequired" && next.storeCode) setFormError(null);
        }}
        onPickStore={() => setStoreSheetOpen(true)}
        onSubmit={() => void generate(form)}
      />
      <StoreSheet
        visible={storeSheetOpen}
        stores={stores}
        loading={storesQuery.isLoading}
        failed={storesQuery.isError && !storesQuery.data}
        selected={form.storeCode}
        t={t}
        onRetry={() => void storesQuery.refetch()}
        onSelect={(storeCode) => {
          setStoreSheetOpen(false);
          setForm((current) => ({ ...current, storeCode }));
          setFormError(null);
        }}
        onDismiss={() => setStoreSheetOpen(false)}
      />
    </SafeAreaView>
  );
}

/**
 * 离开守卫：有结果时，返回键 / 侧滑 / 底部导航离开都先问一次（明文离开就看不到了）；
 * 「完成」是明确的离开，不再问。写法照 policy-shell.tsx：先解除拦截，等拦截真的解除了再在 effect 里继续离开，
 * 并显式写回 source（SDK 58 会给没有 source 的动作补上本页的 key，发给外层栈的动作就会静默失效）。
 */
function useEnrollLeaveGuard(created: CreatedEnrollment | null, t: Translate, goBack: () => void) {
  const navigation = useNavigation();
  // 登出、换账号时页面必须能被移走，不拦。
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const [released, setReleased] = useState(false);
  const guarded = isAuthenticated && Boolean(created) && !released;
  const pendingActionRef = useRef<NavigationAction | null>(null);
  const pendingDoneRef = useRef(false);

  useEffect(() => {
    if (guarded) return;
    const action = pendingActionRef.current;
    if (action) {
      pendingActionRef.current = null;
      navigation.dispatch({ ...action, source: action.source });
      return;
    }
    if (pendingDoneRef.current) {
      pendingDoneRef.current = false;
      goBack();
    }
  }, [guarded, navigation, goBack]);

  usePreventRemove(guarded, ({ data }) => {
    Alert.alert(
      t("enroll.leaveTitle"),
      t("enroll.leaveContent", { time: formatDeviceAgentEnrollExpiry(created?.token.expiresAtUtc) }),
      [
        { text: t("enroll.leaveStay"), style: "cancel" },
        {
          text: t("enroll.leaveConfirm"),
          style: "destructive",
          onPress: () => {
            pendingActionRef.current = data.action;
            setReleased(true);
          },
        },
      ],
    );
  });

  const leave = () => {
    pendingDoneRef.current = true;
    if (!guarded) {
      pendingDoneRef.current = false;
      goBack();
      return;
    }
    setReleased(true);
  };
  return { leave };
}

// ───────────────────────── 填写 ─────────────────────────

function EnrollForm({
  form,
  stores,
  t,
  formError,
  submitError,
  submitting,
  onChange,
  onPickStore,
  onSubmit,
}: {
  form: DeviceAgentEnrollForm;
  stores: readonly { storeCode: string; storeName?: string | null }[];
  t: Translate;
  formError: DeviceAgentEnrollFormError | null;
  submitError: string | null;
  submitting: boolean;
  onChange: (form: DeviceAgentEnrollForm) => void;
  onPickStore: () => void;
  onSubmit: () => void;
}) {
  const insets = useSafeAreaInsets();
  const storeLabel = form.storeCode ? formatDeviceAgentEnrollStore(form.storeCode, stores) : null;
  // 备注框在卡片下半部：键盘弹起后可视区只剩上面一截，聚焦时把它滚到顶部（等键盘动画走完再滚）。
  const scrollRef = useRef<ScrollView>(null);
  const cardY = useRef(0);
  const noteY = useRef(0);
  const revealNote = () => {
    setTimeout(() => {
      scrollRef.current?.scrollTo({ y: Math.max(0, cardY.current + noteY.current - HB_SPACING.sm), animated: true });
    }, 300);
  };
  return (
    // 填备注时键盘会盖住底部「生成开通码」：iOS 整块随键盘上移（安卓窗口本身会缩，不用处理）。
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView ref={scrollRef} contentContainerStyle={deviceAgentStyles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={styles.card} onLayout={(event) => { cardY.current = event.nativeEvent.layout.y; }}>
          <Text style={styles.label}>
            {t("enroll.store")} <Text style={styles.required}>*</Text>
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t("enroll.store")}，${storeLabel ?? t("enroll.storePlaceholder")}`}
            onPress={onPickStore}
            disabled={submitting}
            style={({ pressed }) => [styles.picker, formError === "storeRequired" && styles.fieldError, pressed && styles.pressed]}
          >
            <Icon source="storefront-outline" size={18} color={storeLabel ? HB_COLORS.textPrimary : HB_COLORS.textSecondary} />
            <Text style={[styles.pickerText, !storeLabel && styles.placeholder]} numberOfLines={1}>
              {storeLabel ?? t("enroll.storePlaceholder")}
            </Text>
            <Icon source="menu-down" size={22} color={HB_COLORS.textSecondary} />
          </Pressable>
          {formError === "storeRequired" ? <HintText tone="danger">{t("enroll.storeRequired")}</HintText> : null}

          <Text style={[styles.label, styles.labelGap]}>{t("enroll.validity")}</Text>
          <View style={styles.segment} accessibilityRole="radiogroup">
            {DEVICE_AGENT_ENROLL_VALIDITY_MINUTES.map((minutes, index) => {
              const selected = form.validMinutes === minutes;
              return (
                <Pressable
                  key={minutes}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected, disabled: submitting }}
                  disabled={submitting}
                  onPress={() => onChange({ ...form, validMinutes: minutes })}
                  style={({ pressed }) => [styles.segmentItem, index > 0 && styles.segmentDivider, selected && styles.segmentSelected, pressed && styles.pressed]}
                >
                  <Text style={[styles.segmentText, selected && styles.segmentTextSelected]} numberOfLines={1}>
                    {t(`enroll.validityOptions.${minutes}`)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <HintText>{t("enroll.validityHint")}</HintText>

          <Text style={[styles.label, styles.labelGap]} onLayout={(event) => { noteY.current = event.nativeEvent.layout.y; }}>
            {t("enroll.note")}
          </Text>
          <NativeTextInput
            value={form.note}
            onChangeText={(note) => onChange({ ...form, note })}
            onFocus={revealNote}
            placeholder={t("enroll.notePlaceholder")}
            placeholderTextColor={HB_COLORS.textSecondary}
            maxLength={DEVICE_AGENT_ENROLL_NOTE_MAX}
            multiline
            editable={!submitting}
            accessibilityLabel={t("enroll.note")}
            style={[styles.note, formError === "noteTooLong" && styles.fieldError]}
          />
          <Text style={styles.counter}>{`${form.note.length}/${DEVICE_AGENT_ENROLL_NOTE_MAX}`}</Text>
          {formError === "noteTooLong" ? <HintText tone="danger">{t("enroll.noteTooLong")}</HintText> : null}
        </View>

        <View style={styles.next}>
          <Text style={styles.nextTitle}>{t("enroll.nextTitle")}</Text>
          <View style={styles.nextRow}>
            <Icon source="cellphone-arrow-down" size={20} color={HB_COLORS.action} />
            <Text style={styles.nextText}>{t("enroll.nextProvision")}</Text>
          </View>
          <View style={styles.nextRow}>
            <Icon source="qrcode-scan" size={20} color={HB_COLORS.action} />
            <Text style={styles.nextText}>{t("enroll.nextCode")}</Text>
          </View>
        </View>
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, HB_SPACING.sm) }]}>
        {submitError ? <DeviceAgentBanner tone="danger" title={submitError} lines={[t("enroll.failedHint")]} /> : null}
        <ActionButton
          label={submitting ? t("enroll.creating") : t("enroll.create")}
          icon="qrcode"
          variant="primary"
          loading={submitting}
          disabled={!form.storeCode}
          onPress={onSubmit}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

function StoreSheet({
  visible,
  stores,
  loading,
  failed,
  selected,
  t,
  onRetry,
  onSelect,
  onDismiss,
}: {
  visible: boolean;
  stores: readonly { storeCode: string; storeName?: string | null }[];
  loading: boolean;
  failed: boolean;
  selected: string | null;
  t: Translate;
  onRetry: () => void;
  onSelect: (storeCode: string) => void;
  onDismiss: () => void;
}) {
  const [keyword, setKeyword] = useState("");
  const matched = useMemo(() => filterDeviceAgentEnrollStores(stores, keyword), [stores, keyword]);
  return (
    <BusinessSheet visible={visible} title={t("enroll.storeSheetTitle")} onDismiss={onDismiss}>
      <View style={styles.search}>
        <Icon source="magnify" size={18} color={HB_COLORS.textSecondary} />
        <NativeTextInput
          value={keyword}
          onChangeText={setKeyword}
          placeholder={t("enroll.storeSearch")}
          placeholderTextColor={HB_COLORS.textSecondary}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          accessibilityLabel={t("enroll.storeSearch")}
          style={styles.searchInput}
        />
      </View>
      {failed ? (
        <View style={styles.sheetState}>
          <HintText tone="warn">{t("enroll.storesFailed")}</HintText>
          <ActionButton label={t("common:actions.refresh")} icon="refresh" onPress={onRetry} />
        </View>
      ) : loading ? (
        <HintText>{t("enroll.storesLoading")}</HintText>
      ) : matched.length === 0 ? (
        <Text style={styles.empty}>{t("enroll.storeNoResult")}</Text>
      ) : (
        <View accessibilityRole="radiogroup">
          {matched.map((store) => {
            const isSelected = store.storeCode === selected;
            return (
              <Pressable
                key={store.storeCode}
                accessibilityRole="radio"
                accessibilityState={{ checked: isSelected }}
                accessibilityLabel={`${store.storeName || store.storeCode} ${store.storeCode}`}
                onPress={() => onSelect(store.storeCode)}
                style={({ pressed }) => [styles.storeRow, pressed && styles.pressed]}
              >
                <Icon
                  source={isSelected ? "radiobox-marked" : "radiobox-blank"}
                  size={20}
                  color={isSelected ? HB_COLORS.action : HB_COLORS.textSecondary}
                />
                <Text style={[styles.storeName, isSelected && styles.storeNameSelected]} numberOfLines={1}>
                  {store.storeName || store.storeCode}
                </Text>
                <Text style={styles.storeCode}>{store.storeCode}</Text>
              </Pressable>
            );
          })}
        </View>
      )}
    </BusinessSheet>
  );
}

// ───────────────────────── 结果 ─────────────────────────

function EnrollResult({
  created,
  stores,
  now,
  t,
  regenerating,
  regenerateError,
  onRegenerate,
  onBack,
  onDone,
}: {
  created: CreatedEnrollment;
  stores: readonly { storeCode: string; storeName?: string | null }[];
  now: number;
  t: Translate;
  regenerating: boolean;
  regenerateError: string | null;
  onRegenerate: () => void;
  onBack: () => void;
  onDone: () => void;
}) {
  const { token, form } = created;
  const modes = listDeviceAgentEnrollModes(token);
  const [mode, setMode] = useState<DeviceAgentEnrollMode>(modes[0]);
  // 重新生成后可能少了大码（服务器刚撤了安装包）：当前页签不在了就回到第一个。
  const activeMode = modes.includes(mode) ? mode : modes[0];
  const [copied, setCopied] = useState(false);

  const storeLabel = formatDeviceAgentEnrollStore(token.storeCode || form.storeCode || "", stores);
  const note = form.note.trim();
  const expired = isDeviceAgentEnrollmentExpired(token.expiresAtUtc, now);
  const expiresText = formatDeviceAgentEnrollExpiry(token.expiresAtUtc);

  const copy = async () => {
    await Clipboard.setStringAsync(token.token);
    setCopied(true);
  };
  const share = () => {
    // 只分享文字（开通码 + 门店 + 失效时间 + 手填步骤）；用户取消分享不算错误。
    Share.share({ title: t("enroll.shareTitle"), message: buildDeviceAgentEnrollShareMessage(t, token, storeLabel) }).catch(() => undefined);
  };

  const expiredMask = expired ? (
    <View style={styles.expired}>
      <Icon source="timer-sand-complete" size={34} color={HB_COLORS.danger} />
      <Text style={styles.expiredTitle}>{t("enroll.expiredTitle")}</Text>
      <Text style={styles.expiredText}>{t("enroll.expiredHint", { time: expiresText })}</Text>
      <ActionButton label={t("enroll.regenerate")} icon="refresh" variant="primary" loading={regenerating} onPress={onRegenerate} />
    </View>
  ) : null;
  const validity = (
    <View style={styles.tags}>
      {expired ? (
        <StatusTag tone="danger" label={t("enroll.expiredTag")} icon="timer-sand-complete" />
      ) : (
        <StatusTag tone="info" label={t("enroll.validUntil", { time: expiresText })} icon="timer-sand" />
      )}
      <StatusTag tone="muted" label={t("enroll.oneTime")} />
    </View>
  );

  return (
    <SafeAreaView style={deviceAgentStyles.screen} edges={["top", "left", "right"]}>
      <DeviceAgentHeader
        title={t("enroll.createdTitle")}
        subtitle={note ? `${storeLabel} · ${note}` : storeLabel}
        onBack={onBack}
        right={(
          <Pressable accessibilityRole="button" onPress={onDone} hitSlop={8} style={({ pressed }) => [styles.done, pressed && styles.pressed]}>
            <Text style={styles.doneText}>{t("enroll.done")}</Text>
          </Pressable>
        )}
      />
      <ScrollView contentContainerStyle={deviceAgentStyles.scrollContent}>
        {regenerateError ? <DeviceAgentBanner tone="danger" title={regenerateError} /> : null}
        {modes.length > 1 ? (
          <View style={styles.segment} accessibilityRole="tablist">
            {modes.map((item, index) => {
              const selected = item === activeMode;
              return (
                <Pressable
                  key={item}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  onPress={() => setMode(item)}
                  style={({ pressed }) => [styles.segmentItem, index > 0 && styles.segmentDivider, selected && styles.segmentSelected, pressed && styles.pressed]}
                >
                  <Text style={[styles.segmentText, selected && styles.segmentTextSelected]} numberOfLines={1}>
                    {t(`enroll.modes.${item}`)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : (
          <DeviceAgentBanner tone="info" title={t("enroll.noProvisionTitle")} lines={[t("enroll.noProvisionContent")]} />
        )}

        {activeMode === "provision" && token.provisioningQrPayload ? (
          <>
            <View style={[styles.card, styles.qrCard]}>
              <ProvisionQr value={token.provisioningQrPayload} label={t("enroll.provisionQrLabel")} />
              {validity}
              {expiredMask}
            </View>
            <Steps
              title={t("enroll.onTablet")}
              steps={[t("enroll.provisionStep1"), t("enroll.provisionStep2"), t("enroll.provisionStep3", { store: storeLabel })]}
            />
            {expired ? null : (
              <View style={styles.awake}>
                <Icon source="brightness-6" size={15} color={HB_COLORS.textSecondary} />
                <Text style={styles.awakeText}>{t("enroll.awakeHint")}</Text>
              </View>
            )}
          </>
        ) : (
          <>
            <View style={[styles.card, styles.qrCard]}>
              <View accessible accessibilityRole="image" accessibilityLabel={t("enroll.codeQrLabel")}>
                <QRCode value={token.token} size={CODE_QR_SIZE} ecl="M" backgroundColor="#FFFFFF" color="#000000" />
              </View>
              <Text
                style={styles.token}
                selectable
                accessibilityLabel={token.token.replace(/-/g, "").split("").join(" ")}
              >
                {token.token}
              </Text>
              <View style={deviceAgentStyles.buttonRow}>
                <View style={deviceAgentStyles.buttonCell}>
                  <ActionButton
                    label={copied ? t("enroll.copied") : t("enroll.copy")}
                    icon={copied ? "check" : "content-copy"}
                    disabled={expired}
                    onPress={() => void copy()}
                  />
                </View>
                <View style={deviceAgentStyles.buttonCell}>
                  <ActionButton label={t("enroll.share")} icon="share-variant-outline" disabled={expired} onPress={share} />
                </View>
              </View>
              {validity}
              {expiredMask}
            </View>
            <Steps title={t("enroll.onTablet")} steps={[t("enroll.codeStep1"), t("enroll.codeStep2")]} />
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

/** 开机向导的大码：按屏幕宽度铺开（最多 320），纠错取 L 让每个点更大（与网页端一致）。 */
function ProvisionQr({ value, label }: { value: string; label: string }) {
  const { width } = useWindowDimensions();
  // 页面左右各 12、卡片左右各 14 的内边距加边框。
  const size = Math.max(200, Math.min(PROVISION_QR_MAX, Math.floor(width - 2 * HB_SPACING.sm - 2 * 14 - 2)));
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label}>
      <QRCode value={value} size={size} ecl="L" backgroundColor="#FFFFFF" color="#000000" />
    </View>
  );
}

function Steps({ title, steps }: { title: string; steps: string[] }) {
  return (
    <View style={[styles.card, styles.steps]}>
      <Text style={styles.stepsTitle}>{title}</Text>
      {steps.map((step, index) => (
        <View key={step} style={styles.step}>
          <Text style={styles.stepIndex}>{index + 1}</Text>
          <Text style={styles.stepText}>{step}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.72 },
  fill: { flex: 1 },
  card: {
    padding: HB_SPACING.md,
    gap: HB_SPACING.xs,
    backgroundColor: HB_COLORS.white,
    borderWidth: 1,
    borderColor: HB_COLORS.outlineMuted,
    borderRadius: HB_RADIUS.surface,
  },
  label: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: HB_COLORS.textSecondary },
  labelGap: { marginTop: HB_SPACING.xs },
  required: { color: HB_COLORS.danger },
  picker: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    minHeight: 46,
    paddingLeft: HB_SPACING.sm,
    paddingRight: HB_SPACING.xs,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
  },
  pickerText: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 20, color: HB_COLORS.textPrimary },
  placeholder: { color: HB_COLORS.textSecondary },
  fieldError: { borderColor: HB_COLORS.danger },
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
  note: {
    minHeight: 68,
    paddingHorizontal: HB_SPACING.sm,
    paddingTop: 10,
    paddingBottom: 10,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
    backgroundColor: HB_COLORS.white,
    fontSize: 15,
    lineHeight: 21,
    color: HB_COLORS.textPrimary,
    textAlignVertical: "top",
  },
  counter: { alignSelf: "flex-end", fontSize: 12, lineHeight: 16, color: HB_COLORS.textSecondary },
  next: { gap: HB_SPACING.xs, padding: 14, borderRadius: HB_RADIUS.surface, backgroundColor: HB_COLORS.surfaceMuted },
  nextTitle: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: HB_COLORS.textSecondary },
  nextRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  nextText: { flex: 1, minWidth: 0, fontSize: 13.5, lineHeight: 20, color: HB_COLORS.textPrimary },
  bar: {
    gap: HB_SPACING.xs,
    paddingTop: 10,
    paddingHorizontal: 14,
    backgroundColor: HB_COLORS.white,
    borderTopWidth: 1,
    borderTopColor: HB_COLORS.outlineMuted,
  },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: HB_SPACING.xs,
    height: 42,
    paddingHorizontal: HB_SPACING.sm,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    borderRadius: HB_RADIUS.control,
  },
  searchInput: { flex: 1, height: 42, paddingVertical: 0, fontSize: 15, color: HB_COLORS.textPrimary },
  sheetState: { gap: HB_SPACING.xs },
  empty: { paddingVertical: HB_SPACING.lg, textAlign: "center", fontSize: 14, color: HB_COLORS.textSecondary },
  storeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 50,
    borderBottomWidth: 1,
    borderBottomColor: HB_COLORS.outlineMuted,
  },
  storeName: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 20, color: HB_COLORS.textPrimary },
  storeNameSelected: { color: HB_COLORS.action, fontWeight: "700" },
  storeCode: { fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
  done: { minHeight: 40, justifyContent: "center", paddingHorizontal: HB_SPACING.sm },
  doneText: { fontSize: 16, lineHeight: 22, fontWeight: "600", color: HB_COLORS.action },
  qrCard: { alignItems: "center", gap: HB_SPACING.sm, paddingHorizontal: 14, paddingTop: HB_SPACING.md, paddingBottom: 14 },
  tags: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 6 },
  token: {
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
    fontSize: 22,
    lineHeight: 28,
    fontWeight: "700",
    letterSpacing: 0.5,
    color: HB_COLORS.textPrimary,
    textAlign: "center",
  },
  expired: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    gap: HB_SPACING.xs,
    padding: HB_SPACING.lg,
    borderRadius: HB_RADIUS.surface,
    backgroundColor: "rgba(255,255,255,0.92)",
  },
  expiredTitle: { fontSize: 18, lineHeight: 25, fontWeight: "700", color: HB_COLORS.textPrimary },
  expiredText: { fontSize: 13.5, lineHeight: 20, color: HB_COLORS.textSecondary, textAlign: "center" },
  steps: { paddingVertical: HB_SPACING.sm, paddingHorizontal: 14, gap: 9 },
  stepsTitle: { fontSize: 13, lineHeight: 18, fontWeight: "700", color: HB_COLORS.textPrimary },
  step: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  stepIndex: {
    width: 22,
    height: 22,
    borderRadius: 11,
    overflow: "hidden",
    backgroundColor: "#EAF2FF",
    color: HB_COLORS.action,
    fontSize: 12.5,
    lineHeight: 22,
    fontWeight: "700",
    textAlign: "center",
  },
  stepText: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 21, color: HB_COLORS.textPrimary },
  awake: { flexDirection: "row", alignItems: "flex-start", gap: 6, paddingHorizontal: 4 },
  awakeText: { flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 18, color: HB_COLORS.textSecondary },
});
