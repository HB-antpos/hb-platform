import { REMOTE_ASSIST_SETUP_MIN_PROTOCOL } from "./remote-assist-contract";
import type { RemoteAssistReadiness } from "./remote-assist-registrar";
import type { RemoteAssistView } from "./remote-assist-service";

/**
 * 远程协助「一键设置」：按本机当前状态算出下一步该做什么。
 *
 * 中文注释：整件事拆成固定顺序的几步，每步要么我们自己能办（安装、打开、拉起系统页面），
 * 要么只能用户本人在系统页面里点同意（电池优化、悬浮窗、无障碍、录屏授权）。
 * 这里只做判断，不做任何动作；动作由 RemoteAssistService.runSetupStep / 界面执行。
 * 状态一律来自 RustDesk 登记服务回报的真实值（canStartOnBoot + startOnBoot / inputEnabled / screenCaptureReady），
 * 不靠「我们点过了」来猜，所以店员中途取消、手动补做、重启后丢授权，都能算对下一步。
 */
export type RemoteAssistSetupStep =
  /** 下载并安装（或更新）公司版 RustDesk。 */
  | "install"
  /** 首次需要打开一次 RustDesk，它才有配置目录，才能登记。 */
  | "open-client"
  /** 忽略电池优化 + 悬浮窗：开机自启的两项前提，由 RustDesk 自己弹授权。 */
  | "permissions"
  /** 无障碍（远程点按），只能用户在系统设置里打开。 */
  | "accessibility"
  /** 启动远程服务并弹录屏授权，店员选「整个屏幕」点「开始」。 */
  | "service";

/** 固定顺序；规划结果里的 remaining 严格按它排。 */
export const REMOTE_ASSIST_SETUP_ORDER: readonly RemoteAssistSetupStep[] = [
  "install",
  "open-client",
  "permissions",
  "accessibility",
  "service",
];

export type RemoteAssistSetupBlockReason =
  /** 原生包没有远程协助模块。 */
  | "native-missing"
  /** HB POS 安装包太旧，读不到 RustDesk 状态，需要更新安装包。 */
  | "native-outdated"
  /** 服务器没配好安装包，装不了。 */
  | "server-unavailable"
  /** RustDesk 签名与公司版不同，必须先卸载。 */
  | "conflict"
  /** 已装的 RustDesk 太旧又没有新版可更新。 */
  | "client-outdated"
  /** 读不到 RustDesk 状态（服务没响应等），无法判断。 */
  | "client-unreadable"
  /** 受管平板：RustDesk 还没装好或版本太旧，等设备管家自动安装 / 更新，这里不能代劳。 */
  | "managed-pending";

export type RemoteAssistSetupPlan =
  /** 还在读取状态，先别动。 */
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "done" }>
  | Readonly<{ kind: "blocked"; reason: RemoteAssistSetupBlockReason }>
  /** step 是现在该做的这一步；remaining 含它在内、按固定顺序排好的所有未完成步骤。 */
  | Readonly<{ kind: "step"; step: RemoteAssistSetupStep; remaining: readonly RemoteAssistSetupStep[] }>;

export type RemoteAssistSetupSnapshot = Readonly<{
  view: RemoteAssistView | null;
  readiness: RemoteAssistReadiness | null;
}>;

