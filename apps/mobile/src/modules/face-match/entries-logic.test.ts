import assert from "node:assert/strict";
import {
  ENTRY_STATUS_FILTERS,
  INCIDENT_CATEGORY_OPTIONS,
  REVIEW_STATUS_FILTERS,
  activationNoticeKeys,
  buildListParams,
  canRetryEntryPhoto,
  canViewEntryPhotos,
  canWithdrawEntry,
  collectEntryThumbnailTargets,
  createEntryPhotoSession,
  entryPhotoErrorKey,
  entryStatusFromFilter,
  entryStatusTone,
  formatApprovalProgress,
  incidentCategoryLabelKey,
  isEntryInRenewalGrace,
  isRenewPrimary,
  mergePages,
  needsMultipleApprovals,
  nextPageParam,
  planEntryThumbnail,
  resolveEntryActions,
  reviewStatusFromFilter,
  reviewStatusTone,
  summarizeStoreScope,
  type EntryPhotoStates,
} from "./entries-logic";

// ───────── 事件类别：三项，没有一般偷窃 ─────────
assert.deepEqual(
  INCIDENT_CATEGORY_OPTIONS.map((option) => option.value),
  [1, 2, 3],
);
assert.equal(INCIDENT_CATEGORY_OPTIONS.length, 3);
assert.equal(incidentCategoryLabelKey(3), "unwelcome.category.other");
assert.equal(incidentCategoryLabelKey(4), null);
assert.equal(incidentCategoryLabelKey(0), null);

// ───────── 状态筛选：全部 / 待批准 / 已生效 / 已过期 / 已撤回 ─────────
assert.deepEqual(
  ENTRY_STATUS_FILTERS.map((filter) => filter.status),
  [undefined, 0, 1, 2, 3],
);
assert.equal(entryStatusFromFilter("all"), undefined);
assert.equal(entryStatusFromFilter("pending"), 0);
assert.equal(entryStatusFromFilter("withdrawn"), 3);
assert.deepEqual(
  REVIEW_STATUS_FILTERS.map((filter) => filter.status),
  [0, 1, 2],
);
assert.equal(reviewStatusFromFilter("confirmed"), 2);
assert.equal(reviewStatusFromFilter("pending"), 0);
assert.equal(entryStatusTone(0), "warning");
assert.equal(entryStatusTone(1), "success");
assert.equal(entryStatusTone(2), "neutral");
assert.equal(entryStatusTone(3), "neutral");
assert.equal(reviewStatusTone(0), "warning");
assert.equal(reviewStatusTone(2), "danger");
assert.equal(reviewStatusTone(1), "neutral");

// ───────── 查询参数：与 Web 一致，status 以字符串、空值不带 ─────────
assert.deepEqual(buildListParams({ page: 1, pageSize: 20 }), { status: undefined, storeCode: undefined, page: 1, pageSize: 20 });
assert.deepEqual(buildListParams({ status: 0, storeCode: "1008", page: 3, pageSize: 20 }), { status: "0", storeCode: "1008", page: 3, pageSize: 20 });
assert.equal(buildListParams({ status: 0, page: 1, pageSize: 20 }).status, "0", "待批准(0)不能被当成「未筛选」丢掉");
assert.equal(buildListParams({ storeCode: "", page: 1, pageSize: 20 }).storeCode, undefined);

// ───────── 分页 ─────────
assert.equal(nextPageParam({ page: 1, hasMore: true }), 2);
assert.equal(nextPageParam({ page: 4, hasMore: false }), undefined);
{
  const merged = mergePages(
    [
      { items: [{ id: "a" }, { id: "b" }] },
      { items: [{ id: "b" }, { id: "c" }] },
    ],
    (item) => item.id,
  );
  assert.deepEqual(
    merged.map((item) => item.id),
    ["a", "b", "c"],
    "相邻页重复的条目只保留一次",
  );
  assert.deepEqual(mergePages([], (item: { id: string }) => item.id), []);
}

// ───────── 批准进度 / 多位批准人 / 门店标签 ─────────
assert.equal(formatApprovalProgress({ approvalsDone: 1, approvalsNeeded: 2 }), "1 / 2");
assert.equal(needsMultipleApprovals({ approvalsNeeded: 2 }), true);
assert.equal(needsMultipleApprovals({ approvalsNeeded: 1 }), false);
assert.deepEqual(summarizeStoreScope(["1", "2"]), { visible: ["1", "2"], extra: 0 });
assert.deepEqual(summarizeStoreScope(["1", "2", "3", "4", "5"]), { visible: ["1", "2", "3"], extra: 2 });

