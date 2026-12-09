import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeDeviceAgentEnrollmentToken } from "./api";
import {
  buildDeviceAgentEnrollRequest,
  buildDeviceAgentEnrollShareMessage,
  DEVICE_AGENT_ENROLL_DEFAULT_VALIDITY,
  DEVICE_AGENT_ENROLL_NOTE_MAX,
  DEVICE_AGENT_ENROLL_VALIDITY_MINUTES,
  EMPTY_DEVICE_AGENT_ENROLL_FORM,
  filterDeviceAgentEnrollStores,
  formatDeviceAgentEnrollExpiry,
  formatDeviceAgentEnrollStore,
  isDeviceAgentEnrollmentExpired,
  listDeviceAgentEnrollModes,
} from "./enroll-logic";

const here = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(here, "../../..");
const repoRoot = resolve(mobileRoot, "../..");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));

// ───────── 有效期与网页端、主后台一致 ─────────
{
  // OTA 旧线的源码树里没有网页端设备管家页（只在 main 上对照）；有这个文件时才比对。
  const webPath = resolve(repoRoot, "apps/web/src/pages/PosAdmin/DeviceAgent/logic.ts");
  if (existsSync(webPath)) {
    const match = /DEVICE_AGENT_TOKEN_VALIDITY_MINUTES\s*=\s*\[([^\]]+)\]/.exec(readFileSync(webPath, "utf8"));
    assert.ok(match, "网页端有效期选项还在");
    assert.deepEqual(
      match[1].split(",").map((item) => Number(item.trim())).filter(Number.isFinite),
      [...DEVICE_AGENT_ENROLL_VALIDITY_MINUTES],
      "手机端四档有效期与网页端相同",
    );
  }
  assert.equal(DEVICE_AGENT_ENROLL_DEFAULT_VALIDITY, 1440, "默认 24 小时（主后台不传时也是 24 小时）");
  for (const minutes of DEVICE_AGENT_ENROLL_VALIDITY_MINUTES) {
    assert.ok(minutes >= 5 && minutes <= 7 * 24 * 60, `${minutes} 在主后台接受的 5 分钟到 7 天之间`);
  }
}

// ───────── 表单 → 请求 ─────────
{
  assert.deepEqual(buildDeviceAgentEnrollRequest(EMPTY_DEVICE_AGENT_ENROLL_FORM), { request: null, error: "storeRequired" });
  assert.deepEqual(buildDeviceAgentEnrollRequest({ ...EMPTY_DEVICE_AGENT_ENROLL_FORM, storeCode: "  " }), { request: null, error: "storeRequired" });
  assert.deepEqual(
    buildDeviceAgentEnrollRequest({ storeCode: " 1012 ", validMinutes: 60, note: "  " }),
    { request: { storeCode: "1012", validMinutes: 60 }, error: null },
    "门店去空白；空备注不带",
  );
  assert.deepEqual(
    buildDeviceAgentEnrollRequest({ storeCode: "1012", validMinutes: 10080, note: " 前台 2 号 " }),
    { request: { storeCode: "1012", validMinutes: 10080, note: "前台 2 号" }, error: null },
  );
  const longNote = "备".repeat(DEVICE_AGENT_ENROLL_NOTE_MAX + 1);
  assert.deepEqual(buildDeviceAgentEnrollRequest({ storeCode: "1012", validMinutes: 1440, note: longNote }), { request: null, error: "noteTooLong" });
  assert.equal(
    buildDeviceAgentEnrollRequest({ storeCode: "1012", validMinutes: 1440, note: `  ${"备".repeat(DEVICE_AGENT_ENROLL_NOTE_MAX)}  ` }).error,
    null,
    "上限按去掉首尾空白后的长度算",
  );
}

// ───────── 两种扫码方式 ─────────
assert.deepEqual(listDeviceAgentEnrollModes({ provisioningQrPayload: "{\"a\":1}" }), ["provision", "code"], "有大码时全新平板排第一");
assert.deepEqual(listDeviceAgentEnrollModes({ provisioningQrPayload: null }), ["code"], "服务器没放安装包：只剩已装好管家这一种");

// ───────── 门店显示与搜索 ─────────
{
  const stores = [
    { storeCode: "1013", storeName: "Kotara" },
    { storeCode: "1012", storeName: "Glendale" },
    { storeCode: "2015", storeName: null },
    { storeCode: "1042", storeName: "1042" },
  ];
  assert.equal(formatDeviceAgentEnrollStore("1012", stores), "Glendale (1012)");
  assert.equal(formatDeviceAgentEnrollStore("2015", stores), "2015", "没有名称只写编号");
  assert.equal(formatDeviceAgentEnrollStore("1042", stores), "1042", "名称就是编号时不重复");
  assert.equal(formatDeviceAgentEnrollStore("9999", stores), "9999", "列表里没有（门店列表没读到）也能显示");
  assert.equal(formatDeviceAgentEnrollStore("1012", undefined), "1012");
  assert.deepEqual(filterDeviceAgentEnrollStores(stores, "").map((store) => store.storeCode), ["1042", "2015", "1012", "1013"], "按名称排序");
  assert.deepEqual(filterDeviceAgentEnrollStores(stores, " kot ").map((store) => store.storeCode), ["1013"], "名称不分大小写");
  assert.deepEqual(filterDeviceAgentEnrollStores(stores, "101").map((store) => store.storeCode), ["1012", "1013"], "按编号也能搜");
  assert.deepEqual(filterDeviceAgentEnrollStores(stores, "zzz"), []);
  assert.equal(stores[0].storeCode, "1013", "不改调用方传入的数组");
}

