// 查找聊天记录：条件怎么变成请求，结果怎么排。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import axios from "axios";
import { createChatApi } from "./api";
import { describeHistoryRange, earliestHistoryDate, flattenHistory, nextHistoryCursor, NO_FILTER, toHistoryQuery } from "./history-filter";
import type { ChatRequest } from "./http";
import { BEN, messageOf, ROOM_ID } from "./test-data";

// 日期按手机时区算，测试固定成悉尼。
process.env.TZ = "Australia/Sydney";

test("没选条件：只列人说的话，群通知和打卡不列", () => {
  assert.deepEqual(toHistoryQuery(NO_FILTER), { kinds: ["text", "image", "voice", "file", "product", "order"] });
});

test("日期、说话人、图片一起用；结束那天整天都算", () => {
  assert.deepEqual(
    toHistoryQuery({ range: { startDate: "2026-12-20", endDate: "2026-12-21" }, sender: BEN, imagesOnly: true }),
    { kinds: ["image"], senderGuid: BEN.userGuid, from: "2026-12-19T13:00:00.000Z", to: "2026-12-21T13:00:00.000Z" },
  );
});

test("夏令时换钟那天是 23 或 25 小时，也不多不少", () => {
  const day = (date: string) => toHistoryQuery({ ...NO_FILTER, range: { startDate: date, endDate: date } });
  assert.deepEqual([day("2026-10-04").from, day("2026-10-04").to], ["2026-10-03T14:00:00.000Z", "2026-10-04T13:00:00.000Z"]);
  assert.deepEqual([day("2026-04-05").from, day("2026-04-05").to], ["2026-04-04T13:00:00.000Z", "2026-04-05T14:00:00.000Z"]);
});

test("日期的写法：同一天只写一个，不是今年的带年份", () => {
  const t = (key: string, options?: Record<string, unknown>) => `${key}|${options?.start}|${options?.end}`;
  const now = new Date(2026, 11, 26);
  assert.equal(describeHistoryRange(t, { startDate: "2026-12-26", endDate: "2026-12-26" }, now), "12-26");
  assert.equal(describeHistoryRange(t, { startDate: "2025-12-30", endDate: "2026-01-02" }, now), "history.range|2025-12-30|01-02");
  assert.equal(earliestHistoryDate(now), "2025-12-26");
});

test("结果从新到旧；往前翻从最早的一条接着找", () => {
  const newest = { items: [messageOf(8), messageOf(9)], hasMore: true };
  const older = { items: [messageOf(2), messageOf(5)], hasMore: false };
  assert.deepEqual(flattenHistory([newest, older]).map((message) => message.seq), [9, 8, 5, 2]);
  assert.deepEqual(flattenHistory(undefined), []);
  assert.deepEqual([nextHistoryCursor(newest), nextHistoryCursor(older)], [8, null]);
});

test("请求参数：类型要写成 kinds=a&kinds=b，服务端才认", async () => {
  const requests: ChatRequest[] = [];
  const api = createChatApi(async (request) => {
    requests.push(request);
    return { items: [], hasMore: false };
  });
  await api.findMessages(ROOM_ID, toHistoryQuery({ ...NO_FILTER, sender: BEN }), null);
  await api.findMessages(ROOM_ID, toHistoryQuery({ ...NO_FILTER, imagesOnly: true }), 8);
  const client = readFileSync(join(__dirname, "client.ts"), "utf8");
  assert.match(client, /paramsSerializer: \{ indexes: null \}/);
  const uris = requests.map(({ path, params }) => axios.getUri({ url: path, params, paramsSerializer: { indexes: null } }));
  assert.deepEqual(uris, [
    `/conversations/${ROOM_ID}/messages?kinds=text&kinds=image&kinds=voice&kinds=file&kinds=product&kinds=order&senderGuid=${BEN.userGuid}&limit=30`,
    `/conversations/${ROOM_ID}/messages?kinds=image&limit=30&beforeSeq=8`,
  ]);
});
