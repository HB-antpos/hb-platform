import assert from "node:assert/strict";
import { resolveMailAccess } from "./access";
import { normalizeMailDetail, normalizeMailPage } from "./api";
import {
  applyMailReadState,
  base64ByteLength,
  chunkMailUids,
  MAIL_LIST_FILTERS,
  summarizeMailSelection,
  toggleMailSelection,
  buildMailSubject,
  buildQuotedBody,
  buildReplyRecipients,
  describeMailAccount,
  displayMailSender,
  formatMailTime,
  isGmailAddress,
  isGmailAppPassword,
  isMailDraftDirty,
  parseRecipients,
  describeMailFolder,
  shortMailFolderName,
  sortMailFolders,
  splitMailAccounts,
  splitMailFolders,
} from "./logic";
import { buildMailComposeHref, buildMailReadHref, firstParam } from "./routes";

// 收件人解析：逗号 / 分号 / 空白混用，去重、转小写，非法的单独列出。
assert.deepEqual(parseRecipients("A@x.com, b@y.com;a@X.com  bad,c@"), { valid: ["a@x.com", "b@y.com"], invalid: ["bad", "c@"] });
assert.deepEqual(parseRecipients("  "), { valid: [], invalid: [] });

// 主题前缀不叠加。
assert.equal(buildMailSubject("Hello", "reply"), "Re: Hello");
assert.equal(buildMailSubject("RE: Hello", "replyAll"), "RE: Hello");
assert.equal(buildMailSubject("Hello", "forward"), "Fwd: Hello");
assert.equal(buildMailSubject("Fw: Hello", "forward"), "Fw: Hello");
assert.equal(buildMailSubject("Hello", "new"), "Hello");

// 回复：只回发件人；回复全部：加上其他收件人与抄送，去掉自己，且抄送里不重复出现 to 里的人。
const detail = {
  from: { name: "Amy", address: "Amy@x.com" },
  to: [{ name: null, address: "me@hb.com" }, { name: null, address: "bob@x.com" }],
  cc: [{ name: null, address: "amy@x.com" }, { name: null, address: "cc@x.com" }],
};
assert.deepEqual(buildReplyRecipients(detail, "ME@hb.com", "reply"), { to: ["amy@x.com"], cc: [] });
assert.deepEqual(buildReplyRecipients(detail, "me@hb.com", "replyAll"), { to: ["amy@x.com", "bob@x.com"], cc: ["cc@x.com"] });
assert.deepEqual(buildReplyRecipients(detail, "me@hb.com", "forward"), { to: [], cc: [] });

// 引用原文与签名。
const source = { from: { name: "Amy", address: "amy@x.com" }, to: [], dateUtc: "2026-12-16T01:02:00Z", subject: "S", text: "l1\nl2" };
assert.equal(buildQuotedBody(source, "new", "-- Sig"), "\n\n-- Sig");
assert.equal(buildQuotedBody(source, "new", null), "");
assert.ok(buildQuotedBody(source, "reply", null).endsWith("wrote:\n> l1\n> l2"));
assert.ok(buildQuotedBody(source, "forward", "-- Sig").includes("---------- Forwarded message ----------"));
// 引用行写当地时间，不写 UTC：收件人和门店多半在同一个城市。
const localTime = { ...source, dateUtc: new Date(2026, 11, 16, 9, 32).toISOString() };
assert.ok(buildQuotedBody(localTime, "reply", null).startsWith("\n\nOn Wed, 16 Dec 2026 at 9:32 am, Amy wrote:\n"));
assert.ok(buildQuotedBody(localTime, "forward", null).includes("\nDate: Wed, 16 Dec 2026 at 9:32 am\n"));
assert.ok(buildQuotedBody({ ...source, dateUtc: null }, "reply", null).startsWith("\n\nAmy wrote:\n"));

