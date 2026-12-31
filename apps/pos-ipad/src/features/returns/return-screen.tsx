import { MaterialCommunityIcons } from "@expo/vector-icons";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";

import {
  resolveReturnLocale,
  returnText,
  type ReturnCopyKey,
  type ReturnLocale,
} from "./return-copy";
import type { ReturnTenderMethod } from "@hb/pos-domain/features/returns/return-domain";
import {
  ReturnPresenter,
  type ReturnPresenterLine,
} from "@hb/pos-domain/features/returns/return-presenter";

import { PosButton, type PosIconName } from "@/ui/controls/pos-button";
import {
  PosKeyboardAwareScrollView,
  PosKeyboardAwareTextInput,
} from "@/ui/controls/pos-keyboard-aware-scroll-view";
import { PosPill } from "@/ui/controls/pos-pill";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { PosSegmented } from "@/ui/controls/pos-segmented";
import {
  applyManualKeyboardKey,
  PosManualKeyboardDock,
  usePosManualKeyboard,
  type ManualKeyboardEditKey,
} from "@/ui/keyboard/pos-manual-keyboard";
import { PosPageHeader, PosScreenFrame } from "@/ui/shell/pos-screen-frame";
import { usePosViewport } from "@/ui/shell/pos-viewport-fit";
import {
  createPosStyles,
  posColors,
  usePosThemeVersion,
  type PosPalette,
} from "@/ui/theme";

export const RETURN_MIN_TOUCH_TARGET = 44;

/** 退款方式大块的图标；颜色只存色名，渲染时再按当前主题取色。 */
const RETURN_METHOD_ICON: Record<
  ReturnTenderMethod,
  Readonly<{ icon: PosIconName; color: keyof PosPalette }>
> = {
  card: { icon: "credit-card-outline", color: "blue" },
  cash: { icon: "cash", color: "green" },
  voucher: { icon: "wallet-giftcard", color: "yellow" },
  installment: { icon: "calendar-clock-outline", color: "ink" },
};

type ReturnScreenProps = Readonly<{
  presenter: ReturnPresenter;
  locale?: ReturnLocale;
  initialReceiptQuery?: string | null;
  onBack?(): void;
  /** 这张单另外要提醒的一句话（例如还有没充的气球预定）；只提醒，不影响退货。 */
  orderNotice?: string;
  /** 退货页任一可见输入框获得 / 失去焦点；路由据此让 HID 全局捕获让位或恢复。 */
  onManualInputFocusChange?(focused: boolean): void;
}>;

/** 把输入框焦点变化从 ReturnScreen 传给深层的 LabeledInput（含主管处理面板里的输入框）。 */
const ManualInputFocusContext = createContext<
  ((focused: boolean) => void) | undefined
>(undefined);

export function ReturnScreen(props: ReturnScreenProps) {
  return (
    <ManualInputFocusContext.Provider value={props.onManualInputFocusChange}>
      <ReturnScreenContent {...props} />
    </ManualInputFocusContext.Provider>
  );
}

