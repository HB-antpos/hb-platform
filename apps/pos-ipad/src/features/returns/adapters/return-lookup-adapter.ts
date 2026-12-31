import {
  ReturnFeatureError,
  type NoReceiptReturnItem,
  type OriginalReturnTenderCapacity,
  type ReceiptReturnContext,
  type ReceiptReturnLine,
  type ReturnTenderMethod,
  type VoucherFundedRefundBasis,
} from "@hb/pos-domain/features/returns/return-domain";
import type { ReturnLookupPort } from "@hb/pos-domain/features/returns/return-workflow";

import {
  HbposApiError,
  type HbposEnvelope,
  type HbposTransport,
  isHbposApiUnreachable,
  unwrapHbposEnvelope,
} from "@/core/api/hbpos-api";
import { reportSwallowedError } from "@/core/logging/swallowed-error-log";
import {
  normalizeLineSyncProvenance,
  type LineSyncProvenance,
} from "@hb/pos-domain/core/contracts/line-sync-provenance";
import {
  printableItemNumber,
  printableProductName,
} from "@hb/pos-domain/core/contracts/product-display-name";
import type { components } from "@hb/pos-api-client/openapi";
import type {
  LocalReturnRecord,
  LocalReturnRecordReader,
} from "@hb/pos-db/core/db/sqlite-local-return-records";
import { parseZellerPayment } from "@hb/pos-payments-core/features/payments/zeller/zeller-payment-reference";

type OrderHistoryQueryResponse =
  components["schemas"]["OrderHistoryQueryResponse"];
type OrderReturnContextDto =
  components["schemas"]["OrderReturnContextDto"];
type OrderHistoryLineDto =
  components["schemas"]["OrderHistoryLineDto"];
type OrderReturnPaymentCapacityDto =
  components["schemas"]["OrderReturnPaymentCapacityDto"];
type CardTransactionDto = components["schemas"]["CardTransactionDto"];

export type ReturnHistorySearchInput = Readonly<{
  storeCode: string;
  keyword: string;
  take: number;
}>;

/** 远端端口只暴露查询合同；网络错误分类仍由 HbposApiError 保留。 */
export interface ReturnHistoryApiPort {
  search(input: ReturnHistorySearchInput): Promise<OrderHistoryQueryResponse>;
  getReturnContext(orderGuid: string): Promise<OrderReturnContextDto | null>;
}

export class HbposReturnHistoryApi implements ReturnHistoryApiPort {
  public constructor(private readonly transport: HbposTransport) {}

  public async search(
    input: ReturnHistorySearchInput,
  ): Promise<OrderHistoryQueryResponse> {
    const response = await this.transport.request<
      HbposEnvelope<OrderHistoryQueryResponse>
    >({
      method: "GET",
      url: "/api/v1/orders/history",
      params: {
        storeCode: input.storeCode,
        keyword: input.keyword,
        take: input.take,
      },
    });
    return unwrapHbposEnvelope(response.data);
  }

  public async getReturnContext(
    orderGuid: string,
  ): Promise<OrderReturnContextDto | null> {
    const response = await this.transport.request<
      HbposEnvelope<OrderReturnContextDto | null>
    >({
      method: "GET",
      url: `/api/v1/orders/history/${encodeURIComponent(orderGuid)}/return-context`,
    });
    return unwrapNullableEnvelope(response.data);
  }
}

export type ProtectedTenderCapacityMaterial = Readonly<{
  sourceKey: string;
  method: ReturnTenderMethod;
  originalOrderGuid: string;
  remainingCents: number;
  /**
   * 该字段只能交给加密 Vault，不能写入 ReceiptReturnContext、日志或 UI 状态。
   */
  protectedProviderMaterial: Readonly<{
    reference: string | null;
    cardTransactions: readonly CardTransactionDto[];
  }>;
}>;

export type ReturnCapacityVaultInput = Readonly<{
  storeCode: string;
  originalOrderGuid: string;
  loadedFrom: "remote" | "local";
  capacities: readonly ProtectedTenderCapacityMaterial[];
}>;

export type ProtectedReturnCapacityHandle = Readonly<{
  sourceKey: string;
  capacityId: string;
  /** Vault 已扣减后的真实余额。 */
  remainingCents: number;
  /** 仅现金容量允许生成可离线验证的一次性证据。 */
  offlineCashEvidenceId: string | null;
}>;

/**
 * 实现必须在一个受保护的耐久事务中保存整批原支付引用和现金证据。
 * 返回前若事务未提交，必须抛错，不能产出任何公开 capacityId。
 */
