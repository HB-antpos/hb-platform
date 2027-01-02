// 录数量：扫码 → 认出商品 → 按数字 →「确定，下一个」→ 马上能扫下一个，不等网络。
// 这一页不显示系统里的库存数，也不从别的接口取它放在这里：先看到了，数的时候就会往那个数上靠。
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { IconButton, Menu, Snackbar, Text } from "react-native-paper";
import { useQueryClient } from "@tanstack/react-query";
import { useIsFocused, useLocalSearchParams, useRouter, type Href } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { PACK_COLORS, packStyles, ScanBar } from "@/modules/packing/components/pack-ui";
import { playScanFeedbackSound, preloadScanFeedbackSounds } from "@/modules/scanner/scan-sound";
import { useHidBarcodeScanner } from "@/modules/scanner/use-hid-barcode-scanner";
import { PickCameraSheet } from "@/modules/warehouse-picking/components/PickCameraSheet";
import { photoProblemLabel, timeLabel } from "../labels";
import { deletePhoto, pickPhotos } from "../photos";
import { storeInventoryKeys } from "../query-keys";
import { countReviewHref, firstParam, stocktakeHref } from "../routes";
import type { InventoryStore } from "../types";
import { InventoryFrame } from "../ui";
import { useLeaveGuard } from "../use-leave-guard";
import { ChooseChildCard, ChooseProductCard } from "./choose-cards";
import { CountCard, NumberBox, UnknownCard } from "./count-card";
import { entryOf, eraseDigit, pressDigit, startInput, type CountInput, type CountTarget } from "./count-input";
import { CountList, LineRow, type CountListActions } from "./count-list";
import { knownProducts, replay, rowKeyOf, slotOf, waitingCount, type DraftLine, type PendingEntry } from "./draft";
import { failureOf } from "./failures";
import { JustSubmitted } from "./just-submitted";
import { Keypad } from "./keypad";
import { slotName } from "./labels";
import { keepPhoto } from "./photo-files";
import type { CountState, StocktakeSession } from "./session";
import { SettleProblem } from "./settle-problem";
import { SyncNotice } from "./sync-notice";
import { useStocktakeText } from "./text";
import type { CountLookup, CountProduct } from "./types";
import { useSalesToday } from "./use-stocktake";
import { VoidCountSheet } from "./void-count-sheet";

/** 正在录别的商品时，下面只留最近几个对照。 */
const RECENT_LINES = 3;

/** 手上正在弄的：在录一个商品、记一个不认识的码、选是哪个，或者在处理服务器没收下的一条。 */
type Panel =
  | { kind: "count"; target: CountTarget; input: CountInput }
  | { kind: "unknown"; code: string; input: CountInput; photo: string | null }
  | { kind: "choose-child"; product: CountProduct; isCaseCode: boolean; recount?: boolean }
  | { kind: "choose-product"; code: string; products: CountProduct[]; isCaseCode: boolean }
  | { kind: "settle"; entry: PendingEntry };

/** 手上这个已经能存了：又扫到下一个码时先把它存下。 */
function isFilled(panel: Panel): boolean {
  return (panel.kind === "count" && panel.input.shelf !== "")
    || (panel.kind === "unknown" && (panel.input.shelf !== "" || panel.photo !== null));
}