function ReturnScreenContent({
  presenter,
  locale: localeOverride,
  initialReceiptQuery,
  onBack,
  orderNotice,
}: ReturnScreenProps) {
  usePosThemeVersion();
  const state = useSyncExternalStore(
    presenter.subscribe,
    presenter.getState,
    presenter.getState,
  );
  const { i18n } = useTranslation();
  const locale =
    localeOverride ??
    resolveReturnLocale(i18n.resolvedLanguage ?? i18n.language);
  const t = (
    key: ReturnCopyKey,
    values?: Readonly<Record<string, string | number>>,
  ) => returnText(locale, key, values);
  const [orderQuery, setOrderQuery] = useState(initialReceiptQuery ?? "");
  const [productQuery, setProductQuery] = useState("");
  const [openItemName, setOpenItemName] = useState("");
  const [openItemAmount, setOpenItemAmount] = useState("");
  // 安卓平板插着扫码枪时系统不弹软键盘：查单 / 加商品的扫码框配一个 App 内键盘，键盘当前对准哪个框由它记录。
  const manualKeyboard = usePosManualKeyboard();
  const [keyboardField, setKeyboardField] = useState<"order" | "product">(
    "order",
  );
  // 模式切换 / 进入提交、结案等阶段后，当前输入框已不在界面上：收起键盘。
  // 注意：必须放在下面的提前 return 之前，否则阶段切换时 hooks 数量不一致。
  const manualKeyboardClose = manualKeyboard.close;
  useEffect(() => {
    manualKeyboardClose();
  }, [manualKeyboardClose, state.mode, state.phase]);
  const initialLookupRef = useRef<Readonly<{
    presenter: ReturnPresenter;
    query: string;
  }> | null>(null);

  useEffect(() => {
    const query = initialReceiptQuery?.trim();
    if (!query || state.phase !== "search") return;
    if (
      initialLookupRef.current?.presenter === presenter &&
      initialLookupRef.current.query === query
    ) {
      return;
    }
    initialLookupRef.current = { presenter, query };
    setOrderQuery(query);
    void presenter.loadReceipt(query).then((ok) => {
      if (ok) setOrderQuery("");
    });
  }, [initialReceiptQuery, presenter, state.phase]);

  // 小票退货：原单已加载（有订单摘要）但没有任何可退商品行（查找适配器已滤掉退完的行）。
  const orderHasNoReturnableLines =
    state.mode === "receipt" &&
    Boolean(state.orderSummary) &&
    state.lines.length === 0 &&
    state.phase !== "loading";

  if (state.phase === "submitting") {
    return (
      <StatusPage
        pageSubtitle={t("subtitle")}
        pageTitle={t("title")}
        hint={t("status.waitingHint")}
        testID="return-waiting"
        title={t("status.waitingTitle")}
        tone="waiting"
      />
    );
  }
  if (state.phase === "unknown") {
    return (
      <StatusPage
        actionLabel={t("action.recover")}
        busy={state.busy}
        error={state.errorCode ? errorText(t, state.errorCode, state.requiredVoucherRefundCents) : null}
        hint={t("status.unknownHint")}
        pageSubtitle={t("subtitle")}
        pageTitle={t("title")}
        onAction={() => void presenter.recoverUnknown()}
        // 未结退货不能把人困在这一页：恢复 / 结案进行中（busy）才锁侧栏，其余时间可「返回收银 · 开始下一单」，
        // 离开后这笔未结退货仍保留在账本里，下次进入「退货」页会按 hydration 恢复，不丢。
        leave={onBack ? { busy: state.busy, label: t("action.backToSales"), onLeave: onBack, hint: t("status.leaveHint") } : undefined}
        // 换班后接手别人留下的未结退货：提示原发起人，恢复 / 结案后仍记在该收银员名下。
        secondary={
          state.recoveryInitiatorName
            ? t("status.unknownInitiator", { name: state.recoveryInitiatorName })
            : undefined
        }
        testID="return-unknown"
        title={t("status.unknownTitle")}
        tone="warning"
        resolution={
          state.supervisorResolutionAvailable
            ? {
                busy: state.busy,
                onResolve: (finding, evidenceReference, note) =>
                  void presenter.resolveBySupervisor({ finding, evidenceReference, note }),
                t,
                waitingRecorded: state.supervisorWaitingRecorded,
              }
            : undefined
        }
      />
    );
  }
  if (state.phase === "success" && state.result) {
    return (
      <StatusPage
        actionLabel={t("action.reset")}
        hint={t("status.successOrder", {
          order: state.result.returnOrderSummary,
        })}
        onAction={() => presenter.reset()}
        leave={onBack ? { busy: false, label: t("action.backToSales"), onLeave: onBack, hint: null } : undefined}
        pageSubtitle={t("subtitle")}
        pageTitle={t("title")}
        secondary={t("status.successAmount", {
          amount: formatAud(state.result.refundAmountCents, locale),
        })}
        testID="return-success"
        title={t("status.successTitle")}
        tone="success"
      />
    );
  }
  if (state.phase === "failed") {
    return (
      <StatusPage
        actionLabel={t("action.reset")}
        error={state.errorCode ? errorText(t, state.errorCode, state.requiredVoucherRefundCents) : null}
        hint={t("status.failedHint")}
        onAction={() => presenter.reset()}
        leave={onBack ? { busy: false, label: t("action.backToSales"), onLeave: onBack, hint: null } : undefined}
        pageSubtitle={t("subtitle")}
        pageTitle={t("title")}
        testID="return-failed"
        title={t("status.failedTitle")}
        tone="danger"
      />
    );
  }

  // 无小票退货没有原支付可追溯，银行卡无从原路退回、礼券代替也需绑定原额度，只能退现金；
  // 有单退货默认按原支付方式退回，同时开放现金、礼券作为代替选项。
  // 不能原路退回的额度（如手工刷卡）不提供原方式按钮，只能现金或礼券代替。
  const methods: readonly ReturnTenderMethod[] =
    state.mode === "no-receipt"
      ? ["cash"]
      : Array.from(
          new Set<ReturnTenderMethod>([
            ...state.capacities
              .filter((capacity) => capacity.originalRefundAvailable)
              .map((capacity) => capacity.method),
            "cash",
            "voucher",
          ]),
        );

  // 只有可原路退回的原支付方式才标「原支付方式」；无小票退货没有原支付。
  const originalMethods = new Set<ReturnTenderMethod>(
    state.mode === "receipt"
      ? state.capacities
          .filter((capacity) => capacity.originalRefundAvailable)
          .map((capacity) => capacity.method)
      : [],
  );
  const submitReceiptQuery = () => {
    void presenter.loadReceipt(orderQuery).then((ok) => {
      if (ok) setOrderQuery("");
    });
  };
  const submitProductQuery = () => {
    void presenter.addNoReceiptProduct(productQuery).then((ok) => {
      if (ok) setProductQuery("");
    });
  };
  const toggleKeyboardFor = (field: "order" | "product") => {
    if (manualKeyboard.visible && keyboardField === field) {
      manualKeyboard.close();
      return;
    }
    setKeyboardField(field);
    manualKeyboard.open();
  };
  const handleManualKey = (key: ManualKeyboardEditKey) => {
    const setter = keyboardField === "order" ? setOrderQuery : setProductQuery;
    setter((current) => applyManualKeyboardKey(current, key));
  };

  return (
    <PosScreenFrame
      active="returns"
      footer={
        manualKeyboard.visible ? (
          <PosManualKeyboardDock
            disabled={state.busy}
            locale={locale}
            onClose={manualKeyboard.close}
            onEditKey={handleManualKey}
            onSubmit={() => {
              manualKeyboard.close();
              if (keyboardField === "order") submitReceiptQuery();
              else submitProductQuery();
            }}
            submitLabel={t("action.search")}
            testID="return-manual-keyboard"
          />
        ) : null
      }
      header={
        <PosPageHeader
          actions={
            // 模式切换放在页头右侧：当前是哪种退货一眼可见。
            <PosSegmented
              disabled={state.busy}
              onChange={(mode) => {
                if (mode === "receipt") presenter.reset();
                else presenter.beginNoReceipt();
              }}
              // 与改版前的页签一致：再点一次当前模式 = 清空并重新开始这种退货。
              onReselect={(mode) => {
                if (mode === "receipt") presenter.reset();
                else presenter.beginNoReceipt();
              }}
              options={[
                {
                  icon: "receipt-text-outline",
                  label: t("mode.receipt"),
                  testID: "return-mode-receipt",
                  value: "receipt",
                },
                {
                  icon: "receipt-text-remove-outline",
                  label: t("mode.noReceipt"),
                  testID: "return-mode-no-receipt",
                  value: "no-receipt",
                },
              ]}
              style={styles.modeSwitch}
              value={state.mode}
            />
          }
          backLabel={t("action.back")}
          backTestID="return-back"
          onBack={onBack}
          subtitle={t("subtitle")}
          title={t("title")}
        />
      }
      testID="return-screen"
    >
      <View style={styles.workspace}>
        {/* 左栏：查单 → 选商品。 */}
        <View style={styles.mainColumn}>
          <PosKeyboardAwareScrollView
            style={styles.editorScroll}
            testID="return-editor-keyboard-scroll"
          >
            {state.mode === "receipt" ? (
              <View style={styles.lookupRow}>
                <LabeledInput
                  editable={!state.busy}
                  fill
                  hideLabel
                  icon="barcode-scan"
                  clearLabel={t("search.clear")}
                  keyboardActive={
                    manualKeyboard.visible && keyboardField === "order"
                  }
                  keyboardLabel={t("search.keyboard")}
                  label={t("search.orderLabel")}
                  onToggleKeyboard={
                    manualKeyboard.supported
                      ? () => toggleKeyboardFor("order")
                      : undefined
                  }
                  onChangeText={setOrderQuery}
                  onSubmitEditing={submitReceiptQuery}
                  placeholder={t("search.orderPlaceholder")}
                  testID="return-order-query"
                  value={orderQuery}
                />
                <PosButton
                  disabled={state.busy}
                  icon="magnify"
                  label={t("action.search")}
                  onPress={submitReceiptQuery}
                  style={styles.lookupButton}
                  testID="return-order-search"
                />
              </View>
            ) : (
              <View style={styles.noReceiptPanel}>
                <View style={styles.lookupRow}>
                  <LabeledInput
                    editable={!state.busy}
                    fill
                    icon="barcode-scan"
                    clearLabel={t("search.clear")}
                    keyboardActive={
                      manualKeyboard.visible && keyboardField === "product"
                    }
                    keyboardLabel={t("search.keyboard")}
                    label={t("search.productLabel")}
                    onToggleKeyboard={
                      manualKeyboard.supported
                        ? () => toggleKeyboardFor("product")
                        : undefined
                    }
                    onChangeText={setProductQuery}
                    onSubmitEditing={submitProductQuery}
                    placeholder={t("search.productPlaceholder")}
                    testID="return-product-query"
                    value={productQuery}
                  />
                  <PosButton
                    disabled={state.busy}
                    icon="plus"
                    label={t("action.addProduct")}
                    onPress={submitProductQuery}
                    style={styles.lookupButton}
                    testID="return-product-add"
                  />
                </View>
                <View style={styles.lookupRow}>
                  <LabeledInput
                    editable={!state.busy}
                    fill
                    label={t("openItem.nameLabel")}
                    onChangeText={setOpenItemName}
                    placeholder={t("openItem.namePlaceholder")}
                    testID="return-open-item-name"
                    value={openItemName}
                  />
                  <View style={styles.amountInput}>
                    <LabeledInput
                      editable={!state.busy}
                      keyboardType="decimal-pad"
                      label={t("openItem.amountLabel")}
                      onChangeText={setOpenItemAmount}
                      placeholder={t("openItem.amountPlaceholder")}
                      testID="return-open-item-amount"
                      value={openItemAmount}
                    />
                  </View>
                  <PosButton
                    disabled={state.busy}
                    icon="plus"
                    label={t("action.addOpenItem")}
                    onPress={() => {
                      const cents = parsePositiveAudCents(openItemAmount);
                      void presenter
                        .addNoReceiptOpenItem(
                          openItemName,
                          cents ?? Number.NaN,
                        )
                        .then((ok) => {
                          if (ok) {
                            setOpenItemName("");
                            setOpenItemAmount("");
                          }
                        });
                    }}
                    style={styles.lookupButton}
                    testID="return-open-item-add"
                  />
                </View>
              </View>
            )}
          </PosKeyboardAwareScrollView>

          {state.orderSummary ? (
            <View style={styles.orderBanner} testID="return-order-summary">
              <MaterialCommunityIcons
                accessible={false}
                color={posColors.green}
                name="check-decagram-outline"
                size={24}
              />
              <Text numberOfLines={2} style={styles.orderTitle}>
                {`${t("order.summary", { order: state.orderSummary })}${formatOrderMeta(
                    state.orderSoldAtIso,
                    state.orderCashierName,
                  )}`}
              </Text>
              <PosPill
                label={t(
                  state.loadedFrom === "remote"
                    ? "order.remote"
                    : "order.local",
                )}
                style={styles.orderSourcePill}
                tone={state.loadedFrom === "remote" ? "good" : "info"}
              />
            </View>
          ) : null}
          {state.orderSummary && orderNotice ? (
            <Notice
              icon="balloon"
              testID="return-order-notice"
              text={orderNotice}
              tone="warning"
            />
          ) : null}
          {state.returnRecordsMayBeStale ? (
            <Notice
              icon="alert-outline"
              testID="return-stale-warning"
              text={t(
                state.capacities.some(
                  (capacity) => capacity.method === "card" && capacity.originalRefundAvailable,
                )
                  ? "order.staleSquareVerified"
                  : "order.stale",
              )}
              tone="warning"
            />
          ) : null}
          {state.errorCode ? (
            <Notice
              icon="alert-circle-outline"
              testID="return-error"
              text={errorText(t, state.errorCode, state.requiredVoucherRefundCents)}
              tone="danger"
            />
          ) : null}

          <View style={styles.sectionHeader}>
            <Text style={styles.sectionLabel}>{t("lines.title")}</Text>
            {state.phase === "loading" ? (
              <ActivityIndicator
                color={posColors.accent}
                testID="return-loading"
              />
            ) : null}
          </View>
          <ScrollView
            contentContainerStyle={styles.lineList}
            style={styles.lineScroll}
            testID="return-line-list"
          >
            {state.lines.length ? (
              state.lines.map((line) => (
                <ReturnLineRow
                  key={line.id}
                  line={line}
                  locale={locale}
                  onDecrease={() => presenter.decrementLine(line.id)}
                  onIncrease={() => presenter.incrementLine(line.id)}
                  t={t}
                />
              ))
            ) : (
              <View style={styles.emptyLines}>
                <MaterialCommunityIcons
                  accessible={false}
                  color={posColors.mutedInk}
                  name="receipt-text-outline"
                  size={44}
                />
                {/* 原单已找到但没有可退商品（已全部退完 / 无退货明细）时给出明确提示，
                    避免仍显示「请查询原单」让收银员误以为没查到。 */}
                <Text
                  style={styles.emptyText}
                  testID={orderHasNoReturnableLines ? "return-none-returnable" : undefined}
                >
                  {t(orderHasNoReturnableLines ? "lines.noneReturnable" : "lines.empty")}
                </Text>
              </View>
            )}
          </ScrollView>
        </View>

        {/* 右栏：怎么退。顺序与操作顺序一致：可退容量 → 退款计划 → 确认。 */}
        <View style={styles.sideColumn}>
          <View style={styles.card}>
            <Text style={styles.sectionLabel}>{t("capacity.title")}</Text>
            {state.mode === "no-receipt" ? (
              <Text style={styles.capacityHint}>{t("capacity.noReceipt")}</Text>
            ) : (
              state.capacities.map((capacity) => (
                <Text
                  key={capacity.method}
                  style={styles.capacityRow}
                  testID={`return-capacity-${capacity.method}`}
                >
                  {t(
                    capacity.originalRefundAvailable
                      ? "capacity.remaining"
                      : "capacity.substituteOnly",
                    {
                      method: t(`method.${capacity.method}`),
                      amount: formatAud(capacity.remainingCents, locale),
                    },
                  )}
                </Text>
              ))
            )}
          </View>

          <View style={[styles.card, styles.planCard]}>
            {/* 退款方式较多或带代金券提示时内容会超出，卡片内部滚动，确认键始终固定在下方。 */}
            <ScrollView
              contentContainerStyle={styles.planContent}
              testID="return-plan-scroll"
            >
              <Text style={styles.sectionLabel}>{t("summary.title")}</Text>
              <View style={styles.totalRow}>
                <Text style={styles.totalLabel}>{t("summary.selected")}</Text>
                <Text
                  adjustsFontSizeToFit
                  numberOfLines={1}
                  style={styles.total}
                  testID="return-selected-total"
                >
                  {formatAud(state.selectedTotalCents, locale)}
                </Text>
              </View>
              <View style={styles.divider} />
              <Text style={styles.fieldLabel}>{t("summary.method")}</Text>
              <View accessibilityRole="radiogroup" style={styles.methodList}>
                {methods.map((method) => (
                  <MethodTile
                    active={state.preferredMethod === method}
                    badge={
                      originalMethods.has(method)
                        ? t("method.originalBadge")
                        : null
                    }
                    key={method}
                    label={t(`method.${method}`)}
                    method={method}
                    onPress={() => presenter.selectMethod(method)}
                    testID={`return-method-${method}`}
                  />
                ))}
              </View>
              <Text style={styles.rule}>
                {state.mode === "receipt" && state.preferredMethod === null
                  ? t("summary.ruleReceiptDefault")
                  : t("summary.rule")}
              </Text>
              {/* 代金券买的部分只能退代金券；计划阶段同口径强制，这里只做提示。 */}
              {state.requiredVoucherRefundCents > 0 ? (
                <Notice
                  icon="wallet-giftcard"
                  testID="return-voucher-funded-notice"
                  text={t("voucherFunded.notice", {
                    amount: formatAud(state.requiredVoucherRefundCents, locale),
                  })}
                  tone="warning"
                />
              ) : null}
            </ScrollView>
          </View>

          {/* 本页唯一的主按钮，固定在右下角，带上本次退款金额。 */}
          <PosButton
            disabled={!state.canConfirm || state.busy}
            icon="cash-refund"
            label={
              state.selectedTotalCents > 0
                ? t("action.confirmAmount", {
                    amount: formatAud(state.selectedTotalCents, locale),
                  })
                : t("action.confirm")
            }
            onPress={() => void presenter.confirm()}
            size="primary"
            sound="danger"
            testID="return-confirm"
            tone="primary"
          />
        </View>
      </View>
    </PosScreenFrame>
  );
}