export interface ReturnCapacityVaultPort {
  protect(
    input: ReturnCapacityVaultInput,
  ): Promise<readonly ProtectedReturnCapacityHandle[]>;
}

export type LocalReceiptReturnSnapshot = Readonly<{
  storeCode: string;
  originalOrderGuid: string;
  receiptLabel: string;
  /** 原单售出时间与收银员，供退货页摘要显示（对齐 WPF #701）。 */
  soldAtIso?: string | null;
  cashierName?: string | null;
  lines: readonly ReceiptReturnLine[];
  capacities: readonly ProtectedTenderCapacityMaterial[];
  /** 原单全部支付（含代金券）的原始付款额口径；缺省视为无法取得，不额外约束。 */
  voucherFundedBasis?: VoucherFundedRefundBasis | null;
}>;

export interface LocalReturnOrderLookupPort {
  findSameStore(input: Readonly<{
    storeCode: string;
    query: string;
  }>): Promise<LocalReceiptReturnSnapshot | null>;
}

export type LocalReturnCatalogItem = Readonly<{
  storeCode: string;
  productCode: string;
  itemNumber: string | null;
  lookupCode: string;
  displayName: string;
  retailPriceCents: number;
  syncProvenance: LineSyncProvenance;
}>;

/** Port 必须查询当前 active 本地目录快照，不能静默调用远端目录。 */
export interface LocalReturnCatalogPort {
  findExactMatches(input: Readonly<{
    storeCode: string;
    query: string;
  }>): Promise<readonly LocalReturnCatalogItem[]>;
  search(input: Readonly<{
    storeCode: string;
    query: string;
    limit: number;
  }>): Promise<readonly LocalReturnCatalogItem[]>;
}

/** POS API 断线时，直接向 Square 核对并退回原卡。 */
export type SquareOfflineRefundPort = Readonly<{
  /** 总部开关和本机开关都打开。 */
  isEnabled(): boolean;
  /** 直接问 Square：这笔付款是不是本机收的、剩下的钱够不够退。任何一条核对不上都是 false。 */
  canRefundToCard(input: Readonly<{ paymentId: string; remainingCents: number }>): Promise<boolean>;
}>;

export type ReturnLookupAdapterOptions = Readonly<{
  storeCode: string;
  historyApi: ReturnHistoryApiPort;
  localOrders: LocalReturnOrderLookupPort;
  localCatalog: LocalReturnCatalogPort;
  capacityVault: ReturnCapacityVaultPort;
  /**
   * 本机已提交的退货明细读取器（对齐 WPF #683）：在线查单合并尚未同步成功的退货，
   * 本地降级时扣掉本机全部已退数量；缺省时保持旧行为（仅由退货账本在执行时兜底）。
   */
  localReturnRecords?: LocalReturnRecordReader | undefined;
  /**
   * 本机现在能不能用 Zeller 刷卡机把钱退回原卡（已选 Zeller 通道）。每次查单时现读，
   * 缺省或返回 false 时 Zeller 原付款只能现金 / 代金券代替退款。
   */
  zellerOriginalRefundAvailable?: (() => boolean) | undefined;
  /** 缺省或没打开时，断线查到的卡付款一律只能现金 / 代金券代替退款。 */
  squareOfflineRefund?: SquareOfflineRefundPort | undefined;
  createOpaqueId(kind: "selection" | "source"): string;
}>;

/**
 * WPF 等价退货查询：
 * 关键字先解析 orderGuid，否则远端 history → return-context；
 * 仅传输故障允许回退同门店本地订单，并强制标记 return records 可能过期。
 * Square 直连打开时，网关替 POS API 回的 5xx 也算断线。
 */
export class ReturnLookupAdapter implements ReturnLookupPort {
  private readonly storeCode: string;

  public constructor(private readonly options: ReturnLookupAdapterOptions) {
    this.storeCode = requiredText(options.storeCode);
  }

  public async lookupReceipt(
    query: string,
  ): Promise<ReceiptReturnContext | null> {
    const normalizedQuery = query.trim();
    if (!normalizedQuery) {
      throw new ReturnFeatureError("RETURN_QUERY_REQUIRED");
    }

    try {
      const orderGuid = isGuid(normalizedQuery)
        ? normalizedQuery
        : await this.resolveRemoteOrderGuid(normalizedQuery);
      if (!orderGuid) return null;

      const remote = await this.options.historyApi.getReturnContext(orderGuid);
      if (!remote) return null;
      return this.mapRemoteContext(remote);
    } catch (error: unknown) {
      if (
        !isTransportFailure(error) &&
        !(this.options.squareOfflineRefund?.isEnabled() && isHbposApiUnreachable(error))
      ) {
        throw error;
      }

      const local = await this.options.localOrders.findSameStore({
        storeCode: this.storeCode,
        query: normalizedQuery,
      });
      if (!local) throw error;
      return this.mapLocalContext(local);
    }
  }

