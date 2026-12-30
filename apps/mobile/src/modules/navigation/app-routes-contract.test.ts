import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TAB_PATHS } from "./default-route";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(moduleDir, "../../..");

const EXISTING_REAL_PAGE_FILES = [
  "app/(auth)/login.tsx",
  "app/privacy.tsx",
  "app/(shell)/home.tsx",
  "app/(shell)/cart.tsx",
  "app/(shell)/orders.tsx",
  "app/(shell)/preorders/index.tsx",
  "app/(shell)/preorders/[activationGuid].tsx",
  "app/(shell)/installment-orders.tsx",
  "app/(shell)/store-vouchers.tsx",
  "app/(shell)/store-cash/index.tsx",
  "app/(shell)/store-cash/deposit-new.tsx",
  "app/(shell)/store-cash/expense-new.tsx",
  "app/(shell)/store-cash/balance-new.tsx",
  "app/(shell)/store-cash/record-detail.tsx",
  "app/(shell)/pos-settings/index.tsx",
  "app/(shell)/pos-settings/store.tsx",
  "app/(shell)/pos-settings/device.tsx",
  "app/(shell)/pos-messages/index.tsx", // 收银屏消息：消息记录
  "app/(shell)/pos-messages/new.tsx", // 收银屏消息：写消息
  "app/(shell)/pos-messages/detail.tsx", // 收银屏消息：详情与回执
  "app/(shell)/mail/index.tsx", // 邮件：收件箱
  "app/(shell)/mail/read.tsx", // 邮件：读信
  "app/(shell)/mail/compose.tsx", // 邮件：写信 / 回复 / 转发
  "app/(shell)/chat/index.tsx", // 群聊：列表
  "app/(shell)/chat/room.tsx", // 群聊：聊天页
  "app/(shell)/chat/new.tsx", // 群聊：新建群聊
  "app/(shell)/chat/info.tsx", // 群聊：群聊信息
  "app/(shell)/chat/members.tsx", // 群聊：全部成员
  "app/(shell)/chat/add-members.tsx", // 群聊：拉人
  "app/(shell)/daily-closes/index.tsx",
  "app/(shell)/daily-closes/detail.tsx",
  "app/(shell)/face-hub.tsx",
  "app/(shell)/face-unwelcome/index.tsx",
  "app/(shell)/face-unwelcome/entry-new.tsx",
  "app/(shell)/face-match-settings.tsx",
  "app/(shell)/face-capture-results.tsx",
  "app/(shell)/notifications.tsx",
  "app/(shell)/seasonal-cards.tsx",
  "app/(shell)/container-new-products.tsx",
  "app/(shell)/app-install.tsx",
  "app/(shell)/warehouse.tsx",
  "app/(shell)/containers/index.tsx",
  "app/(shell)/containers/[containerGuid]/index.tsx",
  "app/(shell)/product-query.tsx",
  "app/(shell)/product-insights.tsx",
  "app/(shell)/domestic-purchase.tsx",
  "app/(shell)/local-supplier-invoices.tsx",
  "app/(shell)/advertisements.tsx",
  "app/(shell)/promotions.tsx",
  "app/(shell)/reports.tsx",
  "app/(shell)/attendance-personal.tsx",
  "app/(shell)/attendance-management.tsx",
  "app/(shell)/attendance-overtime.tsx", // 创建 / 修改 / 撤销某个班次的加班
  "app/(shell)/attendance-overtime-shifts.tsx", // 创建加班：选员工和班次
  "app/(shell)/users/index.tsx",
  "app/(shell)/staff/[userGuid].tsx", // 旧员工详情：已改成重定向壳（保留文件，旧入口 / 书签 / 推送仍可用）
  "app/(shell)/users/[userGuid]/index.tsx", // 统一人员详情（店长版 / 管理员版）
  "app/(shell)/users/[userGuid]/login-records.tsx", // 登录记录（承接 user-admin 的同名页）
  "app/(shell)/users/[userGuid]/access.tsx",
  "app/(shell)/users/[userGuid]/edit.tsx",
  "app/(shell)/users/[userGuid]/profile.tsx", // 个人信息（员工个人信息维护）编辑页
  "app/(shell)/users/[userGuid]/pos-terminal-permissions.tsx",
  "app/(shell)/users/notices/index.tsx", // 员工通知：发送记录
  "app/(shell)/users/notices/send.tsx", // 员工通知：批量核对收件人
  "app/(shell)/device-management.tsx",
  "app/(shell)/employee-profile.tsx",
  "app/(shell)/employee-profile-review/index.tsx",
  "app/(shell)/employee-profile-review/[requestId].tsx",
  "app/(shell)/settings.tsx",
] as const;

const EXISTING_TAB_PATHS = {
  home: "/(shell)/home",
  orders: "/(shell)/orders",
  cart: "/(shell)/cart",
  warehouse: "/(shell)/warehouse",
  "domestic-purchase": "/(shell)/domestic-purchase",
  "local-supplier-invoices": "/(shell)/local-supplier-invoices",
  "installment-orders": "/(shell)/installment-orders",
  advertisements: "/(shell)/advertisements",
  promotions: "/(shell)/promotions",
  reports: "/(shell)/reports",
  "store-vouchers": "/(shell)/store-vouchers",
  "store-cash": "/(shell)/store-cash",
  "pos-settings": "/(shell)/pos-settings",
  "pos-messages": "/(shell)/pos-messages",
  mail: "/(shell)/mail",
  chat: "/(shell)/chat",
  "daily-closes": "/(shell)/daily-closes",
  "face-hub": "/(shell)/face-hub",
  "face-unwelcome": "/(shell)/face-unwelcome",
  "face-match-settings": "/(shell)/face-match-settings",
  "face-capture-results": "/(shell)/face-capture-results",
  notifications: "/(shell)/notifications",
  "seasonal-cards": "/(shell)/seasonal-cards",
  "container-new-products": "/(shell)/container-new-products",
  containers: "/(shell)/containers",
  "app-install": "/(shell)/app-install",
  "attendance-personal": "/(shell)/attendance-personal",
  "attendance-management": "/(shell)/attendance-management",
  "product-query": "/(shell)/product-query",
  "product-insights": "/(shell)/product-insights",
  users: "/(shell)/users",
  "user-admin": "/(shell)/user-admin",
  roles: "/(shell)/roles",
  "employee-profile": "/(shell)/employee-profile",
  "employee-profile-review": "/(shell)/employee-profile-review",
  "device-management": "/(shell)/device-management",
  settings: "/(shell)/settings",
} as const;