function ReturnLineRow({
  line,
  locale,
  onDecrease,
  onIncrease,
  t,
}: Readonly<{
  line: ReturnPresenterLine;
  locale: ReturnLocale;
  onDecrease(): void;
  onIncrease(): void;
  t(
    key: ReturnCopyKey,
    values?: Readonly<Record<string, string | number>>,
  ): string;
}>) {
  usePosThemeVersion();
  const selected = line.selectedQuantity > 0;
  const amountText = formatAud(line.amountCents, locale);
  return (
    <View
      style={[styles.lineRow, selected && styles.lineRowSelected]}
      testID={`return-row-${line.id}`}
    >
      <View style={styles.lineIdentity}>
        <Text numberOfLines={2} style={styles.lineName}>
          {line.displayName}
        </Text>
        {line.itemNumber ? (
          <Text style={styles.lineMeta}>
            {t("line.itemNumber", { itemNumber: line.itemNumber })}
          </Text>
        ) : null}
      </View>
      <View style={styles.stepperColumn}>
        <View style={styles.stepper}>
          <StepButton
            accessibilityLabel={t("action.decrease")}
            disabled={line.selectedQuantity === 0}
            icon="minus"
            onPress={onDecrease}
            testID={`return-decrease-${line.id}`}
          />
          <Text style={styles.stepperValue}>{line.selectedQuantity}</Text>
          <StepButton
            accessibilityLabel={t("action.increase")}
            disabled={
              line.sourceKind === "receipt" &&
              line.selectedQuantity >= line.availableQuantity
            }
            icon="plus"
            onPress={onIncrease}
            testID={`return-increase-${line.id}`}
          />
        </View>
        <Text style={styles.quantityCaption} testID={`return-quantity-${line.id}`}>
          {line.sourceKind === "receipt"
            ? t("line.quantity", {
                selected: line.selectedQuantity,
                available: line.availableQuantity,
              })
            : t("line.quantityNoReceipt", {
                selected: line.selectedQuantity,
              })}
        </Text>
      </View>
      <View style={styles.lineAmountColumn}>
        <Text
          accessibilityLabel={t("line.refund", { amount: amountText })}
          adjustsFontSizeToFit
          numberOfLines={1}
          style={[styles.lineAmount, !selected && styles.lineAmountIdle]}
        >
          {amountText}
        </Text>
        <Text style={styles.lineAmountLabel}>{t("line.refundLabel")}</Text>
      </View>
    </View>
  );
}