  public async lookupNoReceiptProduct(
    query: string,
  ): Promise<NoReceiptReturnItem | null> {
    const normalized = query.trim();
    if (!normalized) return null;
    const exact = this.sameStoreCatalogItems(
      await this.options.localCatalog.findExactMatches({
        storeCode: this.storeCode,
        query: normalized,
      }),
    );
    const matches =
      exact.length > 0
        ? exact
        : this.sameStoreCatalogItems(
            await this.options.localCatalog.search({
              storeCode: this.storeCode,
              query: normalized,
              limit: 8,
            }),
          );
    const item = matches.find(
      (candidate) => candidate.lookupCode.trim().toUpperCase() !== "OPENITEM",
    );
    return item ? this.mapNoReceiptItem(item, "no-receipt-product") : null;
  }

  public async createNoReceiptOpenItem(input: Readonly<{
    displayName: string;
    unitRefundCents: number;
  }>): Promise<NoReceiptReturnItem | null> {
    const displayName = input.displayName.trim();
    assertPositiveCents(input.unitRefundCents);
    if (!displayName) {
      throw new ReturnFeatureError("RETURN_OPEN_ITEM_INVALID");
    }

    const matches = this.sameStoreCatalogItems(
      await this.options.localCatalog.findExactMatches({
        storeCode: this.storeCode,
        query: "OPENITEM",
      }),
    ).filter((item) => item.lookupCode.trim().toUpperCase() === "OPENITEM");
    if (matches.length === 0) return null;
    if (matches.length !== 1) {
      throw new ReturnFeatureError("RETURN_OPEN_ITEM_INVALID");
    }

    return {
      ...this.mapNoReceiptItem(matches[0]!, "no-receipt-open-item"),
      displayName,
      unitRefundCents: input.unitRefundCents,
    };
  }

  private async resolveRemoteOrderGuid(
    keyword: string,
  ): Promise<string | null> {
    const response = await this.options.historyApi.search({
      storeCode: this.storeCode,
      keyword,
      take: 1,
    });
    const summary = (response.orders ?? []).find(
      (candidate) =>
        sameStore(candidate.storeCode, this.storeCode) &&
        typeof candidate.orderGuid === "string" &&
        candidate.orderGuid.trim().length > 0,
    );
    return summary?.orderGuid?.trim() ?? null;
  }

  /**
   * 读取本机针对原单已提交的退货。读取失败返回 null，由调用方按「记录可能过期」处理，
   * 不让查单整体失败（退货账本在执行时仍会按本机容量表兜底）。
   */
  private async readLocalReturnRecords(
    originalOrderGuid: string,
    unsyncedOnly: boolean,
  ): Promise<readonly LocalReturnRecord[] | null> {
    const reader = this.options.localReturnRecords;
    if (!reader) return [];
    try {
      return await reader.listForOriginalOrder({
        originalOrderGuid,
        unsyncedOnly,
      });
    } catch (error) {
      // 读失败按「记录可能过期」继续查单；原始异常写中心日志。
      reportSwallowedError({
        area: "return",
        action: "read-local-return-records",
        error,
        context: { unsyncedOnly },
      });
      return null;
    }
  }