// ───────── 行内操作：批准 / 续期只看服务端 canApprove / canRenew + Approve 权限；其余看 Manage ─────────
/** 保留期截止时刻（服务端只在「已到期、照片还留着」时给）。 */
const GRACE_UNTIL = "2026-12-20T00:00:00Z";
function row(status: number, extra: { canApprove?: boolean; canRenew?: boolean; renewableUntilUtc?: string | null } = {}) {
  return { status, canApprove: false, canRenew: false, renewableUntilUtc: null, ...extra };
}
{
  const pending = row(0, { canApprove: true });
  const all = { unwelcomeManage: true, unwelcomeApprove: true };
  assert.deepEqual(resolveEntryActions(pending, all, false), { approve: true, dispute: true, withdraw: true, renew: false });
  // 服务端说不能批准（例如提交人本人且非管理员、已批过）→ 即使有 Approve 权限也不显示
  assert.equal(resolveEntryActions(row(0), all, false).approve, false);
  // 有 canApprove 但没有 Approve 权限标志 → 不显示
  assert.equal(resolveEntryActions(pending, { unwelcomeManage: true, unwelcomeApprove: false }, false).approve, false);
  // 只有 Approve 权限（无 Manage）：不能写备注、不能撤回
  assert.deepEqual(resolveEntryActions(pending, { unwelcomeManage: false, unwelcomeApprove: true }, false), { approve: true, dispute: false, withdraw: false, renew: false });
  // 已撤回 / 保留期已过的已过期条目不能再撤回
  assert.equal(resolveEntryActions(row(3), all, false).withdraw, false);
  assert.equal(resolveEntryActions(row(2), all, false).withdraw, false);
  assert.equal(resolveEntryActions(row(1), all, false).withdraw, true, "生效中的可以撤回");
  // 功能未开启：一律只读（续期也不行）
  assert.deepEqual(resolveEntryActions(row(1, { canApprove: true, canRenew: true }), all, true), { approve: false, dispute: false, withdraw: false, renew: false });
  assert.equal(canWithdrawEntry(row(0)), true);
  assert.equal(canWithdrawEntry(row(3)), false);

  // 续期：只认服务端 canRenew，再加 Approve 权限标志；App 不按状态自己推断
  assert.equal(resolveEntryActions(row(1, { canRenew: true }), all, false).renew, true, "生效中、服务端允许：可续期");
  assert.equal(resolveEntryActions(row(1), all, false).renew, false, "生效中但服务端不允许（没有批准权限等）：不显示");
  assert.equal(resolveEntryActions(row(1, { canRenew: true }), { unwelcomeManage: true, unwelcomeApprove: false }, false).renew, false, "没有 Approve 权限标志不显示");
  assert.equal(resolveEntryActions(row(1, { canRenew: true }), { unwelcomeManage: false, unwelcomeApprove: true }, false).renew, true, "续期不需要 Manage");
  // 到期后的保留期：可续期、可提前撤回；刚到期还没停用完毕时服务端 canRenew=false，不显示续期但仍可撤回
  const inGrace = row(2, { canRenew: true, renewableUntilUtc: GRACE_UNTIL });
  assert.deepEqual(resolveEntryActions(inGrace, all, false), { approve: false, dispute: true, withdraw: true, renew: true });
  assert.deepEqual(resolveEntryActions(row(2, { renewableUntilUtc: GRACE_UNTIL }), all, false), { approve: false, dispute: true, withdraw: true, renew: false });
  assert.equal(isEntryInRenewalGrace(inGrace), true);
  assert.equal(isEntryInRenewalGrace(row(2)), false, "已到期但没有保留期截止时刻：不在保留期");
  assert.equal(isEntryInRenewalGrace(row(2, { renewableUntilUtc: "" })), false);
  assert.equal(isEntryInRenewalGrace(row(1, { renewableUntilUtc: GRACE_UNTIL })), false, "只有已到期才谈保留期");
  assert.equal(isEntryInRenewalGrace(row(3, { renewableUntilUtc: GRACE_UNTIL })), false, "已撤回没有保留期");

  // 续期按钮的轻重：已到期在等续期、或快到期 → 实心；其余生效中的只是可选操作
  assert.equal(isRenewPrimary({ status: 2, expiringSoon: false }), true);
  assert.equal(isRenewPrimary({ status: 1, expiringSoon: true }), true);
  assert.equal(isRenewPrimary({ status: 1, expiringSoon: false }), false);
}