// 展示辅助。
assert.equal(displayMailSender({ name: " ", address: "a@x.com" }, "?"), "a@x.com");
assert.equal(displayMailSender(null, "?"), "?");
assert.equal(describeMailAccount({ kind: "personal", storeCode: null, storeName: null, address: "a@x.com" }, "我的邮箱"), "我的邮箱");
// 分店邮箱显示分店名称；后台没给名称时退回代码。
assert.equal(describeMailAccount({ kind: "store", storeCode: "1042", storeName: "Test Store", address: "a@x.com" }, "我的邮箱"), "Test Store");
assert.equal(describeMailAccount({ kind: "store", storeCode: "1042", storeName: null, address: "a@x.com" }, "我的邮箱"), "1042");
// 只有一个个人邮箱叫「我的邮箱」；有几个时按地址区分，@ 前面也一样就用完整地址。
const mailbox = (kind: "personal" | "store", address: string, storeCode: string | null = null) => ({ kind, address, storeCode, storeName: null });
const namesOf = (accounts: ReturnType<typeof mailbox>[]) => accounts.map((item) => describeMailAccount(item, "我的邮箱", accounts));
assert.deepEqual(namesOf([mailbox("personal", "amy@x.com"), mailbox("store", "s1042@x.com", "1042")]), ["我的邮箱", "1042"]);
assert.deepEqual(namesOf([mailbox("personal", "amy@x.com"), mailbox("personal", "accounts@x.com")]), ["amy", "accounts"]);
assert.deepEqual(namesOf([mailbox("personal", "amy@x.com"), mailbox("personal", "Amy@y.com"), mailbox("personal", "it@x.com")]), ["amy@x.com", "Amy@y.com", "it"]);
// 分店邮箱两个以上才收进下拉，按名称排序（没有名称的按代码）；个人邮箱始终是按钮。
const storeBox = (storeCode: string, storeName: string | null) => ({ kind: "store" as const, address: `${storeCode}@x.com`, storeCode, storeName });
const mine = mailbox("personal", "amy@x.com");
const [orion, glendale, unnamed] = [storeBox("1013", "Orion"), storeBox("1012", "Glendale"), storeBox("1042", null)];
assert.deepEqual(splitMailAccounts([mine, orion]), { buttons: [mine, orion], menu: [] });
assert.deepEqual(splitMailAccounts([mine, orion, unnamed, glendale]), { buttons: [mine], menu: [unnamed, glendale, orion] });
assert.deepEqual(splitMailAccounts([orion, glendale]), { buttons: [], menu: [glendale, orion] });
assert.deepEqual(splitMailAccounts([]), { buttons: [], menu: [] });
assert.deepEqual(sortMailFolders([{ key: "trash", name: "", total: 0, unread: 0 }, { key: "inbox", name: "", total: 0, unread: 0 }]).map((f) => f.key), ["inbox", "trash"]);
// 自建文件夹：不进页签，按名称排进下拉（数字按数值比、忽略大小写）。
const box = (key: string, name: string, unread = 0) => ({ key, name, total: 5, unread });
const split = splitMailFolders([box("folder:b", "suppliers/Toys"), box("trash", "已删除", 4), box("folder:a", "Invoice 10"), box("inbox", "收件箱"), box("folder:c", "Invoice 9", 3)], "en");
assert.deepEqual(split.tabs.map((f) => f.key), ["inbox", "trash"]);
assert.deepEqual(split.custom.map((f) => f.name), ["Invoice 9", "Invoice 10", "suppliers/Toys"]);
assert.deepEqual(splitMailFolders([box("inbox", "收件箱")]).custom, []);
assert.equal(describeMailFolder(box("trash", "已删除", 4)), "已删除");
assert.equal(describeMailFolder(box("inbox", "收件箱", 2)), "收件箱 2");
assert.deepEqual(["Suppliers/Toys", "Rent", "a/b/", "/"].map(shortMailFolderName), ["Toys", "Rent", "b", "/"]);
assert.equal(base64ByteLength("QUJD"), 3);
assert.equal(base64ByteLength("QUI="), 2);
assert.equal(base64ByteLength("QQ=="), 1);

// 时间：今天时分、今年月日、往年年月日（本地时区，用本地构造的时间避免时区漂移）。
const now = new Date(2026, 11, 16, 12, 0, 0);
assert.equal(formatMailTime(new Date(2026, 11, 16, 9, 5).toISOString(), now), "09:05");
assert.equal(formatMailTime(new Date(2026, 5, 3, 9, 5).toISOString(), now), "06-03");
assert.equal(formatMailTime(new Date(2025, 5, 3, 9, 5).toISOString(), now), "2025-06-03");
assert.equal(formatMailTime(null, now), "");

// 写信页「动过」判断：只有签名（等于基线）不算动过。
assert.equal(isMailDraftDirty({ to: "", cc: "", subject: "", body: "\n\n-- Sig", attachmentCount: 0 }, "\n\n-- Sig"), false);
assert.equal(isMailDraftDirty({ to: "", cc: "", subject: "", body: "x", attachmentCount: 0 }, ""), true);
assert.equal(isMailDraftDirty({ to: "", cc: "", subject: "", body: "", attachmentCount: 1 }, ""), true);