/** 窗口宽度达到此值（平板横屏）才把结果未知页分成左右两栏；其余宽度保持纵向。 */
const STATUS_SPLIT_MIN_WIDTH = 1000;

function StatusPage({
  actionLabel,
  busy = false,
  error,
  hint,
  onAction,
  pageSubtitle,
  pageTitle,
  secondary,
  testID,
  title,
  tone,
  resolution,
  leave,
}: Readonly<{
  actionLabel?: string;
  busy?: boolean;
  /**
   * 「返回收银 · 开始下一单」出口。提供它的页面（未知 / 失败）侧栏与页头返回键默认解锁，仅 busy 时锁；
   * 不提供（退款请求在途的等待页）则整页锁住，只有真正在途才锁。
   */
  leave?: Readonly<{
    busy: boolean;
    label: string;
    onLeave(): void;
    hint: string | null;
  }> | undefined;
  /** 退款结果未知时的主管结案面板；面板含输入框，必须由本组件的键盘感知滚动容器承载。 */
  resolution?: Readonly<{
    busy: boolean;
    onResolve(
      finding: "not-refunded" | "keep-waiting",
      evidenceReference: string,
      note: string,
    ): void;
    t: (key: ReturnCopyKey) => string;
    waitingRecorded: boolean;
  }> | undefined;
  error?: string | null;
  hint: string;
  onAction?(): void;
  pageSubtitle: string;
  pageTitle: string;
  secondary?: string | undefined;
  testID: string;
  title: string;
  tone: "waiting" | "warning" | "success" | "danger";
}>) {
  usePosThemeVersion();
  // 一屏显示：结果未知页（带主管结案面板）纵向叠放会超出一屏。平板横屏时改成左右两栏——
  // 左边状态与两个按钮，右边主管结案面板，整体垂直居中，不需要滚动；窄屏 / 竖屏仍纵向，但缩小图标与间距。
  // 用缩放前的排版尺寸分档：iPad 竖屏 / 小窗口时整套界面按横屏尺寸排版再缩小，分档要跟实际排版一致。
  const { width: windowWidth } = usePosViewport();
  const compact = Boolean(resolution);
  const split = compact && windowWidth >= STATUS_SPLIT_MIN_WIDTH;
  const body = (
    <>
      <View
        style={[
          styles.statusMark,
          compact && styles.statusMarkCompact,
          tone === "success"
            ? styles.statusSuccess
            : tone === "danger"
              ? styles.statusDanger
              : tone === "warning"
                ? styles.statusWarning
                : styles.statusWaiting,
        ]}
      >
        {tone === "waiting" ? (
          <ActivityIndicator color={posColors.blue} size="large" />
        ) : (
          <MaterialCommunityIcons
            accessible={false}
            color={
              tone === "success"
                ? posColors.green
                : tone === "danger"
                  ? posColors.red
                  : posColors.yellowInk
            }
            name={
              tone === "success"
                ? "check-bold"
                : tone === "danger"
                  ? "exclamation-thick"
                  : "help"
            }
            size={compact ? 44 : 52}
          />
        )}
      </View>
      <Text style={[styles.statusTitle, compact && styles.statusTitleCompact]}>{title}</Text>
      <Text style={styles.statusHint}>{hint}</Text>
      {secondary ? (
        // 成功页的 secondary 是金额，沿用大号字；警告页的 secondary 是「此退款由 X 发起」这类说明，用普通说明字号。
        <Text style={tone === "warning" ? styles.statusNote : styles.statusSecondary}>{secondary}</Text>
      ) : null}
      {error ? <Text style={styles.statusError}>{error}</Text> : null}
      {actionLabel && onAction ? (
        <PosButton
          disabled={busy}
          label={actionLabel}
          onPress={onAction}
          size="large"
          style={[styles.statusAction, compact && styles.statusActionCompact]}
          testID={`${testID}-action`}
          tone="primary"
        />
      ) : null}
      {leave ? (
        <>
          {leave.hint ? <Text style={styles.statusNote}>{leave.hint}</Text> : null}
          <PosButton
            disabled={leave.busy}
            icon="cash-register"
            label={leave.label}
            onPress={leave.onLeave}
            size="large"
            style={[styles.statusAction, compact && styles.statusActionCompact]}
            testID={`${testID}-leave`}
            tone="quiet"
          />
        </>
      ) : null}
    </>
  );
  return (
    // 只有退款请求真正在途（等待页，无 leave）才整页锁住侧栏；结果未知 / 未完成等状态必须能离开，
    // 否则收银员被困在退货页、无法继续下一单。离开后未结退货仍留在账本里，下次进入退货页恢复。
    <PosScreenFrame
      active="returns"
      header={
        <PosPageHeader
          {...(leave
            ? { backDisabled: leave.busy, backLabel: leave.label, backTestID: `${testID}-back`, onBack: leave.onLeave }
            : {})}
          subtitle={pageSubtitle}
          title={pageTitle}
        />
      }
      navigationLocked={leave ? leave.busy : true}
      testID={testID}
    >
      {resolution && split ? (
        // 仍放在键盘感知滚动容器里：只有软键盘弹出遮住输入框时才会滚动，平时内容居中、一屏放得下。
        <PosKeyboardAwareScrollView
          contentContainerStyle={styles.statusSplitContent}
          style={styles.statusScroll}
          testID={`${testID}-scroll`}
        >
          <View style={styles.statusSplit} testID={`${testID}-split`}>
            <View style={styles.statusSplitMain}>{body}</View>
            <View style={styles.statusSplitSide}>
              <SupervisorResolutionPanel
                busy={resolution.busy}
                flush
                onResolve={resolution.onResolve}
                t={resolution.t}
                waitingRecorded={resolution.waitingRecorded}
              />
            </View>
          </View>
        </PosKeyboardAwareScrollView>
      ) : resolution ? (
        <PosKeyboardAwareScrollView
          contentContainerStyle={styles.statusScrollContent}
          style={styles.statusScroll}
          testID={`${testID}-scroll`}
        >
          {body}
          <SupervisorResolutionPanel
            busy={resolution.busy}
            onResolve={resolution.onResolve}
            t={resolution.t}
            waitingRecorded={resolution.waitingRecorded}
          />
        </PosKeyboardAwareScrollView>
      ) : (
        <View style={styles.statusBody}>{body}</View>
      )}
    </PosScreenFrame>
  );
}

