import assert from "node:assert/strict";
import { createEmployeeAvatarApi, type AvatarHttp } from "./api-core";
import { cropToPortrait, describeCheckPoints, localDay, resolveReminder, resolveStatusTag, waitingDays } from "./logic";
import { AVATAR_ROUTES, resolveAvatarNotificationHref } from "./routes";
import { createThumbnailStore, THUMBNAIL_FRESH_MS, THUMBNAIL_MAX_RETRIES, THUMBNAIL_PAUSE_MS } from "./thumbnails";
import type { AvatarThumbnails, MyAvatar } from "./types";

const mine = (patch: Partial<MyAvatar> = {}): MyAvatar => ({
  enabled: true, status: "None", dueAt: null, hasCurrent: false, currentThumbUrl: null, currentPhotoUrl: null, pendingPhotoUrl: null,
  submittedAt: null, decidedAt: null, decidedByName: null, rejectReason: null, rejectNote: null, ...patch,
});

function testReminder() {
  const now = new Date(2027, 0, 5, 9, 0);
  const future = new Date(2027, 0, 10).toISOString();
  const past = new Date(2027, 0, 4).toISOString();
  const today = localDay(now);
  assert.equal(today, "2027-01-05");
  assert.equal(resolveReminder(undefined, null, now), null);
  assert.equal(resolveReminder(mine({ enabled: false }), null, now), null);
  assert.deepEqual(resolveReminder(mine({ dueAt: future }), null, now), { kind: "due", dueAt: future });
  assert.deepEqual(resolveReminder(mine({ dueAt: future }), "2027-01-04", now), { kind: "due", dueAt: future }, "昨天收起的今天再出现");
  assert.equal(resolveReminder(mine({ dueAt: future }), today, now), null);
  assert.deepEqual(resolveReminder(mine({ dueAt: past }), today, now), { kind: "overdue", dueAt: past }, "过期后收不起来");
  assert.deepEqual(resolveReminder(mine({ status: "Rejected" }), null, now), { kind: "rejected" });
  assert.equal(resolveReminder(mine({ status: "Pending", dueAt: past }), null, now), null, "交了在等审核，过期也不催");
  assert.equal(resolveReminder(mine({ status: "Rejected", hasCurrent: true }), null, now), null, "同事看得到旧的，不催");

  assert.equal(resolveStatusTag(mine()), "missing");
  assert.equal(resolveStatusTag(mine({ status: "Pending", hasCurrent: true })), "pending");
  assert.equal(resolveStatusTag(mine({ status: "Rejected" })), "rejected");
  assert.equal(resolveStatusTag(mine({ status: "Approved", hasCurrent: true })), null);
  assert.equal(waitingDays(new Date(2027, 0, 4, 23, 50).toISOString(), now), 1, "按日历日算");
  assert.equal(waitingDays(new Date(2027, 0, 5, 0, 1).toISOString(), now), 0);
  assert.equal(waitingDays(null, now), 0);
}

async function testThumbnails() {
  let clock = 0;
  let pending: (() => void)[] = [];
  let answer: (guids: string[]) => Promise<AvatarThumbnails> = async (guids) => ({
    enabled: true, items: guids.filter((guid) => guid !== "ben").map((guid) => ({ userGuid: guid.toUpperCase(), url: `${guid}@${clock}` })),
  });
  const asked: string[][] = [];
  const store = createThumbnailStore({
    fetch: (guids) => { asked.push(guids); return answer(guids); },
    now: () => clock,
    defer: (run) => void pending.push(run),
  });
  const settle = async () => {
    const runs = pending;
    pending = [];
    runs.forEach((run) => run());
    await new Promise((resolve) => setImmediate(resolve));
  };

  // 同一瞬间要的人只问一次，大小写不同算同一个人；没有照片的也记住，不反复问。
  ["Amy", "amy", "ben", ""].forEach((guid) => store.want("me", guid));
  await settle();
  assert.deepEqual(asked, [["amy", "ben"]]);
  assert.equal(store.get("me", "AMY"), "amy@0");
  assert.equal(store.get("me", "ben"), null);
  ["amy", "ben"].forEach((guid) => store.want("me", guid));
  await settle();
  assert.equal(asked.length, 1);

  // 过一阵再看到会重新问；期间一直显示旧的。
  clock = THUMBNAIL_FRESH_MS;
  store.want("me", "amy");
  assert.equal(store.get("me", "amy"), "amy@0");
  await settle();
  assert.equal(store.get("me", "amy"), `amy@${clock}`);

  // 图片打不开：退回字母，一分钟内不重试；过期的报错不影响新地址。
  store.drop("amy", "amy@0");
  assert.equal(store.get("me", "amy"), `amy@${clock}`);
  store.drop("amy", `amy@${clock}`);
  assert.equal(store.get("me", "amy"), null);
  store.want("me", "amy");
  await settle();
  assert.equal(asked.length, 2);
  clock += THUMBNAIL_PAUSE_MS.failed;
  store.want("me", "amy");
  await settle();
  assert.equal(asked.length, 3);

  // 换了照片：马上重新问。
  store.refresh("me", "amy");
  await settle();
  assert.equal(asked.length, 4);

  // 请求失败：保留旧的，歇一会儿。
  const normal = answer;
  answer = async () => { throw new Error("offline"); };
  store.refresh("me", "amy");
  await settle();
  assert.ok(store.get("me", "amy"));
  store.want("me", "new");
  await settle();
  assert.equal(asked.length, 5);

  // 暂停结束后自动补问，页面不用重新画；失败的和暂停期里新要的一起问。
  await settle();
  assert.equal(asked.length, 5, "还在暂停期，不问");
  clock += THUMBNAIL_PAUSE_MS.failed;
  await settle();
  assert.deepEqual(asked[5], ["amy", "new"]);
  // 一直失败也只补问有限次，不在后台没完没了。
  for (let index = 0; index < THUMBNAIL_MAX_RETRIES + 3; index += 1) {
    clock += THUMBNAIL_PAUSE_MS.failed;
    await settle();
  }
  assert.equal(asked.length, 5 + THUMBNAIL_MAX_RETRIES);
  asked.length = 5;

  // 开关关了：全部回到字母，不再每次都问。
  clock += THUMBNAIL_PAUSE_MS.failed;
  answer = async () => ({ enabled: false, items: [] });
  store.want("me", "new");
  await settle();
  assert.equal(store.get("me", "amy"), null);
  store.want("me", "other");
  await settle();
  assert.equal(asked.length, 6);

  // 换账号：上一个账号还在路上的结果作废。
  let release = () => {};
  answer = (guids) => new Promise((resolve) => { release = () => void normal(guids).then(resolve); });
  store.want("next", "amy");
  await settle();
  store.want("third", "ben");
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.get("third", "amy"), null);
  assert.equal(store.get("next", "amy"), null, "不是当前账号的一律拿不到");

  // 上一个账号正等着补问时换账号：新账号的第一批照常马上问，旧的补问作废。
  answer = async () => { throw new Error("offline"); };
  await settle();
  answer = normal;
  const before = asked.length;
  store.want("fourth", "amy");
  await settle();
  assert.deepEqual(asked.slice(before), [["amy"]]);
  assert.ok(store.get("fourth", "amy"));
}