// ───────── 条目参考照片现在能不能看（缩略图与「查看照片」入口共用） ─────────
{
  const photos = (status: number, photoCount: number, renewableUntilUtc: string | null = null) => ({ status, photoCount, renewableUntilUtc });
  assert.equal(canViewEntryPhotos(photos(0, 3)), true, "待批准且有照片：显示入口");
  assert.equal(canViewEntryPhotos(photos(1, 1)), true, "生效中且有照片：显示入口");
  assert.equal(canViewEntryPhotos(photos(2, 3)), false, "已到期且不在保留期：照片已清理或即将清理");
  assert.equal(canViewEntryPhotos(photos(2, 3, GRACE_UNTIL)), true, "到期后保留期内：照片留着等续期，可以看");
  assert.equal(canViewEntryPhotos(photos(2, 0, GRACE_UNTIL)), false, "保留期内但没有照片");
  assert.equal(canViewEntryPhotos(photos(3, 3)), false, "已撤回：照片已清理或即将清理");
  assert.equal(canViewEntryPhotos(photos(3, 3, GRACE_UNTIL)), false, "已撤回没有保留期");
  assert.equal(canViewEntryPhotos(photos(0, 0)), false, "没有照片不显示入口");
  assert.equal(canViewEntryPhotos(photos(1, Number.NaN)), false);
}

// ───────── 条目卡片缩略图：取不取、取谁 ─────────
{
  const entry = (entryId: string, status: number, photoCount: number, renewableUntilUtc: string | null = null) => ({ entryId, status, photoCount, renewableUntilUtc });
  assert.deepEqual(planEntryThumbnail(entry("e1", 0, 2)), { type: "request", target: { kind: "entry", id: "e1" } });
  assert.deepEqual(planEntryThumbnail(entry("e2", 1, 1)), { type: "request", target: { kind: "entry", id: "e2" } });
  assert.deepEqual(planEntryThumbnail(entry("e3", 2, 1, GRACE_UNTIL)), { type: "request", target: { kind: "entry", id: "e3" } }, "保留期内照片还在");
  assert.deepEqual(planEntryThumbnail(entry("e4", 2, 1)), { type: "gone" }, "保留期已过：显示已删除，不请求");
  assert.deepEqual(planEntryThumbnail(entry("e5", 2, 0)), { type: "gone" });
  assert.deepEqual(planEntryThumbnail(entry("e6", 3, 2)), { type: "gone" }, "已撤回：显示已删除，不请求");
  assert.deepEqual(planEntryThumbnail(entry("e7", 0, 0)), { type: "placeholder" }, "待批准但没有照片：普通占位，不声称已删除");
  assert.deepEqual(planEntryThumbnail(entry("", 1, 2)), { type: "placeholder" }, "没有编号不请求");

  // 可见的在前、向下预取 4 条、向上预取 2 条；不需要请求的条目（已删除 / 占位）不进入
  const entries = Array.from({ length: 12 }, (_, index) => entry(`e${index}`, index === 7 ? 3 : 1, 1));
  const ids = (targets: ReturnType<typeof collectEntryThumbnailTargets>) => targets.map((target) => target.id);
  assert.deepEqual(ids(collectEntryThumbnailTargets(entries, [5, 6])), ["e5", "e6", "e8", "e9", "e10", "e4", "e3"], "已撤回的 e7 不请求");
  assert.deepEqual(collectEntryThumbnailTargets(entries, []), [], "没有可见行不请求");
  assert.ok(collectEntryThumbnailTargets(entries, [0]).every((target) => target.kind === "entry"), "条目列表只取 kind=entry");
}
assert.equal(entryPhotoErrorKey("gone"), "unwelcome.photos.gone");
for (const kind of ["notConfigured", "forbidden", "unauthorized", "missing", "failed"] as const) {
  assert.equal(entryPhotoErrorKey(kind), "unwelcome.photos.failed", kind);
  assert.equal(canRetryEntryPhoto(kind), true, kind);
}
assert.equal(canRetryEntryPhoto("gone"), false, "照片已清理不给重试");

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data: {} } });