// 权限：审核离线会话不展示；两种权限任一即可进入。
const has = (granted: string[]) => (code: string) => granted.includes(code);
assert.deepEqual(resolveMailAccess(true, has(["Mail.StoreUse"]), false), { canView: true, canUseStore: true, canUsePersonal: false });
assert.deepEqual(resolveMailAccess(true, has(["Mail.PersonalUse"]), false), { canView: true, canUseStore: false, canUsePersonal: true });
assert.equal(resolveMailAccess(true, has(["Mail.StoreUse"]), true).canView, false);
assert.equal(resolveMailAccess(false, has(["Mail.StoreUse"]), false).canView, false);
assert.equal(resolveMailAccess(true, has([]), false).canView, false);

// 路由拼装与参数取值。
assert.equal(buildMailReadHref("a b", "inbox", "7"), "/mail/read?accountId=a%20b&folder=inbox&uid=7");
assert.equal(buildMailComposeHref("a", "reply", { folder: "inbox", uid: "7" }), "/mail/compose?accountId=a&mode=reply&folder=inbox&uid=7");
assert.equal(buildMailComposeHref("a", "new"), "/mail/compose?accountId=a&mode=new");
assert.equal(firstParam(["x", "y"]), "x");
assert.equal(firstParam(undefined), "");

// 接口规范化：缺字段不崩。
assert.deepEqual(normalizeMailPage(null), { items: [], total: 0, hasMore: false });
assert.equal(normalizeMailPage({ items: [{ uid: "1", subject: "s", isRead: true }, {}], total: 2, hasMore: true }).items.length, 1);
const normalized = normalizeMailDetail({ uid: "1", from: { address: "a@x.com" }, attachments: [{ index: 0, fileName: "f.pdf", sizeBytes: 5 }] });
assert.equal(normalized.attachments[0].contentType, "application/octet-stream");
assert.equal(normalized.to.length, 0);

// Gmail：只认真正的 Gmail 后缀；专用密码 16 位，复制时带的空格（含不换行空格）不算。
assert.ok([" Amy@Gmail.com ", "amy@googlemail.com"].every(isGmailAddress));
assert.ok(!["amy@hotbargain.com.au", "amy@gmail.com.evil.net", "gmail.com@hotbargain.com.au", "amy@notgmail.com", ""].some(isGmailAddress));
assert.ok(["abcdefghijklmnop", " abcd efgh\u00a0ijkl mnop "].every(isGmailAppPassword));
assert.ok(!["MyPassword1", "abcd efgh ijkl", ""].some(isGmailAppPassword));

console.log("mail logic tests passed");

// ───────── 列表筛选 / 多选 ─────────
assert.deepEqual(MAIL_LIST_FILTERS.map((item) => item.value), ["all", "unread", "read", "flagged", "attachments"]);
assert.deepEqual(chunkMailUids(["1", "2", "3", "4", "5"], 2), [["1", "2"], ["3", "4"], ["5"]]);
assert.deepEqual(chunkMailUids([], 200), []);

// 勾选是切换，且不改原集合。
const picked = new Set(["1"]);
assert.deepEqual([...toggleMailSelection(picked, "2")].sort(), ["1", "2"]);
assert.deepEqual([...toggleMailSelection(picked, "1")], []);
assert.deepEqual([...picked], ["1"]);

// 只数还在列表里的：编号 9 已经不在列表里了。
const rows = [{ uid: "1", isRead: true }, { uid: "2", isRead: false }, { uid: "3", isRead: false }];
assert.deepEqual(summarizeMailSelection(rows, new Set(["1", "2", "9"])), { count: 2, read: 1, unread: 1 });
assert.deepEqual(summarizeMailSelection(rows, new Set()), { count: 0, read: 0, unread: 0 });

// 标记后改缓存：只改选中的；没变化的页原样返回（同一个对象）。
const summary = (uid: string, isRead: boolean) => ({ uid, folder: "inbox", subject: "", from: null, dateUtc: null, preview: "", isRead, hasAttachments: false, isFlagged: false });
const pageA = { items: [summary("1", false), summary("2", false)], total: 4, hasMore: true };
const pageB = { items: [summary("3", true), summary("4", false)], total: 4, hasMore: false };
const marked = applyMailReadState([pageA, pageB], new Set(["2", "3"]), true);
assert.deepEqual(marked[0].items.map((item) => item.isRead), [false, true]);
assert.equal(marked[1], pageB); // 3 本来就是已读，这一页没变
assert.equal(pageA.items[1].isRead, false); // 原缓存没被改

// 旧版后台不返回星标，按 false。
assert.equal(normalizeMailPage({ items: [{ uid: "7" }] }).items[0].isFlagged, false);
assert.equal(normalizeMailPage({ items: [{ uid: "7", isFlagged: true }] }).items[0].isFlagged, true);