export function planRemoteAssistSetup(snapshot: RemoteAssistSetupSnapshot): RemoteAssistSetupPlan {
  const { view, readiness } = snapshot;
  if (view === null) return { kind: "loading" };
  if (view.kind === "native-missing") return blocked("native-missing");
  if (view.action === "conflict") return blocked("conflict");
  // 受管平板上永远不出「安装」这一步：收银 App 自己装的会被「受限制的设置」拦住，必须等设备管家来装。
  const managed = view.installed.managedByDeviceAgent === true;

  if (!view.installed.installed) {
    if (managed) return blocked("managed-pending");
    return view.server.status === "ready"
      ? stepOf("install", REMOTE_ASSIST_SETUP_ORDER)
      : blocked("server-unavailable");
  }
  // 已安装但还没读到登记状态（打开卡片的头几百毫秒）。
  if (readiness === null) return { kind: "loading" };

  const registration = readiness.registration;
  if (registration === "unsupported") return blocked("native-outdated");
  if (registration === "signer-conflict") return blocked("conflict");

  const client = readiness.client;
  // 要办的系统授权类步骤；client 读不到时先留空，下面会单独处理。
  const pending: RemoteAssistSetupStep[] = [];
  if (client !== null) {
    // 与就绪清单「开机自动启动」同一口径：授权齐了、偏好也得是开的。偏好被 RustDesk 改回关时，
    // 这一步的一键设置页会直接结束，回来时登记器补设偏好，所以照样能走完，不会出现「清单需处理却没有按钮」。
    if (!client.canStartOnBoot || !client.startOnBoot) pending.push("permissions");
    if (!client.inputEnabled) pending.push("accessibility");
    if (!client.screenCaptureReady) pending.push("service");
  }

  const outdated =
    registration === "client-outdated" ||
    (client !== null && client.protocol < REMOTE_ASSIST_SETUP_MIN_PROTOCOL);
  if (outdated) {
    // 已经全部就绪就不强迫更新；否则旧版没有一键设置所需的入口，必须先更新。
    if (client !== null && pending.length === 0 && registration !== "open-client-once") return { kind: "done" };
    if (managed) return blocked("managed-pending");
    return view.action === "update" && view.server.status === "ready"
      ? stepOf("install", ["install", ...(registration === "open-client-once" ? ["open-client" as const] : []), ...pending])
      : blocked("client-outdated");
  }

  if (client === null) return blocked("client-unreadable");
  if (registration === "open-client-once") return stepOf("open-client", ["open-client", ...pending]);
  const first = pending[0];
  return first === undefined ? { kind: "done" } : stepOf(first, pending);
}

/** 安卓 13（API 33）起才有「受限制的设置」。 */
export const ANDROID_RESTRICTED_SETTINGS_MIN_API = 33;
/** 安卓 16（API 36）起实测：普通 App 经会话安装的也受限（看安装者是否受信任，不再只看安装来源）。 */
export const ANDROID_RESTRICTED_SETTINGS_ANY_INSTALLER_MIN_API = 36;

/**
 * RustDesk Input 无障碍多半会被「受限制的设置」拦住吗？只决定提示强弱，不决定能不能点。
 *
 * 中文注释：收银 App 读不到系统真实的受限状态（那个 AppOps 只有系统能查），只能按两条线索推断：
 * - 原生明确回报安装来源是本地文件 / 下载文件（installedFromUntrustedSource === true）→ 受限；
 * - 安卓 16 及以上：12-04 在 Tab S10+（SDK 36）上实测，收银 App 用会话安装（packageSource=0）
 *   装完照样 ACCESS_RESTRICTED_SETTINGS=deny、无障碍里显示「由受限设置控制」→ 一律按受限提示；
 * - 安卓 13～15：旧原生包不回这个字段（undefined），它们都经系统安装器装 → 按受限；
 *   新原生包明确回 false（会话安装）时按 AOSP 13～15 的规则不受限，但这条没有真机实测过，
 *   所以界面仍保留兜底说明。
 * 偶尔误判成「受限」（如 adb 装的测试机）代价很小：引导里的做法对没受限的设备无害。
 * 例外：系统记录的安装者是设备管家（设备所有者）时不受限——12-05 在三星与联想（均安卓 16）实测，
 * 设备所有者全新安装的 RustDesk 可以直接打开 RustDesk Input，不需要放行。
 */
export function isClientInputLikelyRestricted(
  installedFromUntrustedSource: boolean | undefined,
  androidApiLevel: number | null,
  installedByDeviceAgent?: boolean,
): boolean {
  if (installedByDeviceAgent === true) return false;
  if (installedFromUntrustedSource === true) return true;
  if (androidApiLevel === null || androidApiLevel < ANDROID_RESTRICTED_SETTINGS_MIN_API) return false;
  if (androidApiLevel >= ANDROID_RESTRICTED_SETTINGS_ANY_INSTALLER_MIN_API) return true;
  return installedFromUntrustedSource === undefined;
}

function stepOf(step: RemoteAssistSetupStep, remaining: readonly RemoteAssistSetupStep[]): RemoteAssistSetupPlan {
  return { kind: "step", step, remaining };
}

function blocked(reason: RemoteAssistSetupBlockReason): RemoteAssistSetupPlan {
  return { kind: "blocked", reason };
}