function SupervisorResolutionPanel({
  busy,
  flush = false,
  onResolve,
  t,
  waitingRecorded,
}: Readonly<{
  busy: boolean;
  /** 放进左右分栏的右栏时：不再自带上边距与最大宽度，由分栏容器决定尺寸。 */
  flush?: boolean;
  onResolve(
    finding: "not-refunded" | "keep-waiting",
    evidenceReference: string,
    note: string,
  ): void;
  t: (key: ReturnCopyKey) => string;
  waitingRecorded: boolean;
}>) {
  usePosThemeVersion();
  const [evidence, setEvidence] = useState("");
  const [note, setNote] = useState("");
  const ready = !busy && evidence.trim().length > 0 && note.trim().length > 0;
  return (
    <View style={[styles.resolutionCard, flush && styles.resolutionCardFlush]} testID="return-resolution">
      <Text style={styles.resolutionTitle}>{t("resolution.title")}</Text>
      <Text style={styles.resolutionHint}>{t("resolution.hint")}</Text>
      <LabeledInput
        editable={!busy}
        label={t("resolution.evidenceLabel")}
        onChangeText={setEvidence}
        placeholder={t("resolution.evidencePlaceholder")}
        testID="return-resolution-evidence"
        value={evidence}
      />
      <LabeledInput
        editable={!busy}
        label={t("resolution.noteLabel")}
        onChangeText={setNote}
        placeholder={t("resolution.notePlaceholder")}
        testID="return-resolution-note"
        value={note}
      />
      {waitingRecorded ? (
        <Text style={styles.resolutionNotice} testID="return-resolution-waiting-recorded">
          {t("resolution.waitingRecorded")}
        </Text>
      ) : null}
      <View style={styles.resolutionActions}>
        <PosButton
          disabled={!ready}
          fill
          label={t("resolution.notRefunded")}
          onPress={() => onResolve("not-refunded", evidence, note)}
          sound="danger"
          testID="return-resolution-not-refunded"
          tone="danger"
        />
        <PosButton
          disabled={!ready}
          fill
          label={t("resolution.keepWaiting")}
          onPress={() => onResolve("keep-waiting", evidence, note)}
          testID="return-resolution-keep-waiting"
        />
      </View>
    </View>
  );
}