  private async mapRemoteContext(
    context: OrderReturnContextDto,
  ): Promise<ReceiptReturnContext> {
    const order = context.order;
    if (
      !order ||
      !sameStore(order.storeCode, this.storeCode) ||
      !order.orderGuid
    ) {
      throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
    }
    const originalOrderGuid = requiredText(order.orderGuid);
    const returnedByDetail = new Map<string, number>();
    for (const record of context.returnRecords ?? []) {
      if (
        record.originalOrderGuid &&
        record.originalOrderGuid !== originalOrderGuid
      ) {
        continue;
      }
      const detailGuid = record.originalOrderDetailGuid?.trim();
      if (!detailGuid) continue;
      const quantity = assertWholeQuantity(record.returnQuantity ?? 0, true);
      returnedByDetail.set(
        detailGuid,
        safeAdd(returnedByDetail.get(detailGuid) ?? 0, quantity),
      );
    }

    const remainingByDetail = new Map<string, number>();
    for (const capacity of context.lineCapacities ?? []) {
      const detailGuid = capacity.originalOrderLineGuid?.trim();
      if (!detailGuid) continue;
      remainingByDetail.set(
        detailGuid,
        decimalAmountToCents(capacity.remainingAmount ?? 0),
      );
    }

    // 服务端的退货记录只覆盖已同步的退货单；本机尚未上传成功的退货要补进来，
    // 否则同一件商品在同步窗口内会显示可退而被重复选中（WPF #683）。
    // 服务端已有记录的退货单（上传成功但本机状态还没回写）以服务端为准，避免重复计数。
    const localRecords = await this.readLocalReturnRecords(
      originalOrderGuid,
      true,
    );
    if (localRecords) {
      const knownReturnOrders = new Set(
        (context.returnRecords ?? [])
          .map((record) => record.returnOrderGuid?.trim().toLowerCase())
          .filter((guid): guid is string => Boolean(guid)),
      );
      for (const record of localRecords) {
        if (knownReturnOrders.has(record.returnOrderGuid.toLowerCase())) continue;
        if (record.originalOrderDetailGuid === null) continue;
        returnedByDetail.set(
          record.originalOrderDetailGuid,
          safeAdd(
            returnedByDetail.get(record.originalOrderDetailGuid) ?? 0,
            record.returnQuantity,
          ),
        );
        const remainingCents = remainingByDetail.get(record.originalOrderDetailGuid);
        if (remainingCents !== undefined) {
          remainingByDetail.set(
            record.originalOrderDetailGuid,
            Math.max(0, remainingCents - record.returnAmountCents),
          );
        }
      }
    }

    const lines = (order.lines ?? [])
      .filter((line) => line.kind === undefined || line.kind === 1)
      .map((line) =>
        mapRemoteLine(
          originalOrderGuid,
          line,
          returnedByDetail,
          remainingByDetail,
        ),
      )
      .filter((line): line is ReceiptReturnLine => line !== null);
    // 必须在过滤剩余额为 0 的容量之前计算：已退完的代金券付款仍计入原单代金券占比。
    const voucherFundedBasis = remoteVoucherFundedBasis(
      originalOrderGuid,
      context.paymentCapacities ?? [],
    );
    const materials = this.mapRemoteTenderMaterials(
      originalOrderGuid,
      context.paymentCapacities ?? [],
    );
    // 读不到本机未同步的退货时，其中可能已有退到同一张卡的记录；
    // 此时只允许现金 / 代金券代替退款，不再原路退卡（与 WPF MergeLocalReturnsOrFailClosedAsync 同口径）。
    const tenderCapacities = await this.protectCapacities(
      originalOrderGuid,
      "remote",
      materials,
      localRecords === null,
    );

    return {
      originalOrderGuid,
      receiptLabel: originalOrderGuid,
      soldAtIso: order.soldAt?.trim() || null,
      cashierName: order.cashierName?.trim() || null,
      loadedFrom: "remote",
      // 读不到本机退货时无法保证数量准确，按过期处理（界面会提示）。
      returnRecordsMayBeStale: localRecords === null,
      lines,
      tenderCapacities,
      voucherFundedBasis,
    };
  }

  private async mapLocalContext(
    snapshot: LocalReceiptReturnSnapshot,
  ): Promise<ReceiptReturnContext> {
    if (!sameStore(snapshot.storeCode, this.storeCode)) {
      throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
    }
    const originalOrderGuid = requiredText(snapshot.originalOrderGuid);
    // 本地降级拿不到服务端的任何退货记录：把本机保存的全部退货（含已同步的）都扣掉；
    // 其它设备的退货仍然看不到，所以保持 returnRecordsMayBeStale=true。
    const localRecords = await this.readLocalReturnRecords(originalOrderGuid, false);
    const returnedByDetail = new Map<string, { quantity: number; amountCents: number }>();
    for (const record of localRecords ?? []) {
      if (record.originalOrderDetailGuid === null) continue;
      const prior = returnedByDetail.get(record.originalOrderDetailGuid);
      returnedByDetail.set(record.originalOrderDetailGuid, {
        quantity: safeAdd(prior?.quantity ?? 0, record.returnQuantity),
        amountCents: safeAdd(prior?.amountCents ?? 0, record.returnAmountCents),
      });
    }
    const lines = snapshot.lines
      .map((line) => {
        const returned = returnedByDetail.get(line.originalOrderDetailGuid);
        return {
          ...line,
          availableQuantity: line.availableQuantity - (returned?.quantity ?? 0),
          remainingAmountCents:
            line.remainingAmountCents - (returned?.amountCents ?? 0),
          syncProvenance: normalizeReturnLineSyncProvenance(
            line.syncProvenance,
          ),
        };
      })
      .filter((line) => line.availableQuantity > 0 && line.remainingAmountCents > 0);
    for (const line of lines) {
      if (line.originalOrderGuid !== originalOrderGuid) {
        throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
      }
    }
    // 本地降级看不到服务端与其它设备的退货记录，同一笔卡付款可能已被退过：
    // 卡额度只能现金 / 代金券代替退款，等联网读到完整记录后才能原路退卡（与 WPF DisableCardRefunds 同口径）。
    const substituteOnlyCapacities = await this.protectCapacities(
      originalOrderGuid,
      "local",
      snapshot.capacities,
      true,
    );
    // 例外：Square 的退款记录可以直接问 Square，问清楚的就能原路退。本机退货都读不出来时不例外。
    const tenderCapacities =
      localRecords === null
        ? substituteOnlyCapacities
        : await this.allowVerifiedSquareRefunds(substituteOnlyCapacities, snapshot.capacities);
    return {
      originalOrderGuid,
      receiptLabel: requiredText(snapshot.receiptLabel),
      soldAtIso: snapshot.soldAtIso ?? null,
      cashierName: snapshot.cashierName ?? null,
      loadedFrom: "local",
      returnRecordsMayBeStale: true,
      lines,
      tenderCapacities,
      voucherFundedBasis: snapshot.voucherFundedBasis ?? null,
    };
  }

