export type RuntimeBackgroundWorkPort = Readonly<{
  sync: Readonly<{
    onApplicationStarted(): Promise<unknown>;
    onForeground(): Promise<unknown>;
    onNetworkChanged(isOnline: boolean): Promise<unknown>;
  }>;
  fulfilment: Readonly<{
    drainAutomaticQueue(): Promise<unknown>;
  }>;
  appUpdates?: Readonly<{
    refreshOnStartup(): Promise<unknown>;
    refreshOnForeground(): Promise<unknown>;
    refreshOnNetworkAvailable(): Promise<unknown>;
    /** 定时后台检查：刚查过返回 fresh，有一边没连上返回 stale。 */
    refreshOnTimer?(
      minimumIntervalMs: number,
    ): Promise<"fresh" | "refreshed" | "stale">;
  }>;
  /**
   * 安卓平板 APK 自更新（iPad、开发包与旧安卓包为 null）。启动与回到前台的检查由服务自己挂，
   * 这里只补「联网恢复」与「定时」两个触发；检查可能包含约 186 MB 的后台下载。
   */
  apkUpdates?:
    | Readonly<{
        check(reason: "network" | "timer"): Promise<unknown>;
      }>
    | null
    | undefined;
  /**
   * 总部下发小票资料的后台同步。缺省（设备未就绪、旧组合）时整条链路静默跳过；
   * 实现保证永不 reject，且自身负责单飞、404 退避与失败日志。
   */
  receiptProfileSync?:
    | Readonly<{
        requestSync(
          trigger: "startup" | "foreground" | "network" | "timer",
        ): Promise<unknown>;
      }>
    | undefined;
  /**
   * 总部「收银端设置下发」的后台同步，节奏与小票资料完全一致。缺省（设备未就绪、旧组合）时静默跳过；
   * 实现保证永不 reject，单飞、404 退避与失败日志都在服务内部。
   * reportConnectivity 把联网探测结果告知服务（在线锁定总部管理项、离线可临时修改）。
   */
  posSettingsSync?:
    | Readonly<{
        requestSync(
          trigger: "startup" | "foreground" | "network" | "timer",
        ): Promise<unknown>;
        reportConnectivity?(isOnline: boolean): void;
      }>
    | undefined;
  /**
   * 促销规则的后台刷新（只拉促销，不碰商品目录）。缺省时整条链路静默跳过；
   * 实现保证永不 reject，且自身负责单飞、与目录刷新互斥和购物车忙时的延后装入。
   */
  promotionSync?:
    | Readonly<{
        requestSync(
          trigger: "login" | "foreground" | "network" | "timer",
        ): Promise<unknown>;
      }>
    | undefined;
  /** 套装码清单的后台刷新，触发点同小票资料；多久真去问一次由它自己管，永不 reject。 */
  setCodeSync?: Readonly<{ requestSync(): Promise<unknown> }> | undefined;
}>;

/**
 * 把系统生命周期转换为耐久队列触发器。
 *
 * sync 自身按 OrderGuid 单飞；这里另外让外设 drain 单飞，避免快速前后台切换把
 * 同一个 Queued/Required 动作排入多个串行扫描。错误继续交给调用方记录或忽略，
 * 状态机和 SQLCipher 队列仍保留真实恢复事实。
 */
export class RuntimeWorkController {
  private hardwareDrain: Promise<void> | null = null;

  public constructor(private readonly services: RuntimeBackgroundWorkPort) {}

  public onApplicationStarted(): Promise<void> {
    this.requestReceiptProfileSync("startup");
    this.requestPosSettingsSync("startup");
    this.requestSetCodeSync();
    return this.runWithHardware(
      () => this.services.sync.onApplicationStarted(),
      () => this.services.appUpdates?.refreshOnStartup(),
    );
  }

  public onForeground(): Promise<void> {
    this.requestReceiptProfileSync("foreground");
    this.requestPosSettingsSync("foreground");
    this.requestSetCodeSync();
    this.requestPromotionSync("foreground");
    return this.runWithHardware(
      () => this.services.sync.onForeground(),
      () => this.services.appUpdates?.refreshOnForeground(),
    );
  }

  public async onNetworkChanged(isOnline: boolean): Promise<void> {
    // 先告知联网状态再触发同步：恢复联网后的第一次同步要按「在线」把总部值核对写回。
    this.reportPosSettingsConnectivity(isOnline);
    // 联网（含离线恢复）才去检查总部下发资料；断网不发请求，继续用本机资料。
    if (isOnline) {
      this.requestReceiptProfileSync("network");
      this.requestPosSettingsSync("network");
      this.requestSetCodeSync();
      this.requestPromotionSync("network");
      // 开机时离线的话 APK 首检会失败；联网后补查（不等它：可能包含长时间的后台下载）。
      this.requestApkCheck("network");
    }
    await this.services.sync.onNetworkChanged(isOnline);
    if (isOnline) {
      await this.services.appUpdates?.refreshOnNetworkAvailable();
    }
  }

  /** 前台常驻时每 60 秒由壳层定时器调用一次，让总部下发在一分钟内生效。 */
  public onReceiptProfileTimer(): void {
    this.requestReceiptProfileSync("timer");
    // 收银端设置下发与小票资料共用同一个前台定时器（含夜间降频）。
    this.requestPosSettingsSync("timer");
    this.requestSetCodeSync();
  }

