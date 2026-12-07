import type { PaymentAttemptService } from "../../features/payments";
import type { PaymentAcknowledgementRuntimePort } from "@hb/pos-payments-core/features/payments/payment-acknowledgement-service";
import {
  LinklyCloudBackendApi,
  LinklyPaymentTerminalSelectionCoordinator,
  type LinklyPaymentTerminalSelectionBindingPort,
  type LinklyTerminalSelectionPort,
} from "../../features/payments/linkly";
import type { PaymentProviderRegistryPort } from "@hb/pos-payments-core/features/payments/payment-attempt-service";
import {
  LinklyOperatorRuntime,
  type LinklyOperatorRuntimeOptions,
} from "../../features/payments/runtime/linkly-operator-runtime";
import type {
  PaymentPermissionGuard,
  PaymentTrustedSessionGuard,
} from "../../features/payments/runtime/payment-checkout-runtime";
import {
  createConfiguredPaymentProviderRegistry,
  type ConfiguredPaymentProviderRegistry,
  type PaymentProviderAvailability,
  type PaymentProviderAvailabilityPort,
  type VoucherApprovedPurchaseReleasePort,
} from "../../features/payments/runtime/payment-provider-registry";
import type {
  VoucherPaymentContextProvider,
  VoucherProtectedTokenPort,
} from "../../features/payments/voucher";
import type { HbposTransport } from "../api";
import type {
  OnlinePaymentPort,
  PaymentProvider,
} from "../contracts";

import {
  squareEnvironmentName,
  type SquareDirectGateway,
  type SquareDirectUploadPort,
  type SquareEnvironmentName,
} from "../../features/payments/square/direct";
import type { SquareOfflineRefundPort } from "../../features/returns/adapters/return-lookup-adapter";
import { DeferredVoucherContextProvider } from "./deferred-voucher-context-provider";
import {
  DEFAULT_PAYMENT_METHOD_SETTINGS,
  type PaymentMethodSettings,
} from "@/features/settings/payment-method-settings";
import {
  configuredCardProvider,
  configuredLinklyEnvironment,
  createPaymentConfigurationSources,
  type ConfiguredCardProvider,
  type PosPaymentPublicExtra,
} from "./payment-runtime-config";

import {
  zellerTerminalRegistry,
  type ZellerTerminalSource,
} from "@/features/payments/zeller/zeller-terminal-registry";

export interface RuntimePaymentProviderRegistry
  extends PaymentProviderRegistryPort,
    PaymentProviderAvailabilityPort {
  listAvailableProviders(): readonly PaymentProvider[];
  getVoucherApprovedPurchaseReleasePort(): VoucherApprovedPurchaseReleasePort;
}

export type PaymentProviderRuntimeBootstrap = Readonly<{
  providers: RuntimePaymentProviderRegistry;
  /** 设置页读取真实配置能力；新交易必须只读取上面的受选择过滤 registry。 */
  configurationAvailability: PaymentProviderAvailabilityPort;
  linklyTerminals?: Readonly<{
    environment: string;
    port: LinklyTerminalSelectionPort;
  }> | null;
  linklyPaymentSelection?: LinklyPaymentTerminalSelectionBindingPort | null;
  /** 本机已配置的 Square 环境；没配置为 null。 */
  squareEnvironment?: SquareEnvironmentName | null;
  /** 进付款页时在后台准备 Square 直连（领令牌、补登归属）。不等结果、不抛异常。 */
  prepareSquareDirect?: () => void;
  /** Square 直连的本机开关是否打开；打开时刷卡不一定经过 POS API。 */
  isSquareDirectEnabled?: () => boolean;
  /** POS API 断线时能不能直接退回 Square 原卡；没配置 Square 时缺省。 */
  squareOfflineRefund?: SquareOfflineRefundPort;
  /** 传订单前先登记、认领直连的收款和退款。 */
  squareDirectUploads?: SquareDirectUploadPort;
  bindVoucherContextProvider(provider: VoucherPaymentContextProvider): void;
  createLinklyOperator(input: Readonly<{
    attempts: PaymentAttemptService;
    acknowledgements: PaymentAcknowledgementRuntimePort;
    trustedSession: PaymentTrustedSessionGuard;
    permissions: PaymentPermissionGuard;
  }>): LinklyOperatorRuntime | null;
}>;