  private mapRemoteTenderMaterials(
    originalOrderGuid: string,
    capacities: readonly OrderReturnPaymentCapacityDto[],
  ): readonly ProtectedTenderCapacityMaterial[] {
    return capacities.flatMap((capacity, index) => {
      const remainingCents = decimalAmountToCents(
        capacity.remainingAmount ?? 0,
      );
      if (remainingCents <= 0) return [];
      if (
        capacity.originalOrderGuid &&
        capacity.originalOrderGuid !== originalOrderGuid
      ) {
        throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
      }
      return [
        {
          sourceKey: `remote-capacity:${index}`,
          method: mapPaymentMethod(capacity.method),
          originalOrderGuid,
          remainingCents,
          protectedProviderMaterial: {
            reference: capacity.reference?.trim() || null,
            cardTransactions: capacity.cardTransactions ?? [],
          },
        },
      ];
    });
  }

  private async protectCapacities(
    originalOrderGuid: string,
    loadedFrom: "remote" | "local",
    materials: readonly ProtectedTenderCapacityMaterial[],
    cardRefundsDisabled = false,
  ): Promise<readonly OriginalReturnTenderCapacity[]> {
    if (materials.length === 0) return [];
    for (const material of materials) {
      if (material.originalOrderGuid !== originalOrderGuid) {
        throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
      }
      assertPositiveSourceCents(material.remainingCents);
    }

    // 公开上下文只能在此受保护耐久事务成功之后创建。
    const handles = await this.options.capacityVault.protect({
      storeCode: this.storeCode,
      originalOrderGuid,
      loadedFrom,
      capacities: materials,
    });
    const bySource = new Map(
      handles.map((handle) => [handle.sourceKey, handle] as const),
    );
    if (bySource.size !== materials.length || handles.length !== materials.length) {
      throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
    }

    const protectedValues = collectProtectedValues(materials);
    const publicIds = new Set<string>();
    return materials.map((material) => {
      const handle = bySource.get(material.sourceKey);
      if (
        !handle ||
        !handle.capacityId.trim() ||
        !Number.isSafeInteger(handle.remainingCents) ||
        handle.remainingCents < 0 ||
        handle.remainingCents > material.remainingCents ||
        publicIds.has(handle.capacityId) ||
        protectedValues.has(handle.capacityId)
      ) {
        throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
      }
      publicIds.add(handle.capacityId);
      if (handle.offlineCashEvidenceId && material.method !== "cash") {
        throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
      }
      if (
        handle.offlineCashEvidenceId !== null &&
        !handle.offlineCashEvidenceId.trim()
      ) {
        throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
      }
      return {
        capacityId: handle.capacityId,
        originalOrderGuid,
        method: material.method,
        remainingCents: handle.remainingCents,
        offlineCashProof:
          material.method === "cash" && handle.offlineCashEvidenceId
            ? {
                evidenceId: handle.offlineCashEvidenceId,
                capacityId: handle.capacityId,
                originalOrderGuid,
                remainingCents: handle.remainingCents,
              }
            : null,
        // 手工刷卡没有集成刷卡机退款凭据，只能现金或代金券代替退款。
        // Zeller 原付款默认退回原卡；拿不到原交易号，或本机没有启用 Zeller 时，同样只能代替退款。
        ...((cardRefundsDisabled && material.method === "card") ||
        isManualCardReturnMaterial(material) ||
        (isZellerCardReturnMaterial(material) &&
          !this.canRefundToZellerCard(material))
          ? { substituteOnly: true }
          : {}),
      };
    });
  }