function LabeledInput({
  clearLabel,
  editable,
  fill = false,
  hideLabel = false,
  icon,
  keyboardActive = false,
  keyboardLabel,
  keyboardType,
  label,
  onChangeText,
  onSubmitEditing,
  onToggleKeyboard,
  placeholder,
  testID,
  value,
}: Readonly<{
  /** 有值时在输入框右侧显示「清除」按钮（无障碍名称）；不传则不显示。扫码输入框用。 */
  clearLabel?: string;
  editable: boolean;
  /** 在横排里占满剩余宽度。 */
  fill?: boolean;
  /** 不显示上方标签（占位文字已说明用途），标签仍作为无障碍名称。 */
  hideLabel?: boolean;
  icon?: PosIconName;
  /** App 内键盘正对着这个输入框：此时不再让系统输入法一起弹出。 */
  keyboardActive?: boolean;
  keyboardLabel?: string;
  keyboardType?: "default" | "decimal-pad";
  label: string;
  onChangeText(value: string): void;
  onSubmitEditing?(): void;
  /** 传了才显示键盘图标（安卓平板），点击开关 App 内键盘。 */
  onToggleKeyboard?: (() => void) | undefined;
  placeholder: string;
  testID: string;
  value: string;
}>) {
  usePosThemeVersion();
  const onManualInputFocusChange = useContext(ManualInputFocusContext);
  // 记录本输入框当前是否聚焦：聚焦中被卸载（如阶段切换换了整棵树）时不会触发 onBlur，
  // 卸载清理里补一次「失焦」，否则路由会一直认为有输入框占着焦点、HID 全局捕获永远不恢复。
  const focusedRef = useRef(false);
  const focusChangeRef = useRef(onManualInputFocusChange);
  focusChangeRef.current = onManualInputFocusChange;
  useEffect(
    () => () => {
      if (focusedRef.current) {
        focusedRef.current = false;
        focusChangeRef.current?.(false);
      }
    },
    [],
  );
  return (
    <View style={[styles.inputGroup, fill && styles.inputGroupFill]}>
      {hideLabel ? null : <Text style={styles.inputLabel}>{label}</Text>}
      <View style={[styles.inputBox, !editable && styles.inputBoxDisabled]}>
        {icon ? (
          <MaterialCommunityIcons
            accessible={false}
            color={editable ? posColors.ink : posColors.disabledInk}
            name={icon}
            size={24}
          />
        ) : null}
        <PosKeyboardAwareTextInput
          accessibilityLabel={label}
          autoCapitalize="none"
          autoCorrect={false}
          editable={editable}
          keyboardType={keyboardType}
          onBlur={() => {
            focusedRef.current = false;
            onManualInputFocusChange?.(false);
          }}
          onChangeText={onChangeText}
          onFocus={() => {
            focusedRef.current = true;
            onManualInputFocusChange?.(true);
          }}
          onSubmitEditing={onSubmitEditing}
          placeholder={placeholder}
          placeholderTextColor={posColors.placeholder}
          returnKeyType="done"
          showSoftInputOnFocus={!keyboardActive}
          style={styles.input}
          testID={testID}
          value={value}
        />
        {onToggleKeyboard ? (
          <PosPressable
            accessibilityLabel={keyboardLabel ?? label}
            accessibilityRole="button"
            accessibilityState={{ disabled: !editable, selected: keyboardActive }}
            disabled={!editable}
            hitSlop={8}
            onPress={onToggleKeyboard}
            sound="navigate"
            style={styles.inputClear}
            testID={`${testID}-keyboard`}
          >
            <MaterialCommunityIcons
              accessible={false}
              color={
                !editable
                  ? posColors.disabledInk
                  : keyboardActive
                    ? posColors.accent
                    : posColors.mutedInk
              }
              name="keyboard-outline"
              size={26}
            />
          </PosPressable>
        ) : null}
        {clearLabel && value.length > 0 ? (
          <PosPressable
            accessibilityLabel={clearLabel}
            accessibilityRole="button"
            accessibilityState={{ disabled: !editable }}
            disabled={!editable}
            hitSlop={8}
            onPress={() => onChangeText("")}
            sound="navigate"
            style={styles.inputClear}
            testID={`${testID}-clear`}
          >
            <MaterialCommunityIcons
              accessible={false}
              color={editable ? posColors.mutedInk : posColors.disabledInk}
              name="close-circle"
              size={22}
            />
          </PosPressable>
        ) : null}
      </View>
    </View>
  );
}

/** 黄 / 红提示条：图标 + 一段文字，testID 落在文字上。 */
function Notice({
  icon,
  testID,
  text,
  tone,
}: Readonly<{
  icon: PosIconName;
  testID: string;
  text: string;
  tone: "warning" | "danger";
}>) {
  usePosThemeVersion();
  const danger = tone === "danger";
  return (
    <View
      style={[styles.notice, danger ? styles.noticeDanger : styles.noticeWarning]}
    >
      <MaterialCommunityIcons
        accessible={false}
        color={danger ? posColors.red : posColors.yellowInk}
        name={icon}
        size={22}
      />
      <Text
        style={[
          styles.noticeText,
          danger ? styles.noticeTextDanger : styles.noticeTextWarning,
        ]}
        testID={testID}
      >
        {text}
      </Text>
    </View>
  );
}

/** 优先退款方式：68 高的大块单选，整块都是点击区。 */
function MethodTile({
  active,
  badge,
  label,
  method,
  onPress,
  testID,
}: Readonly<{
  active: boolean;
  badge: string | null;
  label: string;
  method: ReturnTenderMethod;
  onPress(): void;
  testID: string;
}>) {
  usePosThemeVersion();
  const visual = RETURN_METHOD_ICON[method];
  return (
    <PosPressable
      accessibilityLabel={badge ? `${label} · ${badge}` : label}
      accessibilityRole="radio"
      accessibilityState={{ checked: active }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.methodTile,
        active && styles.methodTileActive,
        pressed && styles.pressed,
      ]}
      testID={testID}
    >
      <MaterialCommunityIcons
        accessible={false}
        color={posColors[visual.color]}
        name={visual.icon}
        size={28}
      />
      <Text numberOfLines={1} style={styles.methodTileText}>
        {label}
      </Text>
      {badge ? (
        <PosPill label={badge} style={styles.methodTileBadge} tone="accent" />
      ) : null}
    </PosPressable>
  );
}