export type PaymentProviderRuntimeBootstrapWithVoucherRelease =
  PaymentProviderRuntimeBootstrap &
    Readonly<{
      voucherApprovedPurchaseRelease: VoucherApprovedPurchaseReleasePort;
    }>;

/**
 * provider registry 可以在异步 Expo 启动阶段构造；Voucher 的可信收银员上下文
 * 在同步生产组合根内稍后一次性绑定，解决构造环且不公开任何 secret。
 */
export async function createPaymentProviderRuntimeBootstrap(input: Readonly<{
  transport: HbposTransport;
  extra: PosPaymentPublicExtra | null | undefined;
  voucherProtectedTokens: VoucherProtectedTokenPort;
  paymentMethods?: PaymentMethodSettings;
  readPaymentMethods?: () => PaymentMethodSettings;
  /** 分期沿用独立账本，不能开放手动刷卡。 */
  allowManualCard?: boolean;
  /** Zeller 终端来源；缺省用界面层登记的进程内登记处。测试可注入。 */
  zellerTerminals?: ZellerTerminalSource;
  /** Square 直连；销售和分期必须传同一个实例，令牌、冷却和待登记清单才一致。 */
  squareDirect?: SquareDirectGateway;
}>): Promise<PaymentProviderRuntimeBootstrapWithVoucherRelease> {
  const sources = createPaymentConfigurationSources(input.extra);
  const methods = () => input.readPaymentMethods?.() ?? input.paymentMethods ?? DEFAULT_PAYMENT_METHOD_SETTINGS;
  const voucherContext = new DeferredVoucherContextProvider();
  const linklyEnvironment = configuredLinklyEnvironment(input.extra);
  const linklyApiCandidate = linklyEnvironment
    ? new LinklyCloudBackendApi(input.transport)
    : null;
  const linklySelectionCandidate = linklyApiCandidate
    ? new LinklyPaymentTerminalSelectionCoordinator(linklyApiCandidate)
    : null;
  const providers = await createConfiguredPaymentProviderRegistry({
    transport: input.transport,
    squareConfiguration: sources.square,
    linklyConfiguration: sources.linkly,
    // 关闭入口不销毁旧锁券的恢复能力；新核销由下方 availability 限制。
    voucherConfiguration: { async load() { return { enabled: true }; } },
    manualCardConfiguration: { async load() { return { enabled: true }; } },
    voucherProtectedTokens: input.voucherProtectedTokens,
    voucherContextProvider: voucherContext.provide,
    ...(linklySelectionCandidate
      ? { linklyTerminalSelection: linklySelectionCandidate }
      : {}),
    ...(input.zellerTerminals ? { zellerTerminals: input.zellerTerminals } : {}),
    squareDirect: input.squareDirect,
  });
  const squareEnvironment = providers.getAvailability("square").available
    ? squareEnvironmentName(providers.get("square").providerEnvironment)
    : null;
  const { squareDirect } = input;
  const selectedCardProvider = configuredCardProvider(input.extra);
  // 设置里选中了 Zeller：启动时就让界面层去加载 Zeller SDK，收银员第一次刷卡时终端已经就绪。
  // 没选中的门店不会走到这里，SDK 不加载。
  if (selectedCardProvider === "zeller") {
    (input.zellerTerminals ?? zellerTerminalRegistry).request?.();
  }
  const linklyApi =
    linklyEnvironment && providers.getAvailability("linkly-cloud").available
      ? linklyApiCandidate
      : null;
  const linklyPaymentSelection = linklyApi
    ? linklySelectionCandidate
    : null;
  const runtimeProviders = new SelectedCardProviderRegistry(
    providers,
    selectedCardProvider,
    methods,
    input.allowManualCard !== false,
  );

  return {
    providers: runtimeProviders,
    configurationAvailability: providers,
    linklyTerminals:
      linklyEnvironment && linklyPaymentSelection
        ? Object.freeze({
            environment: linklyEnvironment,
            port: linklyPaymentSelection,
          })
        : null,
    linklyPaymentSelection,
    squareEnvironment,
    isSquareDirectEnabled: () => input.squareDirect?.isEnabled() ?? false,
    ...(squareDirect ? { squareDirectUploads: squareDirect } : {}),
    ...(squareDirect && squareEnvironment
      ? {
          squareOfflineRefund: {
            isEnabled: () => squareDirect.isRefundEnabled(),
            canRefundToCard: (payment) =>
              squareDirect.canRefundToCard({ environment: squareEnvironment, ...payment }),
          },
        }
      : {}),
    prepareSquareDirect: () => {
      // 没选 Square（或改用手动刷卡）时不领令牌，但之前直连收的款仍要补登归属。
      const environment = runtimeProviders.getAvailability("square").available
        ? squareEnvironment
        : null;
      void input.squareDirect?.warmUp(environment).catch(() => undefined);
    },
    voucherApprovedPurchaseRelease:
      providers.getVoucherApprovedPurchaseReleasePort(),
    bindVoucherContextProvider: (provider) => voucherContext.bind(provider),
    createLinklyOperator: ({
      attempts,
      acknowledgements,
      trustedSession,
      permissions,
    }) => {
      if (
        !linklyEnvironment ||
        !linklyApi
      ) {
        return null;
      }
      const options: LinklyOperatorRuntimeOptions = {
        attempts,
        acknowledgements,
        api: linklyApi,
        configuration: { environment: linklyEnvironment },
        trustedSession,
        permissions,
      };
      return new LinklyOperatorRuntime(options);
    },
  };
}