  /** 向 Square 核对过、确实还能退的付款，去掉「只能代替退款」；额度数字不变。两个数组逐项对应。 */
  private async allowVerifiedSquareRefunds(
    capacities: readonly OriginalReturnTenderCapacity[],
    materials: readonly ProtectedTenderCapacityMaterial[],
  ): Promise<readonly OriginalReturnTenderCapacity[]> {
    const port = this.options.squareOfflineRefund;
    if (!port?.isEnabled()) return capacities;
    return Promise.all(
      capacities.map(async (capacity, index) => {
        const paymentId = squarePaymentIdOf(materials[index]);
        if (!paymentId || capacity.remainingCents <= 0) return capacity;
        try {
          if (!(await port.canRefundToCard({ paymentId, remainingCents: capacity.remainingCents }))) {
            return capacity;
          }
        } catch (error) {
          // 核对过程出错按核对不上处理，原单照常查出来，用现金或代金券代替。
          reportSwallowedError({
            area: "return",
            action: "verify-square-offline-refund",
            error,
          });
          return capacity;
        }
        const { substituteOnly: _substituteOnly, ...verified } = capacity;
        return verified;
      }),
    );
  }

  /** Zeller 原付款能否原路退回：引用里要有原交易号，并且本机此刻启用着 Zeller。 */
  private canRefundToZellerCard(
    material: ProtectedTenderCapacityMaterial,
  ): boolean {
    if (zellerOriginalPaymentOf(material) === null) return false;
    try {
      return this.options.zellerOriginalRefundAvailable?.() === true;
    } catch (error) {
      // 读不出本机通道状态时按不可用处理：最多是多走一次代替退款，不会把退款发到没配好的刷卡机上。
      reportSwallowedError({
        area: "return",
        action: "read-zeller-refund-availability",
        error,
      });
      return false;
    }
  }

  private sameStoreCatalogItems(
    items: readonly LocalReturnCatalogItem[],
  ): readonly LocalReturnCatalogItem[] {
    if (items.some((item) => !sameStore(item.storeCode, this.storeCode))) {
      throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
    }
    return items;
  }

  private mapNoReceiptItem(
    item: LocalReturnCatalogItem,
    sourceKind: NoReceiptReturnItem["sourceKind"],
  ): NoReceiptReturnItem {
    assertPositiveSourceCents(item.retailPriceCents);
    return {
      sourceKind,
      selectionKey: this.options.createOpaqueId("selection"),
      returnSourceKey: this.options.createOpaqueId("source"),
      productCode: requiredText(item.productCode),
      itemNumber: printableItemNumber(item.itemNumber?.trim() || null),
      lookupCode: requiredText(item.lookupCode),
      displayName: requiredText(printableProductName(item.displayName)),
      unitRefundCents: item.retailPriceCents,
      syncProvenance: normalizeReturnLineSyncProvenance(
        item.syncProvenance,
      ),
    };
  }
}

export function decimalAmountToCents(value: number): number {
  if (!Number.isFinite(value)) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  if (
    !Number.isSafeInteger(rounded) ||
    Math.abs(scaled - rounded) > 0.000_001
  ) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
  return rounded;
}

/**
 * 由原单各支付的原始付款额汇总代金券占比口径（与 WPF VoucherFundedRefundPolicy 一致）。
 * 原始付款额 ≤0 的支付不参与；任一金额非法或付款总额 ≤0 时返回 null（不额外约束）。
 */
export function buildVoucherFundedBasis(
  payments: readonly Readonly<{ isVoucher: boolean; originalCents: number }>[],
): VoucherFundedRefundBasis | null {
  let voucherOriginalCents = 0;
  let paidOriginalCents = 0;
  for (const payment of payments) {
    if (!Number.isSafeInteger(payment.originalCents)) return null;
    if (payment.originalCents <= 0) continue;
    paidOriginalCents += payment.originalCents;
    if (payment.isVoucher) voucherOriginalCents += payment.originalCents;
    if (!Number.isSafeInteger(paidOriginalCents)) return null;
  }
  if (paidOriginalCents <= 0) return null;
  return Object.freeze({ voucherOriginalCents, paidOriginalCents });
}

