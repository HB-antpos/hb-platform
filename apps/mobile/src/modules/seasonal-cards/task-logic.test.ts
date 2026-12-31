import assert from "node:assert/strict";
import {
  buildSeasonalCardAlertModel,
  countPendingTaskStores,
  findTaskStore,
  findTaskSupplier,
  formatSeasonalCardTaskDay,
  formatSeasonalCardTaskTime,
  getTaskStoreProgress,
  listOtherPendingStores,
  resolveTaskDefaultStoreCode,
  usesSeasonalCardTasks,
} from "./task-logic";
import type { SeasonalCardTask, SeasonalCardTaskStore } from "./types";

function store(storeCode: string, done: boolean[], daysLeft = 4): SeasonalCardTaskStore {
  return {
    storeCode,
    storeName: `Store ${storeCode}`,
    isCompleted: done.every(Boolean),
    daysLeft,
    alertedAt: "2027-01-07T00:00:00Z",
    suppliers: done.map((isDone, index) => ({
      localSupplierCode: `S${index + 1}`,
      supplierName: `Supplier ${index + 1}`,
      isDone,
      totalQuantity: isDone ? 0 : null,
      submittedAt: "",
    })),
  };
}
function task(taskGuid: string, stores: SeasonalCardTaskStore[]): SeasonalCardTask {
  return { taskGuid, seasonYear: 2026, cardType: 1, dueDate: "2027-01-11", closesOn: "2027-01-22", message: "", stores };
}

// ---- 谁按任务填报 ----
const account = { isDeviceMode: false, isAdmin: false, isWarehouseManager: false, isReviewSession: false };
assert.equal(usesSeasonalCardTasks(account), true, "店长按任务填报");
assert.equal(usesSeasonalCardTasks({ ...account, isAdmin: true }), false);
assert.equal(usesSeasonalCardTasks({ ...account, isWarehouseManager: true }), false, "兼任仓库经理的店长不算店长");
assert.equal(usesSeasonalCardTasks({ ...account, isDeviceMode: true }), false, "PDA 仍用老页面");
assert.equal(usesSeasonalCardTasks({ ...account, isAdmin: true, isReviewSession: true }), true, "审核账号是管理员角色，单独放行");

// ---- 红色数字、进度 ----
const tasks = [
  task("t1", [store("1001", [true, true]), store("1002", [true, false]), store("1003", [false, false])]),
  task("t2", [store("1002", [false]), store("1001", [true])]),
];
assert.equal(countPendingTaskStores(undefined), 0);
assert.equal(countPendingTaskStores(tasks), 3, "按「任务 × 分店」数");
assert.deepEqual(getTaskStoreProgress(store("x", [true, false])), { done: 1, total: 2 });
assert.equal(findTaskStore(tasks[0], " 1002 ")?.storeCode, "1002");
assert.equal(findTaskStore(tasks[0], "9999"), null);
assert.equal(findTaskStore(undefined, "1002"), null);
assert.equal(findTaskSupplier(tasks[0].stores[0], "s2")?.localSupplierCode, "S2", "供应商编码不分大小写");
assert.deepEqual(
  listOtherPendingStores(tasks, "1003").map((item) => item.storeCode),
  ["1002"],
  "填完的、当前的不列；同一家店只列一次",
);

// ---- 打开贺卡页停在哪家店 ----
const pick = (requestedStoreCode: string, currentStoreCode: string) =>
  resolveTaskDefaultStoreCode({ tasks, requestedStoreCode, currentStoreCode });
assert.equal(pick("1001", "1003"), "1001", "弹窗、通知指定的优先");
assert.equal(pick("", "1003"), "1003", "当前分店没填完就用当前分店");
assert.equal(pick("", "1001"), "1002", "当前分店已填完：去第一家没填完的");
assert.equal(pick("", ""), "1002");
assert.equal(resolveTaskDefaultStoreCode({ tasks: [], requestedStoreCode: "", currentStoreCode: "1001" }), "1001");

// ---- 弹窗内容 ----
assert.equal(buildSeasonalCardAlertModel(undefined), null);
assert.equal(buildSeasonalCardAlertModel(task("t", [store("1001", [true])])), null, "全部填完就没有弹窗");
const single = buildSeasonalCardAlertModel(task("t", [store("1001", [true, false], -2)]))!;
assert.equal(single.variant, "single");
assert.equal(single.daysLeft, -2);
const multi = buildSeasonalCardAlertModel(
  task("t", [store("1001", [true]), store("1002", [false], 1), store("1003", [false], 0)]),
)!;
assert.equal(multi.variant, "multi");
assert.equal(multi.pendingStoreCount, 2);
assert.equal(multi.primaryStore.storeCode, "1002", "主按钮进第一家没填完的店");
assert.deepEqual(multi.stores.map((item) => item.storeCode), ["1002", "1003", "1001"], "填完的排最后");
assert.equal(multi.daysLeft, 0, "按最紧的一家算");

// ---- 日期 ----
assert.equal(formatSeasonalCardTaskDay("2027-01-11", "en"), "Mon 11 Jan");
assert.equal(formatSeasonalCardTaskDay("2027-01-22", "zh-CN"), "1月22日");
assert.equal(formatSeasonalCardTaskDay("", "en"), "");
const at = (hour: number, minute: number) => new Date(2027, 0, 5, hour, minute).toISOString();
assert.equal(formatSeasonalCardTaskTime(at(14, 10), "en"), "5 Jan, 2:10 pm");
assert.equal(formatSeasonalCardTaskTime(at(0, 5), "en"), "5 Jan, 12:05 am");
assert.equal(formatSeasonalCardTaskTime(at(12, 0), "en"), "5 Jan, 12:00 pm");
assert.equal(formatSeasonalCardTaskTime(at(9, 6), "zh"), "1月5日 09:06");
assert.equal(formatSeasonalCardTaskTime("", "en"), "");
assert.equal(formatSeasonalCardTaskTime("bad", "en"), "");

console.log("task-logic.test.ts: ok");
