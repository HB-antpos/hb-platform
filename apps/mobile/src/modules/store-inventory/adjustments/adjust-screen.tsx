// 自用、损耗，其它入库、其它出库：扫商品 → 几件 → 为什么 → 提交，库存马上跟着变。要联网，不做离线。
import { useEffect, useRef, useState } from "react";
import { Alert, Keyboard, KeyboardAvoidingView, Platform, ScrollView, TextInput, View } from "react-native";
import { Button, Snackbar, Text } from "react-native-paper";
import { useQueryClient } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { EmptyState } from "@/components/ui/EmptyState";
import { registerPendingWorkCheck } from "@/modules/account-switch/pending-work";
import { packStyles, ScanBar, Segmented } from "@/modules/packing/components/pack-ui";
import { playScanFeedbackSound, preloadScanFeedbackSounds } from "@/modules/scanner/scan-sound";
import { useHidBarcodeScanner } from "@/modules/scanner/use-hid-barcode-scanner";
import { useSubmitLock } from "@/modules/store-cash/use-submit-lock";
import { PickCameraSheet } from "@/modules/warehouse-picking/components/PickCameraSheet";
import { uploadPhoto } from "../api";
import { inventoryErrorCode, isUnanswered } from "../errors";
import { adjustKindLabel, adjustReasonLabel, photoProblemLabel } from "../labels";
import { formatQuantity, round2 } from "../logic";
import { deletePhoto, pickPhotos, readPhoto, type PhotoSource } from "../photos";
import { firstParam } from "../routes";
import { ChooseProductCard } from "../stocktake/choose-cards";
import { slotName } from "../stocktake/labels";
import type { AdjustmentKind, InventoryStore, StockItem } from "../types";
import { InventoryFrame, InventoryStoreGate } from "../ui";
import { useLeaveGuard } from "../use-leave-guard";
import { refreshInventory } from "../use-store-inventory";
import { AdjustCard } from "./adjust-card";
import { createAdjustment, lookupAdjustmentProduct } from "./api";
import {
  EMPTY_DRAFT,
  isFilled,
  itemsOf,
  MAX_PHOTOS,
  missingOf,
  outcomeOf,
  parseKind,
  withKind,
  withProduct,
  type AdjustDraft,
  type DraftPhoto,
  type Missing,
} from "./form";
import { useAdjustText } from "./text";
import { TodayList } from "./today-list";

export function AdjustScreen() {
  const { t, tr } = useAdjustText();
  const params = useLocalSearchParams<{ kind?: string }>();
  const { kind, kinds } = parseKind(firstParam(params.kind));
  const title = kinds.includes("store-use") ? t("title.leaving") : t("title.other");
  return (
    <InventoryStoreGate title={title} fullScreen>
      {(store) => (store.canAdjust ? <AdjustView store={store} title={title} kinds={kinds} initialKind={kind} /> : (
        <InventoryFrame title={title} fullScreen><EmptyState title={tr("errors.notAllowed")} /></InventoryFrame>
      ))}
    </InventoryStoreGate>
  );
}