async function testApi() {
  const calls: unknown[][] = [];
  let reply: unknown = null;
  const record = async (...args: unknown[]) => { calls.push(args); return { data: { success: true, data: reply } }; };
  const api = createEmployeeAvatarApi({ get: record, post: record, delete: record } as AvatarHttp);

  reply = { enabled: true, status: "Rejected", rejectReason: "Invented", dueAtUtc: "2027-01-10T00:00:00", decidedByName: " Mia " };
  const result = await api.getMine();
  assert.equal(result.dueAt, "2027-01-10T00:00:00Z", "服务端的 UTC 时间要补上时区");
  assert.equal(result.rejectReason, null, "不认识的原因不当成原因");
  assert.equal(result.decidedByName, "Mia");
  reply = null;
  assert.equal((await api.getMine()).enabled, false, "旧后端没有这个功能时按没开放处理");

  const photo = new ArrayBuffer(3);
  reply = { passed: false, autoChecked: true, issues: ["Blurry", "Unknown", "TooFar"], thumbBase64: "AAA" };
  const check = await api.check(photo);
  assert.deepEqual(check.issues, ["TooFar", "Blurry"], "按该先改的排");
  assert.equal(check.thumbUri, "data:image/jpeg;base64,AAA");
  await api.submit(photo, true);
  const [url, body, config] = calls.at(-1) as [string, unknown, { headers: Record<string, string> }];
  assert.equal(url, "/employee-avatars/me/submissions?forceReview=true");
  assert.equal(body, photo, "照片原样放进请求正文");
  assert.equal(config.headers["Content-Type"], "image/jpeg");
  assert.equal((config as unknown as { transformRequest: ((data: unknown) => unknown)[] }).transformRequest[0](photo), photo, "axios 不再转换字节");
  await api.reject("a/b", "Other", "  ");
  assert.deepEqual(calls.at(-1), ["/employee-avatars/reviews/a%2Fb/reject", { reason: "Other", note: null }]);
}

function testPhotoLogic() {
  // 相机给的 4:3、16:9、本来就是 3:4 的，都居中裁成 3:4
  assert.deepEqual(cropToPortrait(3000, 4000), { originX: 0, originY: 0, width: 3000, height: 4000 });
  assert.deepEqual(cropToPortrait(1080, 1920), { originX: 0, originY: 240, width: 1080, height: 1440 });
  assert.deepEqual(cropToPortrait(4000, 3000), { originX: 875, originY: 0, width: 2250, height: 3000 });

  assert.deepEqual(describeCheckPoints(["NoFace", "TooDark"]), [], "没找到脸时其他几条无从判断");
  assert.deepEqual(describeCheckPoints(["TooFar", "TooDark"]).filter((item) => !item.ok).map((item) => item.point), ["halfBody", "light"]);
  assert.equal(describeCheckPoints([]).every((item) => item.ok), true);
}

function testRoutes() {
  const id = "0F8FAD5B-D9CB-469F-A165-70867728950E";
  assert.equal(resolveAvatarNotificationHref("approval.avatar-submitted", { submissionId: id }), `${AVATAR_ROUTES.reviews}/${id.toLowerCase()}`);
  assert.equal(resolveAvatarNotificationHref("approval.avatar-submitted", { submissionId: "../x" }), AVATAR_ROUTES.reviews);
  assert.equal(resolveAvatarNotificationHref("approval.avatar-submitted"), AVATAR_ROUTES.reviews);
  assert.equal(resolveAvatarNotificationHref("approval.avatar-decided"), AVATAR_ROUTES.profile);
  assert.equal(resolveAvatarNotificationHref("approval.overtime"), null);
}

async function run() {
  testReminder();
  testRoutes();
  testPhotoLogic();
  await testApi();
  await testThumbnails();
}

void run().then(
  () => console.log("employee-avatar.test: ok"),
  (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  },
);