/** 商品行的 −/＋：52×52。 */
function StepButton({
  accessibilityLabel,
  disabled,
  icon,
  onPress,
  testID,
}: Readonly<{
  accessibilityLabel: string;
  disabled: boolean;
  icon: "minus" | "plus";
  onPress(): void;
  testID: string;
}>) {
  usePosThemeVersion();
  return (
    <PosPressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.stepButton,
        disabled && styles.stepButtonDisabled,
        pressed && !disabled && styles.pressed,
      ]}
      testID={testID}
    >
      <MaterialCommunityIcons
        accessible={false}
        color={disabled ? posColors.disabledInk : posColors.ink}
        name={icon}
        size={28}
      />
    </PosPressable>
  );
}

function errorText(
  t: (key: ReturnCopyKey) => string,
  code: `RETURN_${string}`,
  requiredVoucherRefundCents: number,
): string {
  // 本次须退代金券时，联网与额度不足两类错误都源于代金券占比约束，给出可操作的说明。
  if (requiredVoucherRefundCents > 0) {
    if (code === "RETURN_ONLINE_REQUIRED") return t("voucherFunded.onlineRequired");
    if (code === "RETURN_CAPACITY_EXCEEDED") return t("voucherFunded.capacityExceeded");
  }
  return t(`error.${code}` as ReturnCopyKey);
}