function AdjustView({ store, title, kinds, initialKind }: {
  store: InventoryStore;
  title: string;
  kinds: readonly AdjustmentKind[];
  initialKind: AdjustmentKind;
}) {
  const { t, tr, errorText } = useAdjustText();
  const { storeCode, today } = store;
  const router = useRouter();
  const focused = useIsFocused();
  const queryClient = useQueryClient();
  const params = useLocalSearchParams<{ productCode?: string; setCodeId?: string }>();
  const { busy, run, lockRef } = useSubmitLock();
  const [kind, setKind] = useState(initialKind);
  const [draft, setDraft] = useState<AdjustDraft>(EMPTY_DRAFT);
  const [isCaseCode, setCaseCode] = useState(false);
  const [candidates, setCandidates] = useState<{ code: string; products: StockItem[] } | null>(null);
  const [text, setText] = useState("");
  const [isTyping, setTyping] = useState(false);
  const [cameraVisible, setCameraVisible] = useState(false);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  /** 最近一次提交没收到回音是什么时候 */
  const [unansweredAt, setUnansweredAt] = useState(0);
  const [snackbar, setSnackbar] = useState("");
  const workingRef = useRef(false);
  // 一份草稿一个编号：没收到答复再点一次，服务器认得出是同一笔，不会记两遍。
  const requestIdRef = useRef("");
  // 人还在不在这一页：晚到的认码结果不能在别的页上响一声。
  const focusedRef = useRef(focused);
  useEffect(() => {
    focusedRef.current = focused;
    return () => {
      focusedRef.current = false;
    };
  }, [focused]);
  useEffect(() => {
    preloadScanFeedbackSounds();
  }, []);

  useLeaveGuard({
    dirty: isFilled(draft),
    busy,
    text: { title: t("leave.title"), message: t("leave.message"), stay: t("leave.stay") },
  });
  // 认码回来、切换账号、离开页面的时候，要看的是那一刻的草稿。
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    // 切换账号之前会来问有没有没做完的。
    const unregister = registerPendingWorkCheck(() => lockRef.current || isFilled(draftRef.current));
    return () => {
      unregister();
      deletePhotos(draftRef.current);
    };
  }, [lockRef]);

  const change = (next: AdjustDraft) => {
    setMessage("");
    setDraft(next);
  };

  /** 认码、拿照片、提交同一时间只做一件；没做成的把原因说出来。 */
  async function work(task: () => Promise<void>) {
    if (workingRef.current || lockRef.current) return;
    workingRef.current = true;
    setWorking(true);
    try {
      await task();
    } catch (error) {
      if (!focusedRef.current) return;
      playScanFeedbackSound("error");
      setSnackbar(errorText(error));
    } finally {
      workingRef.current = false;
      setWorking(false);
    }
  }

  // ---- 选商品 ----

  const find = (target: { code: string } | { productCode: string; setCodeId: string }) => work(async () => {
    const isScan = "code" in target;
    const found = await lookupAdjustmentProduct(isScan ? { storeCode, code: target.code } : { storeCode, productCode: target.productCode });
    if (!focusedRef.current) return;
    setText("");
    switch (found.status) {
      case "choose-product":
        playScanFeedbackSound("multiple");
        setCandidates({ code: isScan ? target.code : "", products: found.candidates });
        return;
      case "not-found":
        playScanFeedbackSound("not_found");
        setSnackbar(isScan ? t("notFound", { code: target.code }) : tr("errors.productNotFound"));
        return;
      case "not-tracked":
        playScanFeedbackSound("blocked");
        setSnackbar(t("notTracked"));
        return;
      default:
        playScanFeedbackSound(found.status === "found" ? "found" : "multiple");
        if (found.product) choose(found.product, (isScan ? found.setCodeId : target.setCodeId) ?? "", found.isCaseCode);
    }
  });

  function choose(product: StockItem, setCodeId: string, isCase: boolean) {
    const previous = draftRef.current.product;
    const isSwitching = previous !== null && previous.productCode !== product.productCode;
    const apply = () => {
      if (isSwitching) {
        // 换了商品就是另一份草稿：照片不要了，编号也要新的。
        deletePhotos(draftRef.current);
        requestIdRef.current = "";
      }
      setCandidates(null);
      setCaseCode(isCase);
      change(withProduct(draftRef.current, product, setCodeId));
    };
    if (!isSwitching || !isFilled(draftRef.current)) {
      apply();
      return;
    }
    // 盘点页扫下一个就自动存了，这里不会：上一个没提交就换掉，等于没登记。
    Alert.alert(t("switch.title", { product: slotName(previous) }), t("switch.message", { product: slotName(product) }), [
      { text: t("leave.stay"), style: "cancel" },
      { text: t("switch.confirm"), style: "destructive", onPress: apply },
    ]);
  }

  const productCode = firstParam(params.productCode);
  const setCodeId = firstParam(params.setCodeId);
  useEffect(() => {
    if (!productCode || !focused || working) return;
    // 从商品页带过来的，用过就清掉，不然从别的页回来又加一件。
    router.setParams({ productCode: undefined, setCodeId: undefined });
    void find({ productCode, setCodeId });
  });

  // ---- 照片 ----

  /** 选好就传，提交时只带编号，不用站着等。 */
  async function upload(uri: string) {
    const update = (changes: Partial<DraftPhoto>) => setDraft((current) => ({
      ...current,
      photos: current.photos.map((photo) => (photo.uri === uri ? { ...photo, ...changes } : photo)),
    }));
    update({ isFailed: false });
    try {
      update({ photoKey: (await uploadPhoto(storeCode, await readPhoto(uri))).photoKey });
    } catch (error) {
      update({ isFailed: true });
      if (focusedRef.current) setSnackbar(errorText(error));
    }
  }

  const addPhotos = (source: PhotoSource) => work(async () => {
    const { uris, problem } = await pickPhotos(source, MAX_PHOTOS - draft.photos.length);
    if (problem) setSnackbar(photoProblemLabel(problem, tr));
    setDraft((current) => ({ ...current, photos: [...current.photos, ...uris.map((uri) => ({ uri }))] }));
    uris.forEach((uri) => void upload(uri));
  });

  function openPhoto({ uri, isFailed }: DraftPhoto, index: number) {
    Alert.alert(t("photo", { index: index + 1 }), isFailed ? t("photoFailed") : undefined, [
      { text: tr("common:actions.cancel"), style: "cancel" },
      ...(isFailed ? [{ text: tr("common:actions.retry"), onPress: () => void upload(uri) }] : []),
      {
        text: t("removePhoto"),
        style: "destructive" as const,
        onPress: () => {
          deletePhoto(uri);
          setDraft((current) => ({ ...current, photos: current.photos.filter((photo) => photo.uri !== uri) }));
        },
      },
    ]);
  }

  // ---- 提交 ----

  const missing = missingOf(draft);
  const missingLabels: Record<Missing, string> = {
    product: t("missing.product"),
    quantity: t("missing.quantity"),
    reason: t("missing.reason"),
    photos: t("missing.photos"),
    "failed-photos": t("missing.failedPhotos"),
  };

  const submit = () => run(async () => {
    const { product, reason, note, photos } = draft;
    if (!product || !reason) return;
    Keyboard.dismiss();
    setMessage("");
    requestIdRef.current ||= Crypto.randomUUID();
    const input = {
      storeCode,
      requestId: requestIdRef.current,
      kind,
      productCode: product.productCode,
      items: itemsOf(draft),
      reason,
      note: note.trim() || undefined,
      photoKeys: photos.flatMap((photo) => photo.photoKey ?? []),
    };
    try {
      const { adjustments } = await createAdjustment(input);
      requestIdRef.current = "";
      const outcome = outcomeOf(adjustments, input);
      if (outcome === "undone") {
        // 填的都留着：编号换过了，再点一次就能记上。
        setMessage(t("undone"));
      } else {
        const quantity = formatQuantity(round2(adjustments.reduce((total, item) => total + (item.isReversed ? 0 : item.quantity), 0)));
        if (outcome === "recorded") {
          setSnackbar(t("done", { kind: adjustKindLabel(kind, tr), product: slotName(product), quantity }));
        } else {
          setMessage(t("earlier", { reason: adjustReasonLabel(adjustments[0].reason, tr), quantity }));
        }
        deletePhotos(draft);
        setDraft({ ...EMPTY_DRAFT, reason });
        setCaseCode(false);
      }
    } catch (error) {
      if (inventoryErrorCode(error) === "ADJUSTMENT_CONFLICT") {
        requestIdRef.current = "";
        setMessage(t("conflict"));
      } else if (isUnanswered(error)) {
        setMessage(t("unknown"));
        setUnansweredAt(Date.now());
      } else {
        setMessage(errorText(error));
      }
    }
    // 没成也重新取：可能已经记上了，只是没收到答复，下面的清单里看得到。
    void refreshInventory(queryClient);
  });

  const hid = useHidBarcodeScanner({
    enabled: focused && !isTyping && !cameraVisible,
    // 认码、提交在途只暂停交付，不拆按键监听，不然连着扫的下一枪会丢前几位。
    paused: working || busy,
    onScan: (code) => void find({ code }),
  });
  const setTypingIn = (next: boolean) => {
    setTyping(next);
    if (next) hid.pauseHiddenInputFocus();
    else hid.resumeHiddenInputFocus();
  };

  return (
    <InventoryFrame title={title} subtitle={store.storeName} fullScreen showBleScanner>
      <KeyboardAvoidingView style={packStyles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView style={packStyles.flex} contentContainerStyle={packStyles.body} keyboardShouldPersistTaps="handled">
          <Segmented
            label={t("kindLabel")}
            options={kinds.map((key) => ({ key, label: adjustKindLabel(key, tr) }))}
            value={kind}
            onChange={(next) => {
              if (busy) return;
              setKind(next);
              change(withKind(draft, next));
            }}
          />
          <ScanBar
            value={text}
            onChangeText={setText}
            onSubmit={(value) => {
              if (value.trim()) void find({ code: value.trim() });
            }}
            placeholder={t("placeholder")}
            inputLabel={t("placeholder")}
            cameraLabel={tr("stocks.camera")}
            onCamera={() => setCameraVisible(true)}
            onFocus={() => setTypingIn(true)}
            onBlur={() => setTypingIn(false)}
            busy={working}
          />
          {candidates ? (
            <ChooseProductCard
              code={candidates.code}
              products={candidates.products}
              onChoose={(product) => choose(product, "", false)}
              onClose={() => setCandidates(null)}
            />
          ) : draft.product ? (
            <AdjustCard
              product={draft.product}
              draft={draft}
              kind={kind}
              today={today}
              isCaseCode={isCaseCode}
              isBusy={busy}
              onChange={change}
              onTyping={setTypingIn}
              onAddPhotos={(source) => void addPhotos(source)}
              onPhoto={openPhoto}
            />
          ) : <Text style={packStyles.muted}>{t("scanHint")}</Text>}
          <TodayList
            store={store}
            kinds={kinds}
            since={unansweredAt}
            onUndone={(stock) => setDraft((current) => (
              stock && current.product?.productCode === stock.productCode ? { ...current, product: stock } : current
            ))}
            onMessage={setSnackbar}
          />
        </ScrollView>
        <View style={packStyles.bar}>
          {message ? (
            <Text accessibilityLiveRegion="polite" style={packStyles.errorText}>{message}</Text>
          ) : missing ? <Text style={packStyles.muted}>{missingLabels[missing]}</Text> : null}
          <Button
            mode="contained"
            loading={busy}
            disabled={busy || working || missing !== null}
            onPress={() => void submit()}
            style={packStyles.button}
            contentStyle={packStyles.buttonContent}
          >
            {t("submit", { kind: adjustKindLabel(kind, tr) })}
          </Button>
        </View>
      </KeyboardAvoidingView>

      <PickCameraSheet
        visible={cameraVisible}
        title={tr("stocks.cameraTitle")}
        onDismiss={() => setCameraVisible(false)}
        onBarcode={(barcode) => void find({ code: barcode })}
      />
      <Snackbar visible={Boolean(snackbar)} onDismiss={() => setSnackbar("")} duration={4000} wrapperStyle={{ bottom: 76 }}>{snackbar}</Snackbar>
      {hid.textInputProps ? (
        <TextInput {...hid.textInputProps} style={packStyles.hiddenInput} accessible={false} importantForAccessibility="no-hide-descendants" />
      ) : null}
    </InventoryFrame>
  );
}

const deletePhotos = ({ photos }: AdjustDraft) => photos.forEach((photo) => deletePhoto(photo.uri));