  /**
   * 与小票资料同一个前台定时器（白天 60 秒、夜间 5 分钟）：总部新建 / 修改 / 停用促销后
   * 收银端一分钟内自动生效，不必再手动下载商品目录。
   */
  public onPromotionTimer(): void {
    this.requestPromotionSync("timer");
  }

  /**
   * 定时后台检查更新（由壳层的 AppUpdateBackgroundCheckScheduler 每 30 分钟调用一次）：
   * OTA / 原生策略与安卓 APK 并行检查，互不影响。任一边没连上返回 retry，调度器改用 5 分钟快速重试。
   * 不走「先同步、清外设队列」：那是回前台时为安全快照准备的稳定点，定时检查只读策略，
   * 交易是否安全由更新门禁另外判断。
   */
  public async onAppUpdateTimer(
    minimumIntervalMs: number,
  ): Promise<"ok" | "retry"> {
    const appUpdates = this.services.appUpdates;
    const apkUpdates = this.services.apkUpdates;
    const [policy, apk] = await Promise.allSettled([
      appUpdates?.refreshOnTimer
        ? appUpdates.refreshOnTimer(minimumIntervalMs)
        : Promise.resolve("fresh" as const),
      apkUpdates ? apkUpdates.check("timer") : Promise.resolve(null),
    ]);
    const policyStale =
      policy.status === "rejected" || policy.value === "stale";
    const apkUnreachable =
      apk.status === "rejected" || apk.value === "unreachable";
    return policyStale || apkUnreachable ? "retry" : "ok";
  }

  private requestApkCheck(reason: "network" | "timer"): void {
    const port = this.services.apkUpdates;
    if (!port) return;
    try {
      void Promise.resolve(port.check(reason)).catch(() => {
        // 检查 / 下载失败由 APK 服务自己记状态（顶栏显示可重试），这里不再上抛。
      });
    } catch {
      // 入口同步抛错同样不能影响联网恢复后的订单同步。
    }
  }

  /** 收银端设置同步与其他触发器互不依赖：不等待、不让异常外溢；单飞与退避在服务内部。 */
  private requestPosSettingsSync(
    trigger: "startup" | "foreground" | "network" | "timer",
  ): void {
    const port = this.services.posSettingsSync;
    if (!port) return;
    try {
      void Promise.resolve(port.requestSync(trigger)).catch(() => {
        // 失败只记日志（服务内部处理）。
      });
    } catch {
      // 入口同步抛错时同样不能影响启动、前台与联网流程。
    }
  }

  private reportPosSettingsConnectivity(isOnline: boolean): void {
    try {
      this.services.posSettingsSync?.reportConnectivity?.(isOnline);
    } catch {
      // 联网状态通知出错不能影响订单同步与其他后台工作。
    }
  }

  /**
   * 促销刷新与订单同步、外设队列、小票资料互不依赖：不等待它，也不让它的异常影响其他触发器。
   * 单飞、与目录刷新互斥、购物车忙时延后装入都在 promotionSync 内部处理。
   */
  private requestPromotionSync(
    trigger: "foreground" | "network" | "timer",
  ): void {
    const port = this.services.promotionSync;
    if (!port) return;
    try {
      void Promise.resolve(port.requestSync(trigger)).catch(() => {
        // 刷新失败只记日志（刷新器内部处理），这里不再重复上抛。
      });
    } catch {
      // 入口同步抛错时同样不能影响前台与联网流程。
    }
  }

  /**
   * 下发资料同步与订单同步、外设队列互不依赖：不等待它，也不让它的异常影响其他触发器。
   * 单飞、退避与日志都在 receiptProfileSync 内部处理。
   */
  private requestReceiptProfileSync(
    trigger: "startup" | "foreground" | "network" | "timer",
  ): void {
    const port = this.services.receiptProfileSync;
    if (!port) return;
    try {
      void Promise.resolve(port.requestSync(trigger)).catch(() => {
        // 同步失败只记日志（控制器内部处理），这里不再重复上抛。
      });
    } catch {
      // 同步入口抛出同步异常时同样不能影响启动、前台与联网流程。
    }
  }

  /** 清单只用来显示：不等它，出错也不影响其他触发器。 */
  private requestSetCodeSync(): void {
    void this.services.setCodeSync?.requestSync().catch(() => undefined);
  }

  private async runWithHardware(
    sync: () => Promise<unknown>,
    refreshAppUpdate: () => Promise<unknown> | undefined,
  ): Promise<void> {
    // 先让同步/审计与外设队列到达稳定点，更新门禁才能读取可信安全快照。
    await Promise.all([
      sync(),
      this.drainHardware(),
    ]);
    await refreshAppUpdate();
  }

  private drainHardware(): Promise<void> {
    if (this.hardwareDrain) return this.hardwareDrain;

    const drain = this.services.fulfilment
      .drainAutomaticQueue()
      .then(() => undefined)
      .finally(() => {
        if (this.hardwareDrain === drain) {
          this.hardwareDrain = null;
        }
      });
    this.hardwareDrain = drain;
    return drain;
  }
}