async function runPhotoSessionTests() {
  // 按需加载：切到哪张拉哪张，已拉过的不重复请求；越界下标不请求
  {
    const calls: number[] = [];
    let latest: EntryPhotoStates = new Map();
    const session = createEntryPhotoSession({
      photoCount: 3,
      fetchPhoto: async (index) => {
        calls.push(index);
        return `data:image/jpeg;base64,${index}`;
      },
      onChange: (states) => {
        latest = states;
      },
    });
    assert.equal(calls.length, 0, "创建会话不预取");
    await session.load(0);
    assert.deepEqual(calls, [0]);
    assert.deepEqual(latest.get(0), { status: "loaded", uri: "data:image/jpeg;base64,0" });
    await session.load(0);
    await session.load(2);
    await session.load(0);
    assert.deepEqual(calls, [0, 2], "已拉过的不重复请求，中间没切到的第 2 张（下标 1）不预取");
    await session.load(3);
    await session.load(-1);
    await session.load(1.5);
    assert.deepEqual(calls, [0, 2], "越界下标不请求");
    await session.retry(0);
    assert.deepEqual(calls, [0, 2, 0], "已加载但解码失败时，用户重试会重新请求");
    session.dispose();
    assert.equal(session.getStates().size, 0, "关闭即丢弃全部图片");
    await session.load(1);
    assert.deepEqual(calls, [0, 2, 0], "关闭后不再请求");
  }

  // 410 →「照片已清理」不重试；其他错误可重试
  {
    const calls: number[] = [];
    let fail410 = true;
    let fail500 = true;
    const session = createEntryPhotoSession({
      photoCount: 2,
      fetchPhoto: async (index) => {
        calls.push(index);
        if (index === 0 && fail410) throw httpError(410);
        if (index === 1 && fail500) throw httpError(500);
        return "data:image/png;base64,x";
      },
      onChange: () => undefined,
    });
    await session.load(0);
    assert.deepEqual(session.getStates().get(0), { status: "error", kind: "gone" });
    await session.load(0);
    await session.retry(0);
    assert.deepEqual(calls, [0], "已清理的照片切回来、点重试都不再请求");
    await session.load(1);
    assert.deepEqual(session.getStates().get(1), { status: "error", kind: "failed" });
    await session.load(1);
    assert.deepEqual(calls, [0, 1], "失败后切回来不自动重拉（要用户点重试）");
    fail500 = false;
    await session.retry(1);
    assert.deepEqual(calls, [0, 1, 1]);
    assert.deepEqual(session.getStates().get(1), { status: "loaded", uri: "data:image/png;base64,x" });
    fail410 = false;
    session.dispose();
  }

  // 无权限 / 登录过期对其余照片同样成立：后续照片不再请求，用户重试才重新问服务端
  {
    const calls: number[] = [];
    let forbidden = true;
    const session = createEntryPhotoSession({
      photoCount: 3,
      fetchPhoto: async (index) => {
        calls.push(index);
        if (forbidden) throw httpError(403);
        return "data:image/jpeg;base64,y";
      },
      onChange: () => undefined,
    });
    await session.load(0);
    await session.load(1);
    assert.deepEqual(calls, [0], "共享失败后切到下一张不再请求");
    assert.deepEqual(session.getStates().get(1), { status: "error", kind: "forbidden" });
    forbidden = false;
    await session.retry(1);
    assert.deepEqual(calls, [0, 1]);
    assert.equal(session.getStates().get(1)?.status, "loaded");
    session.dispose();
  }

  // 关闭时中止在途请求；关闭后才返回的响应直接丢弃，不再回调
  {
    let seenSignal: AbortSignal | null = null;
    let resolveFetch: (value: string) => void = () => undefined;
    let changes = 0;
    const session = createEntryPhotoSession({
      photoCount: 1,
      fetchPhoto: (_index, signal) => {
        seenSignal = signal;
        return new Promise<string>((resolve) => {
          resolveFetch = resolve;
        });
      },
      onChange: () => {
        changes += 1;
      },
    });
    const pending = session.load(0);
    assert.equal(session.getStates().get(0)?.status, "loading");
    const changesBefore = changes;
    session.dispose();
    assert.equal((seenSignal as AbortSignal | null)?.aborted, true, "关闭弹框即中止请求");
    resolveFetch("data:image/jpeg;base64,late");
    await pending;
    assert.equal(changes, changesBefore, "关闭后返回的响应不进入状态");
    assert.equal(session.getStates().size, 0);
  }
}

// 生效提示：按后端顺序映射成文案键，不认识的值忽略
assert.deepEqual(activationNoticeKeys({ activationNotices: [] }), []);
assert.deepEqual(activationNoticeKeys({ activationNotices: ["tencent-backup-missing", "future-code", "photos-rejected"] }), [
  "unwelcome.activationNotices.tencentBackupMissing",
  "unwelcome.activationNotices.photosRejected",
]);

runPhotoSessionTests().then(
  () => console.log("entries-logic.test.ts: ok"),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