// ───────── 到期与显示 ─────────
{
  const expires = "2026-12-10T06:42:00Z";
  const at = Date.parse(expires);
  assert.equal(isDeviceAgentEnrollmentExpired(expires, at - 1), false);
  assert.equal(isDeviceAgentEnrollmentExpired(expires, at), true, "到点即过期（与主后台 ExpiresAtUtc <= now 一致）");
  assert.equal(isDeviceAgentEnrollmentExpired(null, at), false, "读不懂失效时间不替服务端下结论");
  assert.equal(isDeviceAgentEnrollmentExpired("not-a-date", at), false);
  // 本机时间，始终带日期：分享出去的文字过后再看也不会误会是哪天。
  const local = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  assert.equal(
    formatDeviceAgentEnrollExpiry(expires),
    `${pad(local.getMonth() + 1)}-${pad(local.getDate())} ${pad(local.getHours())}:${pad(local.getMinutes())}`,
  );
  assert.equal(formatDeviceAgentEnrollExpiry(null), "—");
  assert.equal(formatDeviceAgentEnrollExpiry("bad"), "—");
}

// ───────── 分享文字：只有开通码，不含大码内容；中英文案都有占位 ─────────
{
  const calls: [string, Record<string, unknown> | undefined][] = [];
  const t = (key: string, options?: Record<string, unknown>) => {
    calls.push([key, options]);
    return key;
  };
  buildDeviceAgentEnrollShareMessage(t, { token: "ABCDE-FGHJK-LMNPQ-RSTUV", expiresAtUtc: null }, "Glendale (1012)");
  assert.deepEqual(calls, [["enroll.shareMessage", { store: "Glendale (1012)", token: "ABCDE-FGHJK-LMNPQ-RSTUV", expires: "—" }]]);
  for (const language of ["zh", "en"]) {
    const enroll = readJson(resolve(mobileRoot, `src/locales/${language}/screens/deviceAgent.json`)).enroll;
    for (const placeholder of ["{{store}}", "{{token}}", "{{expires}}"]) {
      assert.ok(enroll.shareMessage.includes(placeholder), `${language} 分享文字含 ${placeholder}`);
    }
    assert.ok(enroll.leaveContent.includes("{{time}}"), `${language} 离开确认写明失效时间`);
    for (const minutes of DEVICE_AGENT_ENROLL_VALIDITY_MINUTES) {
      assert.ok(enroll.validityOptions[String(minutes)], `${language} 有 ${minutes} 分钟这一档的文案`);
    }
  }
}

// ───────── 接口响应规范化 ─────────
{
  const payload = "{\"android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME\":\"vip.hotbargain.agent/.AdminReceiver\"}";
  assert.deepEqual(
    normalizeDeviceAgentEnrollmentToken({
      token: " abcde-fghjk-lmnpq-rstuv ",
      storeCode: " 1012 ",
      expiresAtUtc: "2026-12-10T06:42:00Z",
      provisioningQrPayload: payload,
      extra: "ignored",
    }),
    { token: "ABCDE-FGHJK-LMNPQ-RSTUV", storeCode: "1012", expiresAtUtc: "2026-12-10T06:42:00Z", provisioningQrPayload: payload },
    "白名单映射；开通码统一大写去空白",
  );
  assert.equal(
    normalizeDeviceAgentEnrollmentToken({ token: "ABCDE-FGHJK-LMNPQ-RSTUV", storeCode: "1012", expiresAtUtc: null, provisioningQrPayload: null }).provisioningQrPayload,
    null,
  );
  assert.equal(
    normalizeDeviceAgentEnrollmentToken({ token: "ABCDE-FGHJK-LMNPQ-RSTUV", storeCode: "1012", provisioningQrPayload: "x".repeat(5000) }).provisioningQrPayload,
    null,
    "异常大的大码内容不画（二维码放不下），退回只有开通码",
  );
  // 认不出的开通码直接报错，不把乱码当开通码显示（字母表去掉了 0/1/I/O）。
  for (const token of ["", "ABCDE-FGHJK-LMNPQ", "ABCDE-FGHJK-LMNPQ-RSTU0", "ABCDEFGHJKLMNPQRSTUV", null]) {
    assert.throws(() => normalizeDeviceAgentEnrollmentToken({ token, storeCode: "1012" }), /Unexpected enrollment token response/);
  }
  assert.throws(() => normalizeDeviceAgentEnrollmentToken(null), /Unexpected enrollment token response/);
}
{
  // 与主后台的开通码格式一致：5 位一组、4 组，字母表同 DeviceAgentCredentials。
  const support = readFileSync(resolve(repoRoot, "services/backend/BlazorApp.Api/Services/DeviceAgent/DeviceAgentSupport.cs"), "utf8");
  assert.ok(support.includes('EnrollmentTokenAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"'), "主后台开通码字母表没变（去掉 0/1/I/O）");
  assert.ok(/EnrollmentTokenLength\s*=\s*20;/.test(support), "主后台开通码仍是 20 位（显示成 4 组）");
}

console.log("device-agent enroll-logic tests passed");