function remoteVoucherFundedBasis(
  originalOrderGuid: string,
  capacities: readonly OrderReturnPaymentCapacityDto[],
): VoucherFundedRefundBasis | null {
  const payments: { isVoucher: boolean; originalCents: number }[] = [];
  for (const capacity of capacities) {
    // 明确属于其他原单的支付不计入本单占比。
    if (
      capacity.originalOrderGuid &&
      capacity.originalOrderGuid !== originalOrderGuid
    ) {
      continue;
    }
    const originalAmount = capacity.originalAmount;
    if (typeof originalAmount !== "number") return null;
    let originalCents: number;
    try {
      originalCents = decimalAmountToCents(originalAmount);
    } catch {
      return null;
    }
    payments.push({ isVoucher: capacity.method === 3, originalCents });
  }
  return buildVoucherFundedBasis(payments);
}

function mapRemoteLine(
  originalOrderGuid: string,
  line: OrderHistoryLineDto,
  returnedByDetail: ReadonlyMap<string, number>,
  remainingByDetail: ReadonlyMap<string, number>,
): ReceiptReturnLine | null {
  const detailGuid = line.orderLineGuid?.trim();
  if (!detailGuid) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
  const originalQuantity = assertWholeQuantity(line.quantity ?? 0, false);
  const returnedQuantity = returnedByDetail.get(detailGuid) ?? 0;
  const availableQuantity = originalQuantity - returnedQuantity;
  if (!Number.isSafeInteger(availableQuantity) || availableQuantity <= 0) {
    return null;
  }

  const originalAmountCents = decimalAmountToCents(line.actualAmount ?? 0);
  if (originalAmountCents <= 0) return null;
  const unitRefundCents = roundRatioAwayFromZero(
    originalAmountCents,
    originalQuantity,
  );
  const remainingAmountCents =
    remainingByDetail.get(detailGuid) ??
    Math.max(
      0,
      originalAmountCents -
        safeMultiply(unitRefundCents, returnedQuantity),
    );
  if (remainingAmountCents <= 0) return null;

  // WPF ReceiptReturnOrderLineViewModel 对历史行固定使用 ProductBase(0)，
  // referenceCode 仅来自原单 DTO；这是兼容映射，绝不按当前目录反推售卖来源。
  const syncProvenance = normalizeReturnLineSyncProvenance({
    referenceCode: line.referenceCode?.trim() || null,
    priceSource: 0,
  });
  return {
    selectionKey: `receipt-line:${detailGuid}`,
    originalOrderGuid,
    originalOrderDetailGuid: detailGuid,
    returnSourceKey:
      line.returnSourceKey?.trim() ||
      `receipt:${originalOrderGuid}:${detailGuid}`,
    productCode: requiredText(line.productCode),
    itemNumber: printableItemNumber(line.itemNumber?.trim() || null),
    lookupCode: requiredText(line.lookupCode),
    displayName: requiredText(printableProductName(line.displayName)),
    availableQuantity,
    unitRefundCents,
    remainingAmountCents,
    syncProvenance,
  };
}

function mapPaymentMethod(
  method: components["schemas"]["PaymentMethodKind"] | undefined,
): ReturnTenderMethod {
  if (method === 1) return "cash";
  if (method === 2) return "card";
  if (method === 3) return "voucher";
  throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
}

function unwrapNullableEnvelope<T>(envelope: HbposEnvelope<T | null>): T | null {
  if (envelope.success !== true) {
    return unwrapHbposEnvelope(envelope);
  }
  return envelope.data ?? null;
}

const MANUAL_CARD_REFERENCE_PREFIX = "MANUAL:";
const MANUAL_CARD_PROCESSOR = "Manual";

/**
 * 与 WPF ManualCardPaymentReference.IsManualRefundSource 口径一致：
 * 独立刷卡机人工确认的刷卡（引用 MANUAL: 前缀或处理器 Manual）不能经集成刷卡机原路退回。
 */
export function isManualCardReturnMaterial(
  material: ProtectedTenderCapacityMaterial,
): boolean {
  if (material.method !== "card") return false;
  const reference = material.protectedProviderMaterial.reference?.trim() ?? "";
  return (
    reference.toUpperCase().startsWith(MANUAL_CARD_REFERENCE_PREFIX) ||
    material.protectedProviderMaterial.cardTransactions.some(
      (transaction) =>
        typeof transaction.processor === "string" &&
        transaction.processor.trim().toLowerCase() ===
          MANUAL_CARD_PROCESSOR.toLowerCase(),
    )
  );
}

const ZELLER_REFERENCE_PREFIXES = ["ZELLER:", "ZELLERRF:"] as const;
const ZELLER_PROCESSOR = "Zeller";