/** 一轮向导的结果，界面据此决定提示什么。 */
export type RemoteAssistWizardOutcome =
  /** 没在跑向导，什么都没做。 */
  | Readonly<{ kind: "idle" }>
  /** 刚执行了一步，等店员在系统页面里办完回来。 */
  | Readonly<{ kind: "ran"; step: RemoteAssistSetupStep }>
  | Readonly<{ kind: "done" }>
  /**
   * 同一步回来后状态没变化（取消了或还没办完）：只提示，**不重复执行**这一步，但向导保持待命——
   * 店员晚点补做完再回到前台，状态有进展就自动续上下一步（真机实测：店员常先返回看提示、再去系统页面操作）。
   */
  | Readonly<{ kind: "stalled"; step: RemoteAssistSetupStep }>
  | Readonly<{ kind: "blocked"; reason: RemoteAssistSetupBlockReason }>;

/**
 * 执行一步的结果。"run-again"＝这一步只是把店员引去开了个前置授权页（如「安装未知应用」），
 * 回来后要原样再执行一次，不能当成「没办成」而停下。
 */
export type RemoteAssistWizardExecuteResult = "run-again" | undefined | void;

export type RemoteAssistWizardDeps = Readonly<{
  /** 执行一步；失败直接抛，向导随即停下。 */
  execute: (step: RemoteAssistSetupStep) => Promise<RemoteAssistWizardExecuteResult>;
  /** 重新读取当前状态（并刷新界面）。 */
  reload: () => Promise<RemoteAssistSetupSnapshot>;
  wait: (milliseconds: number) => Promise<void>;
  /** 同一步回来后状态没变时，再等多久复查一次，再决定是不是真没办完。默认 1.5 秒。 */
  settleMilliseconds?: number;
}>;

const DEFAULT_SETTLE_MS = 1500;

/**
 * 一键设置的状态机，不依赖界面框架。
 *
 * 用法：点「一键设置」调用 start(快照) 执行第一步；之后每次店员从系统页面回到收银 App 都调用
 * resume(快照)，它会判断上一步有没有办成并自动执行下一步，直到全部就绪或被挡住。
 * 「没办成」要等 settle 一下再下结论：授权页刚关闭时 RustDesk 那边的状态可能还差几十毫秒才更新；
 * 确认没办成时只回报 stalled、不重复执行同一步，也不停下——店员补做后再回来会自动续上。
 * 只有全部就绪、被挡住、执行出错或再次点「一键设置」（start 重置）才会改变待命状态。
 */
export class RemoteAssistSetupWizard {
  private running = false;
  private last: RemoteAssistSetupStep | null = null;

  public constructor(private readonly deps: RemoteAssistWizardDeps) {}

  public get active(): boolean {
    return this.running;
  }

  public stop(): void {
    this.running = false;
    this.last = null;
  }

  public async start(snapshot: RemoteAssistSetupSnapshot): Promise<RemoteAssistWizardOutcome> {
    this.running = true;
    this.last = null;
    return this.advance(snapshot);
  }

  public async resume(snapshot: RemoteAssistSetupSnapshot): Promise<RemoteAssistWizardOutcome> {
    if (!this.running) return { kind: "idle" };
    return this.advance(snapshot);
  }

  private async advance(snapshot: RemoteAssistSetupSnapshot): Promise<RemoteAssistWizardOutcome> {
    let plan = planRemoteAssistSetup(snapshot);
    if (plan.kind === "step" && plan.step === this.last) {
      // 同一步：先等一下再读一次，确认真没办成才下结论。
      await this.deps.wait(this.deps.settleMilliseconds ?? DEFAULT_SETTLE_MS);
      plan = planRemoteAssistSetup(await this.deps.reload());
      if (plan.kind === "step" && plan.step === this.last) {
        // 确实没进展：不重复执行同一步（防死循环），也不停下——保持待命，等店员补做后回到前台。
        return { kind: "stalled", step: plan.step };
      }
    }
    if (plan.kind === "done") {
      this.stop();
      return { kind: "done" };
    }
    if (plan.kind === "blocked") {
      this.stop();
      return { kind: "blocked", reason: plan.reason };
    }
    if (plan.kind === "loading") {
      // 状态还没读到：保持运行，等下一次回到前台再判断。
      return { kind: "idle" };
    }
    this.last = plan.step;
    try {
      const result = await this.deps.execute(plan.step);
      // 只是去开了前置授权页：下次回来还是这一步，要再执行，所以别记成「上一步」。
      if (result === "run-again") this.last = null;
    } catch (error) {
      this.stop();
      throw error;
    }
    return { kind: "ran", step: plan.step };
  }
}