async function assertFileExists(relativePath: string) {
  await access(resolve(mobileRoot, relativePath));
}

async function run() {
  assert.equal(
    EXISTING_REAL_PAGE_FILES.length,
    69,
    "导航改版前的真实业务页面必须全部保留（人员管理合并新增 users/[userGuid]/index、login-records、edit、profile 四页，员工通知新增 users/notices/index、send 两页，收银屏消息新增 pos-messages/index、new、detail 三页，群聊新增 chat/index、room、new、info、members、add-members 六页，邮件新增 mail/index、read、compose 三页，加班新增 attendance-overtime、attendance-overtime-shifts 两页）"
  );
  await Promise.all(EXISTING_REAL_PAGE_FILES.map(assertFileExists));
  await assertFileExists("app/(shell)/workbench.tsx");
  await assertFileExists("app/(shell)/containers/_layout.tsx");
  await assertFileExists("app/(shell)/store-cash/_layout.tsx");
  await assertFileExists("app/(shell)/pos-settings/_layout.tsx");
  await assertFileExists("app/(shell)/pos-messages/_layout.tsx");
  await assertFileExists("app/(shell)/chat/_layout.tsx");
  await assertFileExists("app/(shell)/mail/_layout.tsx");
  await assertFileExists("app/(shell)/daily-closes/_layout.tsx");
  await assertFileExists("app/(shell)/face-unwelcome/_layout.tsx");
  await assertFileExists("app/(shell)/users/_layout.tsx");

  assert.equal(
    EXISTING_REAL_PAGE_FILES.filter((path) => path.startsWith("app/(shell)/")).length,
    67,
    "除认证和隐私政策外，所有真实业务页面（含详情）都必须位于 Shell Stack"
  );
  await assert.rejects(
    () => access(resolve(mobileRoot, "app/(tabs)")),
    { code: "ENOENT" },
    "迁移完成后不得遗留旧 Tabs 目录"
  );

  for (const [routeName, expectedPath] of Object.entries(EXISTING_TAB_PATHS)) {
    assert.equal(
      TAB_PATHS[routeName],
      expectedPath,
      `既有深链 ${routeName} 不得因工作台改版改变`
    );
  }

  assert.equal(
    TAB_PATHS.workbench,
    "/(shell)/workbench",
    "工作台是唯一允许新增的 Tab 路由"
  );
  assert.equal(
    "task-center" in TAB_PATHS,
    false,
    "生产路由表不得包含已移除的任务中心"
  );

  const [shellLayout, rootLayout, appIndex, legacyAttendance, navigationSources, zhCommon, enCommon] =
    await Promise.all([
      readFile(resolve(mobileRoot, "app/(shell)/_layout.tsx"), "utf8"),
      readFile(resolve(mobileRoot, "app/_layout.tsx"), "utf8"),
      readFile(resolve(mobileRoot, "app/index.tsx"), "utf8"),
      readFile(resolve(mobileRoot, "app/(shell)/attendance.tsx"), "utf8"),
      readFile(resolve(mobileRoot, "src/modules/navigation/default-route.ts"), "utf8"),
      readFile(resolve(mobileRoot, "src/locales/zh/common.json"), "utf8"),
      readFile(resolve(mobileRoot, "src/locales/en/common.json"), "utf8"),
    ]);

  assert.match(shellLayout, /anchor:\s*"workbench"/);
  assert.match(shellLayout, /<Stack\b/);
  assert.doesNotMatch(shellLayout, /\bTabs\b/);
  assert.match(rootLayout, /<Stack\.Screen\s+name="\(shell\)"/);
  assert.doesNotMatch(rootLayout, /<Stack\.Screen\s+name="\(tabs\)"/);
  assert.match(appIndex, /\/?\(shell\)\/workbench/);
  assert.match(legacyAttendance, /\/?\(shell\)\/attendance-personal/);
  assert.doesNotMatch(navigationSources, /task-center/);
  assert.doesNotMatch(shellLayout, /name="task-center"/);

  const zhTabs = JSON.parse(zhCommon).tabs;
  const enTabs = JSON.parse(enCommon).tabs;
  assert.deepEqual(
    {
      workbench: zhTabs.workbench,
      scan: zhTabs.scan,
      checkIn: zhTabs.checkIn,
      reports: zhTabs.reports,
      me: zhTabs.me,
    },
    {
      workbench: "工作台",
      scan: "扫码查询",
      checkIn: "打卡",
      reports: "报表",
      me: "我的",
    },
    "中文一级导航文案必须精确匹配产品定义"
  );
  assert.deepEqual(
    {
      workbench: enTabs.workbench,
      scan: enTabs.scan,
      checkIn: enTabs.checkIn,
      reports: enTabs.reports,
      me: enTabs.me,
    },
    {
      workbench: "Home",
      scan: "Scan",
      checkIn: "Clock in",
      reports: "Reports",
      me: "Me",
    },
    "英文一级导航文案必须精确匹配产品定义"
  );
}

void run();
