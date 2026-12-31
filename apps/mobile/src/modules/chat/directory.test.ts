// 选人规则，以及群信息、名单的解析。
import assert from "node:assert/strict";
import test from "node:test";
import { defaultSelection, filterDirectory, isAllSelected, isStoreManager, sortMembers, storesWithUsers, toggleAll } from "./directory";
import { normalizeConversationDetail, normalizeDirectoryStores, normalizeDirectoryUsers, normalizeMe } from "./normalize";
import { BEN, conversationOf, ME } from "./test-data";
import type { DirectoryUser } from "./types";

const userOf = (userGuid: string, displayName: string, storeCodes: string[], inConversation = false): DirectoryUser => ({
  userGuid, displayName, storeCodes, isManager: false, inConversation,
});
const users = [userOf("a", "Amy", ["1028"]), userOf("b", "Ben", ["1028", "1042"]), userOf("c", "Cat", ["1042"]), userOf("d", "Dan", ["1028"], true)];

test("按分店和姓名筛；分店只列有人的", () => {
  const names = (storeCode: string | null, keyword: string) => filterDirectory(users, { storeCode, keyword }).map((user) => user.displayName);
  assert.deepEqual(names("1028", ""), ["Amy", "Ben", "Dan"]);
  assert.deepEqual(names(null, " a"), ["Amy", "Cat", "Dan"]);
  assert.deepEqual(names("1042", "BEN"), ["Ben"]);
  const stores = ["1028", "1013", "1042"].map((storeCode) => ({ storeCode, storeName: storeCode, hasStoreGroup: false }));
  assert.deepEqual(storesWithUsers(stores, users).map((store) => store.storeCode), ["1028", "1042"]);
});

test("店长不含总部：总部也有拉人权限，不能当成店长", () => {
  assert.equal(isStoreManager({ isAdmin: false, canManageMembers: true }), true);
  assert.equal(isStoreManager({ isAdmin: true, canManageMembers: true }), false);
  assert.equal(isStoreManager({ isAdmin: false, canManageMembers: false }), false);
});

test("全选本店：已在群里的不选，别的店选好的不动，再点一次取消", () => {
  const kotara = filterDirectory(users, { storeCode: "1028", keyword: "" });
  const selected = toggleAll(["c", "a"], kotara);
  assert.deepEqual(selected, ["c", "a", "b"]);
  assert.equal(isAllSelected(selected, kotara), true);
  assert.deepEqual(toggleAll(selected, kotara), ["c"]);
  assert.equal(isAllSelected([], [users[3]]), false, "一个能选的都没有，不算全选");
});

test("建群默认把自己选上，编号大小写不同也认得", () => {
  assert.deepEqual(defaultSelection([userOf("aaaa-1", "Amy", []), users[1]], ME.userGuid), ["aaaa-1"]);
  assert.deepEqual(defaultSelection(users, ME.userGuid), []);
});

test("成员排序：店长、调走的、其他人", () => {
  const member = (displayName: string, change = {}) => ({ userGuid: displayName, displayName, isManager: false, notInStore: false, canRemove: false, canMute: false, mute: null, ...change });
  const sorted = sortMembers([member("Zoe"), member("Bob"), member("Max", { notInStore: true }), member("Mia", { isManager: true })]);
  assert.deepEqual(sorted.map((item) => item.displayName), ["Mia", "Max", "Bob", "Zoe"]);
});

test("解析：没给的权限一律当没有", () => {
  const detail = normalizeConversationDetail({
    conversation: conversationOf(),
    notice: null,
    members: [{ ...BEN, isManager: true, notInStore: true, canRemove: true }, { ...ME }],
    permissions: { canSend: true, canAddMembers: true },
  });
  assert.deepEqual(detail.permissions, { canSend: true, canManage: false, canAddMembers: true, canLeave: false, canDissolve: false, canPin: false, canSetIcon: false });
  assert.deepEqual(detail.members.map(({ notInStore, canRemove }) => [notInStore, canRemove]), [[true, true], [false, false]]);
  assert.equal(normalizeMe({ ...ME }).isAdmin, false);
  // 旧版服务端不带这一项：当作不能发文件，「+」面板里没有入口。
  assert.deepEqual([undefined, -1, "9", 9].map((maxFileBytes) => normalizeMe({ ...ME, maxFileBytes }).maxFileBytes), [0, 0, 0, 9]);
  assert.deepEqual(normalizeDirectoryUsers([{ ...BEN, storeCodes: ["1028", 3], isManager: true, inConversation: true }, { displayName: "没有编号" }]), [
    { ...BEN, storeCodes: ["1028"], isManager: true, inConversation: true },
  ]);
  assert.deepEqual(normalizeDirectoryStores([{ storeCode: "1028", storeName: null, hasStoreGroup: true }, {}]), [
    { storeCode: "1028", storeName: "1028", hasStoreGroup: true },
  ]);
});