/**
 * 与 WPF ZellerPaymentReference.IsZeller 口径一致：引用以 ZELLER: / ZELLERRF: 开头（含主管确认、
 * 没有交易号的未核实格式，以及损坏的 Zeller 引用——格式错误也不能回退成别的刷卡通道），或处理器为 Zeller。
 *
 * 中文注释：是不是 Zeller 的单，和能不能原路退回是两件事。这里只回答前者；
 * 能否原路退回见 zellerOriginalPaymentOf（要有原交易号）以及本机是否启用了 Zeller。
 */
export function isZellerCardReturnMaterial(
  material: ProtectedTenderCapacityMaterial,
): boolean {
  if (material.method !== "card") return false;
  const reference = (
    material.protectedProviderMaterial.reference?.trim() ?? ""
  ).toUpperCase();
  return (
    ZELLER_REFERENCE_PREFIXES.some((prefix) => reference.startsWith(prefix)) ||
    material.protectedProviderMaterial.cardTransactions.some(
      (transaction) =>
        typeof transaction.processor === "string" &&
        transaction.processor.trim().toLowerCase() ===
          ZELLER_PROCESSOR.toLowerCase(),
    )
  );
}

/**
 * Zeller 原付款的原交易号与原付款引用。与 WPF ZellerPaymentReference.TryGetOriginalTransactionUuid 口径一致：
 * 只有格式完整的 ZELLER:{HBZ-…}:{transactionUuid} 才取得出原交易号；主管确认、没有交易号的未核实引用，
 * 以及损坏的引用都返回 null，这类单只能代替退款。
 *
 * 中文注释：originalReference 原样保留服务端给的写法（只去首尾空白）。退货单上传时服务端按这个引用
 * 找原付款扣减可退额度，不能在本机改写。
 */
export function zellerOriginalPaymentOf(
  material: ProtectedTenderCapacityMaterial,
): Readonly<{ transactionUuid: string; originalReference: string }> | null {
  if (material.method !== "card") return null;
  const originalReference =
    material.protectedProviderMaterial.reference?.trim() ?? "";
  const parsed = parseZellerPayment(originalReference);
  return parsed === null
    ? null
    : { transactionUuid: parsed.transactionUuid, originalReference };
}

/** 本地原单的 Square 付款号；不是 Square 卡付款返回 null。 */
function squarePaymentIdOf(
  material: ProtectedTenderCapacityMaterial | undefined,
): string | null {
  return material?.method === "card"
    ? (/^SQ:([^:\s]+)$/u.exec(material.protectedProviderMaterial.reference ?? "")?.[1] ?? null)
    : null;
}

function isTransportFailure(error: unknown): boolean {
  return error instanceof HbposApiError && error.kind === "transport";
}

function isGuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
    value,
  );
}

function sameStore(value: string | null | undefined, expected: string): boolean {
  return value?.trim().toUpperCase() === expected.trim().toUpperCase();
}

function collectProtectedValues(
  materials: readonly ProtectedTenderCapacityMaterial[],
): ReadonlySet<string> {
  const values = new Set<string>();
  for (const material of materials) {
    const provider = material.protectedProviderMaterial;
    if (provider.reference) values.add(provider.reference);
    for (const transaction of provider.cardTransactions) {
      for (const value of Object.values(transaction)) {
        if (typeof value === "string" && value) values.add(value);
      }
    }
  }
  return values;
}

function roundRatioAwayFromZero(numerator: number, denominator: number): number {
  const quotient = numerator / denominator;
  return quotient >= 0
    ? Math.floor(quotient + 0.5)
    : Math.ceil(quotient - 0.5);
}

function safeAdd(left: number, right: number): number {
  const value = left + right;
  if (!Number.isSafeInteger(value)) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
  return value;
}

function safeMultiply(left: number, right: number): number {
  const value = left * right;
  if (!Number.isSafeInteger(value)) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
  return value;
}

function assertWholeQuantity(
  value: number,
  allowZero: boolean,
): number {
  if (
    !Number.isSafeInteger(value) ||
    value < (allowZero ? 0 : 1)
  ) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
  return value;
}

function assertPositiveCents(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ReturnFeatureError("RETURN_OPEN_ITEM_INVALID");
  }
}

function assertPositiveSourceCents(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
}

function requiredText(value: string | null | undefined): string {
  const normalized = value?.trim();
  if (!normalized) {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
  return normalized;
}

function normalizeReturnLineSyncProvenance(
  input: unknown,
): LineSyncProvenance {
  try {
    return normalizeLineSyncProvenance(input);
  } catch {
    throw new ReturnFeatureError("RETURN_SOURCE_MISMATCH");
  }
}
