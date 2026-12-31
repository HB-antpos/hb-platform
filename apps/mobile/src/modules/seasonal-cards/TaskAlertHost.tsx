import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { usePathname, useRouter } from "expo-router";
import {
  acquirePromptSlot,
  getPromptSlotHolder,
  releasePromptSlot,
  subscribePromptSlot,
} from "@/modules/navigation/prompt-slot";
import { AppAsyncStorage } from "@/shared/storage/async-storage";
import { markSeasonalCardTaskSeen } from "./api";
import { SeasonalCardTaskAlertDialog } from "./components/TaskAlertDialog";
import { buildSeasonalCardsHref, isSeasonalCardsPath } from "./routes";
import {
  buildTaskAlertStorageKey,
  isTaskAlertDue,
  parseTaskAlertLog,
  recordTaskAlerts,
  TASK_ALERT_MAX_DATA_AGE_MS,
  TASK_ALERT_PRICE_WAIT_MS,
  TASK_ALERT_SETTLE_MS,
  TASK_ALERT_TICK_MS,
  type TaskAlertLog,
} from "./task-alert-schedule";
import { buildSeasonalCardAlertModel } from "./task-logic";
import type { SeasonalCardTask } from "./types";

interface SeasonalCardTaskAlertHostProps {
  /** 能收到任务提醒的店长账号；管理员、仓库经理、PDA、iOS 审核态都是 false。 */
  enabled: boolean;
  userGuid: string;
  tasks: readonly SeasonalCardTask[] | undefined;
  /** 任务数据的更新时间；取数失败时不变，太旧就不弹。 */
  dataUpdatedAt: number;
  isFetching: boolean;
  /** 价格提醒的汇总还没回来：两个提醒同时到点时要先弹价格提醒，先等它一会儿。 */
  waitingForPriceTasks: boolean;
}

/**
 * 贺卡任务提醒的宿主，挂在 Shell 布局里，任何页面都能弹（贺卡页面除外）。
 * 新任务和催办立刻弹；点「稍后」4 小时后再弹；截止当天和超期后每小时一次。
 * 拿不到数据、数据太旧、另一个提醒正开着时都不弹，也不记成已弹。
 */
export function SeasonalCardTaskAlertHost({
  enabled,
  userGuid,
  tasks,
  dataUpdatedAt,
  isFetching,
  waitingForPriceTasks,
}: SeasonalCardTaskAlertHostProps) {
  const router = useRouter();
  const pathname = usePathname();
  const slotHolder = useSyncExternalStore(subscribePromptSlot, getPromptSlotHolder, getPromptSlotHolder);
  const [openTaskGuid, setOpenTaskGuid] = useState<string | null>(null);

  // 定时器和读存储之后要用「最新」的值，不能被闭包锁住旧值。
  const latest = useRef({ enabled, userGuid, tasks, dataUpdatedAt, isFetching, pathname });
  latest.current = { enabled, userGuid, tasks, dataUpdatedAt, isFetching, pathname };
  const logRef = useRef<{ userGuid: string; log: TaskAlertLog } | null>(null);
  const evaluatingRef = useRef(false);

  const evaluate = useCallback(async () => {
    // 中间要读本机存储：用标志位串行化，避免定时器和数据变化同时触发时弹两次。
    if (evaluatingRef.current) return;
    evaluatingRef.current = true;
    try {
      const accountGuid = latest.current.userGuid;
      if (!latest.current.enabled || !accountGuid) return;
      const storageKey = buildTaskAlertStorageKey(accountGuid);
      if (logRef.current?.userGuid !== accountGuid) {
        // 读不到就当作没弹过：宁可多提醒一次，也不能因为存储故障永远不提醒。
        const raw = await AppAsyncStorage.getString(storageKey).catch(() => null);
        logRef.current = { userGuid: accountGuid, log: parseTaskAlertLog(raw) };
      }

      const current = latest.current;
      const nowMs = Date.now();
      if (
        !current.enabled ||
        current.userGuid !== accountGuid ||
        !current.tasks ||
        // 正在刷新时先不判断，等新数据回来再说：同店的人可能刚填完。
        current.isFetching ||
        nowMs - current.dataUpdatedAt > TASK_ALERT_MAX_DATA_AGE_MS ||
        AppState.currentState !== "active" ||
        isSeasonalCardsPath(current.pathname)
      ) {
        return;
      }
      const { log } = logRef.current;
      const due = current.tasks.find((task) => isTaskAlertDue(task, log[task.taskGuid], nowMs));
      if (!due || getPromptSlotHolder() || !acquirePromptSlot("seasonal-card-task")) return;

      const nextLog = recordTaskAlerts(log, current.tasks, due, nowMs);
      logRef.current = { userGuid: accountGuid, log: nextLog };
      void AppAsyncStorage.setString(storageKey, JSON.stringify(nextLog)).catch(() => undefined);
      void markSeasonalCardTaskSeen(due.taskGuid).catch(() => undefined);
      setOpenTaskGuid(due.taskGuid);
    } finally {
      evaluatingRef.current = false;
    }
  }, []);

  // 数据刷新、换页面、另一个提醒关掉之后检查一次。
  useEffect(() => {
    if (!enabled || slotHolder) return undefined;
    const timer = setTimeout(
      () => void evaluate(),
      waitingForPriceTasks ? TASK_ALERT_PRICE_WAIT_MS : TASK_ALERT_SETTLE_MS
    );
    return () => clearTimeout(timer);
  }, [dataUpdatedAt, enabled, evaluate, isFetching, pathname, slotHolder, userGuid, waitingForPriceTasks]);

  // 前台期间每分钟检查一次是否到点。
  useEffect(() => {
    if (!enabled) return undefined;
    const timer = setInterval(() => void evaluate(), TASK_ALERT_TICK_MS);
    return () => clearInterval(timer);
  }, [enabled, evaluate]);

  const model = useMemo(
    () => buildSeasonalCardAlertModel(tasks?.find((task) => task.taskGuid === openTaskGuid)),
    [openTaskGuid, tasks]
  );
  // 开着时已经不用提醒了（别人填完、任务结束、换了账号、点推送进了贺卡页）：自动关掉。
  const visible = Boolean(enabled && model && !isSeasonalCardsPath(pathname));
  useEffect(() => {
    if (openTaskGuid && !visible) setOpenTaskGuid(null);
  }, [openTaskGuid, visible]);
  useEffect(() => {
    if (!openTaskGuid) releasePromptSlot("seasonal-card-task");
  }, [openTaskGuid]);
  useEffect(() => () => releasePromptSlot("seasonal-card-task"), []);

  if (!model) return null;
  return (
    <SeasonalCardTaskAlertDialog
      visible={visible}
      model={model}
      onLater={() => setOpenTaskGuid(null)}
      onSelectStore={(storeCode) => {
        setOpenTaskGuid(null);
        router.push(buildSeasonalCardsHref(storeCode) as Parameters<typeof router.push>[0]);
      }}
    />
  );
}