export function CountEntry({ store, title, isSingle, count, session, ensureCount }: {
  store: InventoryStore;
  title: string;
  /** 单品盘点：录完一个直接去看差异 */
  isSingle: boolean;
  /** 单品盘点还没扫第一个码时没有 */
  count: CountState | undefined;
  session: StocktakeSession;
  /** 返回盘点单号；单品盘点第一次扫码时才开单，免得点进来看一眼就多出一张空单 */
  ensureCount: () => Promise<string>;
}) {
  const { t, tr, errorText } = useStocktakeText();
  const { storeCode, today } = store;
  const router = useRouter();
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ productCode?: string; setCodeId?: string; mode?: string; submitted?: string }>();
  const submitted = firstParam(params.submitted);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [text, setText] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [cameraVisible, setCameraVisible] = useState(false);
  const [menuVisible, setMenuVisible] = useState(false);
  const [voidVisible, setVoidVisible] = useState(false);
  const [working, setWorking] = useState(false);
  const [snackbar, setSnackbar] = useState("");
  const workingRef = useRef(false);
  // 人还在不在这一页：晚到的认码结果不能在别的页上响一声、弹一张卡片。
  const focusedRef = useRef(focused);
  useEffect(() => {
    focusedRef.current = focused;
    return () => {
      focusedRef.current = false;
    };
  }, [focused]);

  const sheet = count?.sheet ?? null;
  const entries = count?.draft.entries;
  const lines = useMemo(() => replay(sheet?.lines ?? [], entries ?? []), [entries, sheet]);
  const waiting = count ? waitingCount(count.draft) : 0;
  const isOffline = count?.failure?.kind === "offline";
  const target = panel?.kind === "count" ? panel.target : null;
  const targetLine = target ? lines.find((line) => line.key === rowKeyOf(target)) : undefined;
  const salesToday = useSalesToday(storeCode, isOffline ? undefined : target?.slot);
  // 扫下一个、去提交都会把手上这个存下，只有返回不会：先问一句，不让按好的数悄悄没了。
  const allowLeave = useLeaveGuard({
    dirty: panel !== null && isFilled(panel),
    busy: false,
    text: { title: t("count.leaveTitle"), message: t("count.leaveMessage"), stay: t("count.leaveStay") },
  });

  useEffect(() => {
    preloadScanFeedbackSounds();
  }, []);
  // 录过之后区域那页和首页的进度就旧了，离开时作废，回去会重新取。
  useEffect(() => () => void queryClient.invalidateQueries({ queryKey: storeInventoryKeys.overview(storeCode) }), [queryClient, storeCode]);

  /** 认码、存盘、拍照同一时间只做一件；没做成的把原因说出来。 */
  async function work<T>(task: () => Promise<T>): Promise<T | undefined> {
    if (workingRef.current) return undefined;
    workingRef.current = true;
    setWorking(true);
    try {
      return await task();
    } catch (error) {
      if (!focusedRef.current) return undefined;
      playScanFeedbackSound("error");
      // 单品盘点第一次扫码要先开单，断网开不了。
      setSnackbar(!count && failureOf(error).kind === "offline" ? t("areas.needOnline") : errorText(error));
      return undefined;
    } finally {
      workingRef.current = false;
      setWorking(false);
    }
  }

  // ---- 认码 ----

  const scan = (raw: string) => work(async () => {
    const code = raw.trim();
    if (!code) return;
    setText("");
    // 数字按好了又扫下一个：手上这个当作确定了。还没按数字的就换成新扫的。
    if (panel && isFilled(panel) && !(await keep(panel))) return;
    const found = await session.lookup(await ensureCount(), code);
    if (focusedRef.current) show(found, code);
  });

  function show(found: CountLookup | null, code: string) {
    switch (found?.status) {
      case "found": {
        const { product, setCodeId, isCaseCode } = found as CountLookup & { product: CountProduct };
        playScanFeedbackSound("found");
        openCard({ slot: slotOf(product, setCodeId ?? ""), product, isCaseCode });
        return;
      }
      case "choose-child":
        playScanFeedbackSound("multiple");
        setPanel({ kind: "choose-child", product: found.product as CountProduct, isCaseCode: found.isCaseCode });
        return;
      case "choose-product":
        playScanFeedbackSound("multiple");
        setPanel({ kind: "choose-product", code, products: found.candidates, isCaseCode: found.isCaseCode });
        return;
      case "not-found":
        playScanFeedbackSound("not_found");
        setPanel({ kind: "unknown", code, input: startInput(), photo: null });
        return;
      case "not-tracked":
        playScanFeedbackSound("blocked");
        setPanel(null);
        setSnackbar(t("count.notTracked"));
        return;
      default:
        // 连不上：先按条码记下数量，联网后由服务器认。
        playScanFeedbackSound("found");
        openCard({ code });
    }
  }

  function openCard(next: CountTarget, recount = false) {
    setPanel({ kind: "count", target: next, input: startInput(recount ? "set" : "add") });
  }

  /** 已经知道是哪个商品：点了列表里的一行，或者从核对页、商品页过来的。 */
  const openProduct = (productCode: string, setCodeId: string | undefined, recount: boolean) => work(async () => {
    const countGuid = await ensureCount();
    const product = knownProducts(session.getState().counts[countGuid]?.sheet ?? null).find((item) => item.productCode === productCode)
      ?? (await session.lookup(countGuid, productCode))?.product;
    if (!focusedRef.current) return;
    const recorded = lines.find(({ slot }) => slot?.productCode === productCode && slot.setCodeId === (setCodeId ?? ""))?.slot;
    if (product && product.children.length > 0 && !setCodeId) setPanel({ kind: "choose-child", product, isCaseCode: false, recount });
    else if (product) openCard({ slot: slotOf(product, setCodeId ?? ""), product }, recount);
    // 别人用另一台手机录的、这台又连不上：行上有名称货号，也能重数。
    else if (recorded) openCard({ slot: recorded }, recount);
  });

  const productCode = firstParam(params.productCode);
  const setCodeId = firstParam(params.setCodeId);
  const isRecount = firstParam(params.mode) === "set";
  const isReady = isSingle || count !== undefined;
  useEffect(() => {
    if (!productCode || !focused || !isReady || working) return;
    // 用过就清掉，不然从别的页回来又弹一次。
    router.setParams({ productCode: undefined, setCodeId: undefined, mode: undefined });
    void openProduct(productCode, setCodeId || undefined, isRecount);
  });

  // ---- 存 ----

  /** 存到手机上就算录好了，传上去是后台的事。没存下来的数字留在屏幕上。 */
  async function keep(current: Panel): Promise<boolean> {
    try {
      const countGuid = await ensureCount();
      if (current.kind === "count") {
        const entry = entryOf(current.target, targetLine, current.input);
        if (!entry) return false;
        await session.record(countGuid, entry);
      } else if (current.kind === "unknown") {
        const { code, photo, input } = current;
        // 照片留不下来也照样记：码和数量更要紧。
        const photoFile = photo ? await keepPhoto(photo).catch(() => undefined) : undefined;
        await session.addUnclaimed(countGuid, { code, quantity: input.shelf === "" ? undefined : Number(input.shelf), photoFile });
      }
      setPanel(null);
      return true;
    } catch {
      playScanFeedbackSound("error");
      setSnackbar(t("count.saveFailed"));
      return false;
    }
  }

  const saveAndNext = () => work(async () => {
    if (panel) await keep(panel);
  });

  /** 去核对。手上按好了数字、还没点确定的也算上。 */
  const goReview = () => work(async () => {
    if (panel && isFilled(panel) && !(await keep(panel))) return;
    router.push(countReviewHref(storeCode, await ensureCount()) as Href);
  });

  const takePhoto = () => work(async () => {
    const { uris: [photo], problem } = await pickPhotos("camera", 1);
    if (problem) setSnackbar(photoProblemLabel(problem, tr));
    if (!photo) return;
    setPanel((current) => {
      if (current?.kind !== "unknown") return current;
      if (current.photo) deletePhoto(current.photo);
      return { ...current, photo };
    });
  });

  // ---- 列表里的按钮 ----

  function remove(line: DraftLine) {
    const { slot } = line;
    if (!count || !slot) return;
    Alert.alert(t("count.removeTitle", { product: slotName(slot) }), t("count.removeMessage"), [
      { text: tr("common:actions.cancel"), style: "cancel" },
      {
        text: t("count.removeLine"),
        style: "destructive",
        onPress: () => void work(() => session.record(count.local.countGuid, { mode: "remove", quantity: 0, slot })),
      },
    ]);
  }

  const actions: CountListActions = {
    onPick: (slot) => void openProduct(slot.productCode, slot.setCodeId, false),
    onRecount: (line) => {
      if (line.slot) void openProduct(line.slot.productCode, line.slot.setCodeId, true);
      else openCard({ code: line.code }, true);
    },
    onRemove: remove,
    onSettle: (entry) => setPanel({ kind: "settle", entry }),
    onDiscard: (entryId) => {
      if (count) void work(() => session.discard(count.local.countGuid, entryId));
    },
  };

  const hid = useHidBarcodeScanner({
    enabled: focused && !inputFocused && !cameraVisible && !voidVisible,
    // 认码、存盘在途只暂停交付，不拆按键监听，不然连着扫的下一枪会丢前几位。
    paused: working,
    onScan: scan,
  });

  const input = panel && "input" in panel ? panel.input : null;
  const change = (next: CountInput) => setPanel((current) => (current && "input" in current ? { ...current, input: next } : current));
  const close = () => {
    if (panel?.kind === "unknown" && panel.photo) deletePhoto(panel.photo);
    setPanel(null);
  };
  /** 整张单不要了（作废了，或者服务器上已经没有这张）：手上按到一半的也不用再问。 */
  const dropCount = (countGuid: string) => {
    void session.forget(countGuid);
    allowLeave();
    router.dismissTo(stocktakeHref(storeCode) as Href);
  };
  const notice = count ? (
    <SyncNotice count={count} onRetry={() => void session.retry()} onForget={() => dropCount(count.local.countGuid)} />
  ) : null;

  return (
    <InventoryFrame
      fullScreen
      showBleScanner
      title={title}
      subtitle={waiting > 0
        ? t("waiting", { count: waiting })
        : count && t("count.progress", { count: lines.length, time: timeLabel(count.local.startedAt, today, tr) })}
      right={count ? (
        <>
          <Pressable accessibilityRole="button" onPress={() => void goReview()} hitSlop={4} style={styles.submit}>
            <Text style={styles.submitText}>{t("count.submit")}</Text>
          </Pressable>
          <Menu
            visible={menuVisible}
            onDismiss={() => setMenuVisible(false)}
            anchor={(
              <IconButton
                icon="dots-vertical"
                size={22}
                accessibilityLabel={t("count.more")}
                onPress={() => setMenuVisible(true)}
                style={styles.menu}
              />
            )}
          >
            <Menu.Item
              leadingIcon="delete-outline"
              title={t("count.void")}
              onPress={() => {
                setMenuVisible(false);
                setVoidVisible(true);
              }}
            />
          </Menu>
        </>
      ) : null}
    >
      <View style={styles.search}>
        <ScanBar
          value={text}
          onChangeText={setText}
          onSubmit={(value) => void scan(value)}
          placeholder={t("count.placeholder")}
          inputLabel={t("count.placeholder")}
          cameraLabel={tr("stocks.camera")}
          onCamera={() => setCameraVisible(true)}
          onFocus={() => {
            setInputFocused(true);
            hid.pauseHiddenInputFocus();
          }}
          onBlur={() => {
            setInputFocused(false);
            hid.resumeHiddenInputFocus();
          }}
          busy={working}
        />
      </View>

      {panel ? (
        <>
          {/* 换了商品就从头显示：刚在很长的子项列表里往下翻过，不然数字框不在屏幕里。 */}
          <ScrollView
            key={panel.kind === "count" ? rowKeyOf(panel.target) : panel.kind}
            style={packStyles.flex}
            contentContainerStyle={packStyles.body}
            keyboardShouldPersistTaps="handled"
          >
            {panel.kind === "count" ? (
              <CountCard target={panel.target} line={targetLine} input={panel.input} salesToday={salesToday} onChange={change} onClose={close} />
            ) : panel.kind === "unknown" ? (
              <UnknownCard
                code={panel.code}
                quantity={<NumberBox label={t("unknown.quantity")} value={panel.input.shelf} />}
                photo={panel.photo}
                onTakePhoto={() => void takePhoto()}
                onClose={close}
              />
            ) : panel.kind === "choose-child" ? (
              <ChooseChildCard
                product={panel.product}
                isCaseCode={panel.isCaseCode}
                lines={lines}
                onChoose={(slot) => openCard({ slot, product: panel.product, isCaseCode: panel.isCaseCode }, panel.recount)}
                onClose={close}
              />
            ) : panel.kind === "choose-product" ? (
              <ChooseProductCard
                code={panel.code}
                products={panel.products}
                onChoose={(product) => (product.children.length > 0
                  ? setPanel({ kind: "choose-child", product, isCaseCode: panel.isCaseCode })
                  : openCard({ slot: slotOf(product, ""), product, isCaseCode: panel.isCaseCode }))}
                onClose={close}
              />
            ) : count ? (
              <SettleProblem
                key={panel.entry.entryId}
                countGuid={count.local.countGuid}
                entry={panel.entry}
                lines={lines}
                session={session}
                onClose={close}
              />
            ) : null}
            {/* 提醒排在卡片下面：窄屏上数字框要和键盘同时看得到，不能被它挤下去。 */}
            {notice}
            {lines.length > 0 ? (
              <View>
                <Text style={styles.recentTitle}>{t("count.counted")}</Text>
                {lines.slice(0, RECENT_LINES).map((line) => <LineRow key={line.key} line={line} today={today} />)}
              </View>
            ) : null}
          </ScrollView>
          {input ? (
            <Keypad
              eraseLabel={t("count.erase")}
              confirmLabel={panel.kind === "unknown" ? t("unknown.save") : isSingle ? t("count.seeDifference") : t("count.next")}
              canConfirm={isFilled(panel)}
              onDigit={(digit) => change(pressDigit(input, digit))}
              onErase={() => change(eraseDigit(input))}
              onClear={() => change({ ...input, shelf: "" })}
              onConfirm={() => void (isSingle && panel.kind === "count" ? goReview() : saveAndNext())}
            />
          ) : null}
        </>
      ) : (
        <KeyboardAvoidingView style={packStyles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          {count ? (
            <CountList
              count={count}
              lines={lines}
              today={today}
              header={(
                <View style={styles.header}>
                  {notice}
                  {lines.length === 0 ? <Text style={packStyles.muted}>{isSingle ? t("count.firstHint") : t("count.areaHint")}</Text> : null}
                </View>
              )}
              actions={actions}
            />
          ) : (
            <ScrollView keyboardShouldPersistTaps="handled">
              {submitted ? <JustSubmitted store={store} countGuid={submitted} /> : null}
              <EmptyState title={t("count.firstHint")} />
            </ScrollView>
          )}
        </KeyboardAvoidingView>
      )}

      <PickCameraSheet
        visible={cameraVisible}
        title={tr("stocks.cameraTitle")}
        onDismiss={() => setCameraVisible(false)}
        onBarcode={(barcode) => void scan(barcode)}
      />
      {voidVisible && count ? (
        <VoidCountSheet
          count={{ countGuid: count.local.countGuid, status: "in-progress", lineCount: lines.length }}
          title={title}
          onClose={() => setVoidVisible(false)}
          onDone={() => dropCount(count.local.countGuid)}
        />
      ) : null}
      <Snackbar visible={Boolean(snackbar)} onDismiss={() => setSnackbar("")} duration={4000} wrapperStyle={input ? styles.aboveKeypad : undefined}>
        {snackbar}
      </Snackbar>
      {hid.textInputProps ? (
        <TextInput {...hid.textInputProps} style={packStyles.hiddenInput} accessible={false} importantForAccessibility="no-hide-descendants" />
      ) : null}
    </InventoryFrame>
  );
}

const styles = StyleSheet.create({
  submit: { minHeight: 44, justifyContent: "center", paddingHorizontal: 6 },
  submitText: { fontSize: 14, lineHeight: 20, fontWeight: "700", color: PACK_COLORS.action },
  menu: { width: 44, height: 44, margin: 0 },
  search: { paddingHorizontal: 12, paddingVertical: 10, backgroundColor: PACK_COLORS.white },
  header: { gap: 10, paddingHorizontal: 12, paddingTop: 10 },
  recentTitle: { marginBottom: 6, fontSize: 13, lineHeight: 18, fontWeight: "700", color: PACK_COLORS.textSecondary },
  aboveKeypad: { bottom: 214 },
});