class SelectedCardProviderRegistry
  implements RuntimePaymentProviderRegistry
{
  public constructor(
    private readonly configured: ConfiguredPaymentProviderRegistry,
    private readonly selected: ConfiguredCardProvider | null,
    private readonly readMethods: () => PaymentMethodSettings,
    private readonly allowManualCard: boolean,
  ) {}

  /**
   * 旧 attempt 的恢复必须继续取得它原来绑定的 provider；只有 availability
   * 面负责限制新交易，切换设置不能把 Unknown attempt 变成不可恢复。
   */
  public get(provider: PaymentProvider): OnlinePaymentPort {
    return this.configured.get(provider);
  }

  public getAvailability(
    provider: PaymentProvider,
  ): PaymentProviderAvailability {
    const configured = this.configured.getAvailability(provider);
    if (!configured.available) return configured;
    const methods = this.readMethods();
    if (
      (provider === "voucher" && !methods.giftCardEnabled) ||
      (provider === "manual-card" && (!methods.useManualCard || !this.allowManualCard))
    ) {
      return Object.freeze({
        provider,
        available: false,
        blocker: provider === "voucher" ? "VOUCHER_CONFIGURATION_DISABLED" : "MANUAL_CARD_CONFIGURATION_DISABLED",
      });
    }
    if (
      (provider === "square" || provider === "linkly-cloud" || provider === "zeller") &&
      (methods.useManualCard || provider !== this.selected)
    ) {
      return Object.freeze({
        provider,
        available: false,
        blocker: "PAYMENT_PROVIDER_UNKNOWN",
      });
    }
    return configured;
  }

  public listAvailability(): readonly PaymentProviderAvailability[] {
    return this.configured
      .listAvailability()
      .map(({ provider }) => this.getAvailability(provider));
  }

  public listAvailableProviders(): readonly PaymentProvider[] {
    return this.listAvailability()
      .filter((entry) => entry.available)
      .map((entry) => entry.provider);
  }

  public getVoucherApprovedPurchaseReleasePort(): VoucherApprovedPurchaseReleasePort {
    return this.configured.getVoucherApprovedPurchaseReleasePort();
  }
}