export function parsePositiveAudCents(value: string): number | null {
  const match = /^\s*(\d+)(?:\.(\d{1,2}))?\s*$/.exec(value);
  if (!match) return null;
  const whole = Number(match[1] ?? "0");
  const fraction = Number((match[2] ?? "").padEnd(2, "0"));
  const cents = whole * 100 + fraction;
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

function formatAud(cents: number, locale: ReturnLocale): string {
  return new Intl.NumberFormat(locale === "zh" ? "zh-AU" : "en-AU", {
    style: "currency",
    currency: "AUD",
  }).format(cents / 100);
}

const styles = createPosStyles((colors) => ({
  modeSwitch: {
    width: 340,
  },
  workspace: {
    flex: 1,
    flexDirection: "row",
    gap: 12,
    minHeight: 0,
    padding: 12,
  },
  mainColumn: {
    flex: 1,
    gap: 10,
    minWidth: 0,
  },
  sideColumn: {
    flexShrink: 0,
    gap: 10,
    width: 380,
  },
  editorScroll: {
    flexGrow: 0,
  },
  lookupRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 10,
  },
  lookupButton: {
    height: 60,
    minHeight: 60,
    minWidth: 150,
  },
  noReceiptPanel: {
    gap: 10,
  },
  amountInput: {
    width: 190,
  },
  inputGroup: {
    gap: 5,
  },
  inputGroupFill: {
    flex: 1,
    minWidth: 0,
  },
  inputLabel: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "800",
  },
  inputBox: {
    height: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    borderColor: colors.borderStrong,
    borderWidth: 1.5,
    borderRadius: 10,
    backgroundColor: colors.surface,
  },
  // 清除按钮：与专项商品搜索框的清除键同一做法（44pt 最小触控区 + hitSlop 8）。
  inputClear: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: RETURN_MIN_TOUCH_TARGET,
    minWidth: RETURN_MIN_TOUCH_TARGET,
  },
  inputBoxDisabled: {
    borderColor: colors.disabledBorder,
    backgroundColor: colors.disabledSurface,
  },
  input: {
    flex: 1,
    alignSelf: "stretch",
    minWidth: 0,
    padding: 0,
    color: colors.ink,
    fontSize: 17,
    fontWeight: "700",
  },
  orderBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderColor: colors.greenBorder,
    borderWidth: 1.5,
    borderRadius: 10,
    backgroundColor: colors.greenSoft,
  },
  orderTitle: {
    flex: 1,
    color: colors.green,
    fontSize: 15,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
  },
  orderSourcePill: {
    alignSelf: "center",
    backgroundColor: colors.surface,
  },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderWidth: 1.5,
    borderRadius: 10,
  },
  noticeWarning: {
    borderColor: colors.yellowBorder,
    backgroundColor: colors.yellowSoft,
  },
  noticeDanger: {
    borderColor: colors.redBorder,
    backgroundColor: colors.redSoft,
  },
  noticeText: {
    flex: 1,
    fontSize: 14,
    fontWeight: "700",
    lineHeight: 20,
  },
  noticeTextWarning: {
    color: colors.yellowInk,
  },
  noticeTextDanger: {
    color: colors.red,
  },
  sectionHeader: {
    minHeight: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionLabel: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "900",
    letterSpacing: 1,
  },
  lineScroll: {
    flex: 1,
  },
  lineList: {
    gap: 6,
    paddingBottom: 4,
  },
  lineRow: {
    minHeight: 92,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderColor: colors.border,
    borderWidth: 1.5,
    borderRadius: 10,
    backgroundColor: colors.surface,
  },
  // 已选中要退的行：主操作色粗描边 + 浅底；内边距各减 1 抵消加粗的描边，避免行内容跳动。
  lineRowSelected: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderColor: colors.accent,
    borderWidth: 2.5,
    backgroundColor: colors.selectedSurface,
  },
  lineIdentity: {
    flex: 1,
    minWidth: 0,
  },
  lineName: {
    color: colors.ink,
    fontSize: 16,
    fontWeight: "900",
  },
  lineMeta: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontVariant: ["tabular-nums"],
    fontWeight: "600",
    marginTop: 3,
  },
  stepperColumn: {
    alignItems: "center",
    flexShrink: 0,
    gap: 4,
  },
  stepper: {
    flexDirection: "row",
    alignItems: "center",
  },
  stepperValue: {
    width: 52,
    textAlign: "center",
    color: colors.ink,
    fontSize: 22,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  stepButton: {
    width: 52,
    height: 52,
    alignItems: "center",
    justifyContent: "center",
    borderColor: colors.borderStrong,
    borderWidth: 1.5,
    borderRadius: 10,
    backgroundColor: colors.surface,
  },
  stepButtonDisabled: {
    borderColor: colors.disabledBorder,
    backgroundColor: colors.disabledSurface,
  },
  quantityCaption: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontVariant: ["tabular-nums"],
    fontWeight: "700",
    textAlign: "center",
  },
  lineAmountColumn: {
    width: 96,
    alignItems: "flex-end",
    flexShrink: 0,
  },
  lineAmount: {
    color: colors.ink,
    fontSize: 18,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    textAlign: "right",
  },
  lineAmountIdle: {
    color: colors.disabledInk,
  },
  lineAmountLabel: {
    color: colors.mutedInk,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 2,
  },
  emptyLines: {
    alignItems: "center",
    gap: 10,
    padding: 28,
    borderColor: colors.border,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderRadius: 10,
  },
  emptyText: {
    textAlign: "center",
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
  card: {
    gap: 6,
    padding: 14,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  planCard: {
    flex: 1,
    minHeight: 0,
    padding: 0,
  },
  planContent: {
    gap: 8,
    padding: 14,
  },
  capacityHint: {
    color: colors.mutedInk,
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 20,
  },
  capacityRow: {
    color: colors.ink,
    fontSize: 17,
    fontVariant: ["tabular-nums"],
    fontWeight: "800",
    lineHeight: 30,
  },
  totalRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  totalLabel: {
    color: colors.mutedInk,
    fontSize: 16,
    fontWeight: "800",
  },
  total: {
    flex: 1,
    color: colors.ink,
    fontSize: 40,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
    letterSpacing: -1,
    lineHeight: 46,
    textAlign: "right",
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
  },
  fieldLabel: {
    color: colors.mutedInk,
    fontSize: 13,
    fontWeight: "800",
  },
  methodList: {
    gap: 8,
  },
  methodTile: {
    height: 68,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    borderColor: colors.border,
    borderWidth: 1.5,
    borderRadius: 10,
    backgroundColor: colors.surface,
  },
  methodTileActive: {
    paddingHorizontal: 13,
    borderColor: colors.accent,
    borderWidth: 2.5,
    backgroundColor: colors.selectedSurface,
  },
  methodTileText: {
    flex: 1,
    color: colors.ink,
    fontSize: 17,
    fontWeight: "900",
  },
  methodTileBadge: {
    alignSelf: "center",
  },
  rule: {
    color: colors.mutedInk,
    fontSize: 12.5,
    fontWeight: "600",
    lineHeight: 18,
  },
  pressed: {
    opacity: 0.72,
  },
  statusBody: {
    flex: 1,
    padding: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  statusMark: {
    width: 96,
    height: 96,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 48,
    marginBottom: 20,
  },
  statusSuccess: {
    backgroundColor: colors.greenSoft,
  },
  statusDanger: {
    backgroundColor: colors.redSoft,
  },
  statusWarning: {
    backgroundColor: colors.yellowSoft,
  },
  statusWaiting: {
    backgroundColor: colors.blueSoft,
  },
  statusTitle: {
    color: colors.ink,
    fontSize: 30,
    fontWeight: "900",
    textAlign: "center",
  },
  statusHint: {
    maxWidth: 640,
    marginTop: 10,
    color: colors.mutedInk,
    fontSize: 17,
    fontWeight: "600",
    lineHeight: 25,
    textAlign: "center",
  },
  statusSecondary: {
    marginTop: 12,
    color: colors.green,
    fontSize: 30,
    fontVariant: ["tabular-nums"],
    fontWeight: "900",
  },
  statusAction: {
    marginTop: 22,
    minWidth: 320,
  },
  statusActionCompact: {
    marginTop: 14,
  },
  statusMarkCompact: {
    width: 72,
    height: 72,
    borderRadius: 36,
    marginBottom: 12,
  },
  statusTitleCompact: {
    fontSize: 26,
  },
  /** 说明文字（如「可以先离开继续收银」「此退款由 X 发起」）：普通字号，不借用金额的 30 号大字。 */
  statusNote: {
    maxWidth: 520,
    marginTop: 12,
    color: colors.green,
    fontSize: 16,
    fontWeight: "700",
    lineHeight: 23,
    textAlign: "center",
  },
  /** 分栏：左栏状态与按钮、右栏主管结案；整体居中，宽屏（平板横屏）一屏放下。 */
  statusSplitContent: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 24,
  },
  statusSplit: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    width: "100%",
    maxWidth: 1180,
    gap: 32,
  },
  statusSplitMain: {
    flex: 1,
    alignItems: "center",
  },
  statusSplitSide: {
    width: 500,
  },
  resolutionCardFlush: {
    marginTop: 0,
    maxWidth: undefined,
  },
  statusScroll: {
    flex: 1,
    alignSelf: "stretch",
  },
  statusScrollContent: {
    alignItems: "center",
    padding: 24,
  },
  resolutionCard: {
    alignSelf: "center",
    width: "100%",
    maxWidth: 640,
    marginTop: 20,
    padding: 16,
    gap: 12,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 12,
    backgroundColor: colors.surface,
  },
  resolutionTitle: {
    color: colors.ink,
    fontSize: 19,
    fontWeight: "900",
  },
  resolutionHint: {
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
  },
  resolutionNotice: {
    padding: 12,
    color: colors.green,
    backgroundColor: colors.greenSoft,
    borderRadius: 10,
    fontSize: 15,
    fontWeight: "700",
  },
  resolutionActions: {
    flexDirection: "row",
    gap: 10,
  },
  statusError: {
    maxWidth: 640,
    marginTop: 16,
    padding: 12,
    color: colors.red,
    backgroundColor: colors.redSoft,
    borderRadius: 10,
    fontSize: 15,
    fontWeight: "700",
    lineHeight: 22,
    textAlign: "center",
  },
}));

/** 摘要后缀“  时间  收银员”（对齐 WPF #701：订单 #单号  时间  收银员）；缺失的部分省略。 */
function formatOrderMeta(
  soldAtIso: string | null | undefined,
  cashierName: string | null | undefined,
): string {
  const parts: string[] = [];
  const sold = soldAtIso ? new Date(soldAtIso) : null;
  if (sold && Number.isFinite(sold.getTime())) {
    const pad = (value: number) => String(value).padStart(2, "0");
    parts.push(
      `${sold.getFullYear()}-${pad(sold.getMonth() + 1)}-${pad(sold.getDate())} ${pad(sold.getHours())}:${pad(sold.getMinutes())}`,
    );
  }
  const cashier = cashierName?.trim();
  if (cashier) parts.push(cashier);
  return parts.length > 0 ? `  ${parts.join("  ")}` : "";
}
