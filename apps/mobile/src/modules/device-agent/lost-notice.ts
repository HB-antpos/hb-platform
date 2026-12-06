// 平板丢失时屏幕上写什么：默认电话、两套文字（报失 / 员工未归还），以及电话规则。
// 策略编辑（policy-*.ts）和标记丢失（lost-*.ts）都要用，单独成文件，免得互相引用。
// 默认文字与主后台 DeviceAgentLostNoticeRules、网页端 createDefaultDeviceAgentLostNotice 一致（改那边要同步这里）。

/** 平板全屏页上的一套文字：中英大标题 + 留言。给捡到平板的人看，中英同屏，不随界面语言变。 */
export interface DeviceAgentLostNoticeText {
  titleEn: string;
  titleZh: string;
  message: string;
}

export interface DeviceAgentLostNotice {
  /** 默认联系电话；空着就在每次标记时现填。 */
  contactPhone: string;
  /** 报失：被盗、找不到、其它。 */
  lost: DeviceAgentLostNoticeText;
  /** 员工未归还。 */
  notReturned: DeviceAgentLostNoticeText;
}

export const DEVICE_AGENT_LOST_NOTICE_KINDS = ["lost", "notReturned"] as const;
export type DeviceAgentLostNoticeKind = (typeof DEVICE_AGENT_LOST_NOTICE_KINDS)[number];

export const DEVICE_AGENT_LOST_NOTICE_FIELDS = ["titleEn", "titleZh", "message"] as const;
export type DeviceAgentLostNoticeField = (typeof DEVICE_AGENT_LOST_NOTICE_FIELDS)[number];

export const DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH = 120;
export const DEVICE_AGENT_LOST_PHONE_MAX_LENGTH = 30;

/** 每一项最多几个字符；标题再长，平板上就要缩到看不清。 */
export const DEVICE_AGENT_LOST_NOTICE_LIMITS: Record<DeviceAgentLostNoticeField, number> = {
  titleEn: 40,
  titleZh: 20,
  message: DEVICE_AGENT_LOST_MESSAGE_MAX_LENGTH,
};

export const DEVICE_AGENT_LOST_NOTICE_DEFAULTS: Readonly<Record<DeviceAgentLostNoticeKind, Readonly<DeviceAgentLostNoticeText>>> = {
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
};

function field(source: unknown, key: string): unknown {
  return source && typeof source === "object" ? (source as Record<string, unknown>)[key] : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 一套文字收成能用的：留空的补默认；标题里的换行和连续空格并成一个空格（与主后台同一口径）。 */
export function normalizeDeviceAgentLostNoticeText(value: unknown, kind: DeviceAgentLostNoticeKind): DeviceAgentLostNoticeText {
  const defaults = DEVICE_AGENT_LOST_NOTICE_DEFAULTS[kind];
  return {
    titleEn: text(field(value, "titleEn")).replace(/\s+/g, " ") || defaults.titleEn,
    titleZh: text(field(value, "titleZh")).replace(/\s+/g, " ") || defaults.titleZh,
    message: text(field(value, "message")) || defaults.message,
  };
}

/** 没有这一节（旧版主后台）或缺项时用默认文字，电话留空。 */
export function normalizeDeviceAgentLostNotice(value: unknown): DeviceAgentLostNotice {
  return {
    contactPhone: text(field(value, "contactPhone")),
    lost: normalizeDeviceAgentLostNoticeText(field(value, "lost"), "lost"),
    notReturned: normalizeDeviceAgentLostNoticeText(field(value, "notReturned"), "notReturned"),
  };
}

/** 这个理由用哪一套文字；还没选理由时先按报失。 */
export function getDeviceAgentLostNoticeText(notice: DeviceAgentLostNotice, reasonCode: string | null): DeviceAgentLostNoticeText {
  return reasonCode === "NOT_RETURNED" ? notice.notReturned : notice.lost;
}

// ───────────────────────── 电话 ─────────────────────────

// 澳洲号码：+61 / 0 开头的座机与手机、1300 / 1800、13 xx xx（与主后台 DeviceAgentLostRules 同一条规则）。
const PHONE_PATTERN = /^(?:(?:\+61|0)[2-478]\d{8}|1[38]00\d{6}|13\d{4})$/;

/**
 * 电话去首尾空格。从通讯录复制的号码常夹着不换行空格和看不见的方向符：主后台只认普通空格，
 * 不换掉会被当成格式不对，而人在屏幕上看不出哪里错。
 */
export function cleanDeviceAgentLostPhone(value: string): string {
  return value.replace(/[‎‏‪-‮⁦-⁩]/g, "").replace(/\s/g, " ").trim();
}

export function isDeviceAgentLostPhone(value: string): boolean {
  const phone = cleanDeviceAgentLostPhone(value);
  return phone.length <= DEVICE_AGENT_LOST_PHONE_MAX_LENGTH && PHONE_PATTERN.test(phone.replace(/[ ()-]/g, ""));
}
