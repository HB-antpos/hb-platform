import assert from "node:assert/strict";
import test from "node:test";
import {
  DEVICE_AGENT_LOST_NOTICE_DEFAULTS,
  DEVICE_AGENT_LOST_NOTICE_FIELDS,
  DEVICE_AGENT_LOST_NOTICE_KINDS,
  DEVICE_AGENT_LOST_NOTICE_LIMITS,
  getDeviceAgentLostNoticeText,
  normalizeDeviceAgentLostNotice,
  normalizeDeviceAgentLostNoticeText,
} from "./lost-notice";

test("默认文字与主后台、网页端、管家一致，且都在上限以内", () => {
  assert.deepEqual(DEVICE_AGENT_LOST_NOTICE_DEFAULTS, {
    lost: {
      titleEn: "Lost tablet",
      titleZh: "丢失的平板",
      message: "This tablet has been reported lost. Please call the number below. 此平板已报失，请拨打下方电话。",
    },
    notReturned: {
      titleEn: "Please call us",
      titleZh: "请联系我们",
      message: "This tablet belongs to the store. Please bring it back, or call the number below. 这是门店的平板，请送回或拨打下方电话。",
    },
  });
  for (const kind of DEVICE_AGENT_LOST_NOTICE_KINDS) {
    for (const field of DEVICE_AGENT_LOST_NOTICE_FIELDS) {
      assert.ok(DEVICE_AGENT_LOST_NOTICE_DEFAULTS[kind][field].length <= DEVICE_AGENT_LOST_NOTICE_LIMITS[field], `${kind}.${field}`);
    }
  }
});

test("没有这一节或留空时补默认文字，电话留空不补", () => {
  for (const value of [undefined, null, "x", [], {}, { lost: null, notReturned: { titleEn: 1, message: "  " } }]) {
    assert.deepEqual(normalizeDeviceAgentLostNotice(value), { contactPhone: "", ...DEVICE_AGENT_LOST_NOTICE_DEFAULTS });
  }
});

test("标题并成一行，留言保留自己换的行", () => {
  assert.deepEqual(normalizeDeviceAgentLostNoticeText({ titleEn: " Please\n  call ", titleZh: "请 联系", message: " Line 1\n第二行 " }, "lost"), {
    titleEn: "Please call",
    titleZh: "请 联系",
    message: "Line 1\n第二行",
  });
});

test("只有「员工未归还」用另一套文字；没选理由先按报失", () => {
  const notice = normalizeDeviceAgentLostNotice(null);
  assert.equal(getDeviceAgentLostNoticeText(notice, "NOT_RETURNED").titleZh, "请联系我们");
  for (const reason of ["STOLEN", "MISSING", "OTHER", null]) {
    assert.equal(getDeviceAgentLostNoticeText(notice, reason).titleZh, "丢失的平板");
  }
});
