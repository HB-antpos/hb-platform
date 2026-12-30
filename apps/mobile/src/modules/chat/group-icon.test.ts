// 群图标：首字怎么取、颜色怎么定、换过的怎么显示、旧版和以后的服务端数据怎么处理。
import assert from "node:assert/strict";
import test from "node:test";
import { defaultIconOf, GROUP_ICON_COLORS, iconOf, isSameIcon, lettersOf, paintOf, toIconText } from "./group-icon";
import { normalizeConversationDetail } from "./normalize";
import { conversationOf } from "./test-data";

const storeOf = (storeCode: string, storeName: string | null) =>
  conversationOf({ kind: "store", storeCode, storeName, name: `${storeName ?? "Kotara"} 门店群` });

test("默认文字：前两个单词的首字母，中文取第一个字", () => {
  const cases: [string, string][] = [
    ["Kotara", "K"],
    ["Warners Bay", "WB"],
    ["Discount General Charlestown", "DG"],
    ["MORAYFIELD", "M"],
    ["  robinson   road ", "RR"],
    ["Mr. Discount", "MD"],
    ["Food & Drink", "FD"],
    ["(Test) store", "TS"],
    ["店长群", "店"],
    ["圣诞 Display", "圣"],
    ["Kotara 门店群", "K"],
    ["1042 Test", "1T"],
    ["", "?"],
  ];
  for (const [name, expected] of cases) assert.equal(lettersOf(name), expected, name);
});

test("在用的 29 家分店没有两家的图标完全一样", () => {
  const stores: [string, string][] = [
    ["1002", "Robinson Road"], ["1003", "Peninsula Fair"], ["1004", "Campbelltown"], ["1005", "Charlestown Square"],
    ["1006", "HB Warehouse"], ["1007", "Jesmond"], ["1008", "Pender Place"], ["1009", "Lake Haven"], ["1011", "Forster"],
    ["1012", "Glendale"], ["1013", "Orion"], ["1014", "Kawana"], ["1015", "Cronulla"], ["1016", "Greenhills"], ["1017", "Waratah"],
    ["1018", "Toukley"], ["1019", "Warners Bay"], ["1020", "Wallsend"], ["1022", "Raymond Terrace"], ["1023", "Oran Park"],
    ["1024", "Bankstown"], ["1025", "Tuggerah"], ["1026", "Discount General Charlestown"], ["1028", "Kotara"],
    ["1031", "Southport Park"], ["1033", "Top Ryde"], ["1039", "MORAYFIELD"], ["1042", "TestStore"], ["2010", "Hot Dollar Melrose"],
  ];
  const icons = stores.map(([code, name]) => defaultIconOf(storeOf(code, name)));
  assert.equal(new Set(icons.map(({ text, color }) => `${text} ${color}`)).size, 29);
  assert.deepEqual(defaultIconOf(storeOf("1028", "Kotara")), { text: "K", symbol: null, color: "rose" });
});

test("门店群改名不影响图标；取不到分店名称时用群名；普通群改名颜色不变", () => {
  const store = storeOf("1028", "Kotara");
  assert.deepEqual(defaultIconOf({ ...store, name: "随便改" }), defaultIconOf(store));
  assert.equal(defaultIconOf(storeOf("1028", null)).text, "K");
  const colors = GROUP_ICON_COLORS.map(({ name }) => name as string);
  assert.ok(colors.includes(defaultIconOf(storeOf("ABC", "Alpha")).color ?? ""), "代码末位不是数字也有颜色");
  const group = conversationOf({ name: "店长群" });
  assert.equal(defaultIconOf(group).text, "店");
  assert.equal(defaultIconOf({ ...group, name: "Managers" }).color, defaultIconOf(group).color);
});

test("换过的照换的显示；不认识的图案和颜色退回默认", () => {
  const store = storeOf("1028", "Kotara");
  const text = { text: "KT", symbol: null, color: "indigo" };
  const symbol = { text: null, symbol: "truck-outline", color: "orange" };
  assert.equal(iconOf({ ...store, icon: text }), text);
  assert.equal(iconOf({ ...store, icon: symbol }), symbol);
  assert.deepEqual(paintOf(text), { backgroundColor: "#4F46E5", symbol: null, text: "KT" });
  assert.deepEqual(paintOf(symbol), { backgroundColor: "#C2410C", symbol: "truck-outline", text: "" });
  for (const icon of [null, { ...symbol, symbol: "rocket" }, { ...text, color: "pink" }]) {
    assert.deepEqual(iconOf({ ...store, icon }), defaultIconOf(store));
  }
});

test("输入框的文字：去掉空格和表情，最多两个，英文大写", () => {
  for (const [input, expected] of [["kt", "KT"], [" k t x", "KT"], ["仓库发货", "仓库"], ["🎄圣", "圣"], ["-", ""], ["12", "12"]]) {
    assert.equal(toIconText(input), expected, input);
  }
  assert.equal(isSameIcon({ text: "K", symbol: null, color: "rose" }, { text: "K", symbol: null, color: "teal" }), false);
});

test("旧版服务端不带图标和权限：显示默认，不给入口", () => {
  const { icon: _icon, ...old } = storeOf("1028", "Kotara");
  const before = normalizeConversationDetail({ conversation: old, permissions: { canManage: true } });
  assert.equal(before.conversation.icon, null);
  assert.equal(before.permissions.canSetIcon, false);
  const icon = { text: null, symbol: "truck-outline", color: "orange" };
  const after = normalizeConversationDetail({ conversation: { ...old, icon }, permissions: { canSetIcon: true } });
  assert.deepEqual(after.conversation.icon, icon);
  assert.equal(after.permissions.canSetIcon, true);
  assert.equal(normalizeConversationDetail({ conversation: { ...old, icon: {} } }).conversation.icon, null);
});
