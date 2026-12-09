import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, within } from "@testing-library/react-native";

import {
  normalizeRemoteAssistClientConfig,
  normalizeRemoteAssistClientState,
} from "./remote-assist-contract";
import {
  groupRemoteId,
  RemoteAssistLoginDialog,
  remoteAssistNeedsAttention,
} from "./remote-assist-login-dialog";
import type { RemoteAssistReadiness } from "./remote-assist-registrar";
import type { RemoteAssistService, RemoteAssistView } from "./remote-assist-service";
import { useRemoteAssistSetup } from "./use-remote-assist-setup";

import { usePosSound } from "@/ui/feedback/pos-sound-context";

jest.mock("@/ui/feedback/pos-sound-context", () => ({ usePosSound: jest.fn() }));

const mockUsePosSound = jest.mocked(usePosSound);

beforeEach(() => {
  mockUsePosSound.mockReturnValue({ play: jest.fn() } as never);
});

const CONFIG = normalizeRemoteAssistClientConfig({
  idServer: "rd.hotbargain.vip:21116",
  relayServer: "rd.hotbargain.vip:21117",
  artifact: {
    version: "1.4.9-hb1",
    versionCode: 20,
    versionName: "1.4.9",
    sha256: "cd".repeat(32),
    sizeBytes: 1000,
    packageName: "com.hbweb.rustdesk",
    signingCertificateSha256: "AB".repeat(32),
  },
});

const NOT_INSTALLED = {
  installed: false,
  versionCode: null,
  versionName: null,
  signingCertificateSha256: null,
  officialClientInstalled: false,
} as const;

const INSTALLED_VIEW: RemoteAssistView = {
  kind: "loaded",
  installed: {
    ...NOT_INSTALLED,
    installed: true,
    versionCode: 6707,
    versionName: "1.4.9",
    signingCertificateSha256: "AB".repeat(32),
  },
  server: { status: "ready", config: CONFIG },
  action: "open",
};

const CLIENT_READY = {
  protocol: 2,
  configReady: true,
  id: "1242514838",
  versionCode: 6707,
  screenCaptureReady: true,
  inputEnabled: true,
  startOnBoot: true,
  canStartOnBoot: true,
  permanentPasswordSet: true,
  verificationMethod: "use-permanent-password",
  approveMode: "password",
};

function readiness(
  registration: RemoteAssistReadiness["registration"],
  client: Record<string, unknown> | null = CLIENT_READY,
): RemoteAssistReadiness {
  return {
    registration,
    client: client ? normalizeRemoteAssistClientState({ ...CLIENT_READY, ...client }) : null,
    deviceSecure: false,
  };
}

function fakeService(
  view: RemoteAssistView,
  sync: RemoteAssistReadiness,
  overrides: Record<string, unknown> = {},
) {
  return {
    supported: true,
    canOpenClientAppDetails: true,
    load: jest.fn(async () => view),
    sync: jest.fn(async () => sync),
    install: jest.fn(async () => "installer-opened" as const),
    open: jest.fn(async () => undefined),
    runSetupStep: jest.fn(async (_step: string) => undefined),
    openClientAppDetails: jest.fn(async () => undefined),
    cleanupDownloadedPackage: jest.fn(async () => undefined),
    ...overrides,
  } as unknown as RemoteAssistService & {
    open: jest.Mock;
    runSetupStep: jest.Mock;
    install: jest.Mock;
  };
}

/**
 * 与登录路由同样的接法：hook 读状态，对话框只负责显示和转交动作。
 * 安卓 12（API 31）没有「受限制的设置」，清单按普通口径显示；受限场景在单独的用例里用本地文件安装来源触发。
 */
function Harness({
  locale = "zh",
  onClose,
  service,
}: Readonly<{ locale?: "zh" | "en"; onClose(): void; service: RemoteAssistService }>) {
  const setup = useRemoteAssistSetup({ androidApiLevel: 31, service });
  return (
    <RemoteAssistLoginDialog
      deviceCode="POS_1042_0047"
      locale={locale}
      onClose={onClose}
      setup={setup}
      storeCode="1042"
    />
  );
}

async function renderDialog(service: RemoteAssistService, locale: "zh" | "en" = "zh") {
  const onClose = jest.fn();
  const screen = await render(<Harness locale={locale} onClose={onClose} service={service} />);
  // 等 hook 挂载时的 load + sync 跑完。
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return { onClose, screen };
}

const rowValue = (screen: Awaited<ReturnType<typeof render>>, id: string) =>
  screen.getByTestId(`login-remote-assist-row-${id}-value`).props.children;

test("已就绪且已登记：绿色结论、五行全部办好、远程号三位一组，主按钮是「关闭」", async () => {
  const service = fakeService(INSTALLED_VIEW, readiness("registered"));
  const { onClose, screen } = await renderDialog(service);

  expect(screen.getByTestId("login-remote-assist-verdict-title").props.children).toBe("总部可以远程帮你");
  expect(screen.getByTestId("login-remote-assist-verdict-body").props.children).toBe(
    "不用做什么，总部从地址簿直接连进来。",
  );
  expect(rowValue(screen, "install")).toBe("已安装");
  expect(rowValue(screen, "registration")).toBe("已登记");
  expect(rowValue(screen, "boot")).toBe("已开启");
  expect(rowValue(screen, "input")).toBe("已开启");
  expect(rowValue(screen, "screen")).toBe("已开始");

  const id = screen.getByTestId("login-remote-assist-id");
  expect(id.props.accessibilityLabel).toBe("远程号 1 242 514 838");
  for (const group of ["1", "242", "514", "838"]) expect(within(id).getByText(group)).toBeTruthy();
  expect(screen.getByText("总部问起时，报这个号码")).toBeTruthy();
  expect(screen.getByTestId("login-remote-assist-device").props.children).toBe("门店 1042 · POS_1042_0047");
  // 已登记：不提临时密码。
  expect(screen.queryByTestId("login-remote-assist-temp-password")).toBeNull();
  expect(screen.queryByTestId("login-remote-assist-setup")).toBeNull();

  await act(async () => {
    fireEvent.press(screen.getByTestId("login-remote-assist-open"));
  });
  expect(service.open).toHaveBeenCalledTimes(1);
  await act(async () => {
    fireEvent.press(screen.getByTestId("login-remote-assist-done"));
  });
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () => {
    fireEvent.press(screen.getByTestId("login-remote-assist-close"));
  });
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(remoteAssistNeedsAttention({ kind: "done" })).toBe(false);
  await screen.unmount();
});

test("还差 3 步：黄色结论写明步数，缺的几行写「要你点一下」，「一键配置」跑向导下一步", async () => {
  const service = fakeService(
    INSTALLED_VIEW,
    // 登录页没有收银员票据：登记一行只能等收银员登录后自动完成。
    readiness("cashier-offline", { canStartOnBoot: false, inputEnabled: false, screenCaptureReady: false }),
  );
  const { screen } = await renderDialog(service);

  expect(screen.getByTestId("login-remote-assist-verdict-title").props.children).toBe("还差 3 步");
  expect(screen.getByTestId("login-remote-assist-verdict-body").props.children).toBe(
    "点「一键配置」，跟着提示点 3 下，约 1 分钟。",
  );
  expect(rowValue(screen, "install")).toBe("已安装");
  expect(rowValue(screen, "registration")).toBe("收银员登录后自动登记");
  expect(rowValue(screen, "boot")).toBe("要你点一下");
  expect(rowValue(screen, "input")).toBe("要你点一下");
  expect(rowValue(screen, "screen")).toBe("要你点一下");
  expect(screen.getByText("一键配置")).toBeTruthy();
  expect(screen.queryByTestId("login-remote-assist-done")).toBeNull();

  await act(async () => {
    fireEvent.press(screen.getByTestId("login-remote-assist-setup"));
  });
  expect(service.runSetupStep).toHaveBeenCalledTimes(1);
  expect(service.runSetupStep).toHaveBeenCalledWith("permissions");
  expect(screen.getByTestId("login-remote-assist-feedback").props.children).toMatch(/在弹出的对话框点「允许」/u);
  await screen.unmount();
});

test("无障碍那一步：沿用设置页的「受限制的设置」引导和放行入口", async () => {
  const service = fakeService(
    {
      ...INSTALLED_VIEW,
      installed: { ...(INSTALLED_VIEW as Extract<RemoteAssistView, { kind: "loaded" }>).installed, installedFromUntrustedSource: true },
    } as RemoteAssistView,
    readiness("registered", { inputEnabled: false }),
  );
  const { screen } = await renderDialog(service);

  expect(screen.getByTestId("login-remote-assist-verdict-title").props.children).toBe("还差 1 步");
  expect(rowValue(screen, "input")).toBe("被系统限制，需先放行");
  expect(screen.getByTestId("login-remote-assist-restricted")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByTestId("login-remote-assist-app-details"));
  });
  expect((service as unknown as { openClientAppDetails: jest.Mock }).openClientAppDetails).toHaveBeenCalledTimes(1);
  await screen.unmount();
});

test("没登记、RustDesk 还允许临时密码：远程号下面加一行临时密码小字；只用固定密码时不加", async () => {
  const service = fakeService(
    INSTALLED_VIEW,
    readiness("cashier-offline", { verificationMethod: "use-both-passwords" }),
  );
  const { screen } = await renderDialog(service);
  // 一键配置已没有剩下的步骤：仍是绿色结论，但写明登记要等收银员登录。
  expect(screen.getByTestId("login-remote-assist-verdict-title").props.children).toBe("总部可以远程帮你");
  expect(screen.getByTestId("login-remote-assist-verdict-body").props.children).toMatch(/收银员登录后/u);
  expect(screen.getByTestId("login-remote-assist-temp-password").props.children).toBe(
    "还没登记到总部时，总部要用这个号码加上 RustDesk 里显示的临时密码连接。点「打开 RustDesk」可以看到密码。",
  );
  await screen.unmount();

  const permanentOnly = fakeService(INSTALLED_VIEW, readiness("cashier-offline"));
  const second = await renderDialog(permanentOnly);
  expect(second.screen.queryByTestId("login-remote-assist-temp-password")).toBeNull();
  await second.screen.unmount();
});

test("登录页读不到 RustDesk 状态：结论写「暂时读不到」，各行显示「—」，远程号让店员去 RustDesk 里看，不挂黄点", async () => {
  // 服务器配置缓存过期 + 没有收银员票据：登记器拿不到配置，client 为 null。
  const service = fakeService(INSTALLED_VIEW, readiness("server-not-ready", null));
  const { screen } = await renderDialog(service);

  expect(screen.getByTestId("login-remote-assist-verdict-title").props.children).toBe("暂时读不到状态");
  expect(rowValue(screen, "install")).toBe("已安装");
  expect(rowValue(screen, "boot")).toBe("—");
  expect(rowValue(screen, "input")).toBe("—");
  expect(rowValue(screen, "screen")).toBe("—");
  expect(screen.getByTestId("login-remote-assist-id-missing")).toBeTruthy();
  expect(screen.getByText("打开 RustDesk 查看")).toBeTruthy();
  expect(screen.getByTestId("login-remote-assist-open")).toBeTruthy();
  expect(remoteAssistNeedsAttention({ kind: "blocked", reason: "client-unreadable" })).toBe(false);
  await screen.unmount();
});

test("没装又连不上服务器：写明登录后去设置页安装，不给「打开 RustDesk」，按钮挂黄点", async () => {
  const service = fakeService(
    { kind: "loaded", installed: NOT_INSTALLED, server: { status: "unreachable" }, action: "none" },
    readiness("not-installed", null),
  );
  const { screen } = await renderDialog(service, "en");

  expect(screen.getByTestId("login-remote-assist-verdict-title").props.children).toBe("Remote help is not installed");
  expect(rowValue(screen, "install")).toBe("Install after a cashier signs in");
  expect(screen.queryByTestId("login-remote-assist-open")).toBeNull();
  expect(screen.getByTestId("login-remote-assist-retry")).toBeTruthy();
  expect(screen.getByText("Remote help")).toBeTruthy();
  expect(remoteAssistNeedsAttention({ kind: "blocked", reason: "server-unavailable" })).toBe(true);
  expect(
    remoteAssistNeedsAttention({ kind: "step", step: "install", remaining: ["install"] }),
  ).toBe(true);
  await screen.unmount();
});

test("没装、服务器就绪：一键配置第一步是下载安装，和设置页走同一条安装路径", async () => {
  const service = fakeService(
    { kind: "loaded", installed: NOT_INSTALLED, server: { status: "ready", config: CONFIG }, action: "install" },
    readiness("not-installed", null),
  );
  const { screen } = await renderDialog(service);
  expect(rowValue(screen, "install")).toBe("要你点一下");
  await act(async () => {
    fireEvent.press(screen.getByTestId("login-remote-assist-setup"));
  });
  expect(service.install).toHaveBeenCalledWith(CONFIG, expect.any(Function));
  await screen.unmount();
});

test("远程号按 RustDesk 的样子从右往左三位一组", () => {
  expect(groupRemoteId("1242514838")).toEqual(["1", "242", "514", "838"]);
  expect(groupRemoteId("123456789")).toEqual(["123", "456", "789"]);
  expect(groupRemoteId("12345")).toEqual(["12", "345"]);
  expect(groupRemoteId("123")).toEqual(["123"]);
  expect(groupRemoteId("hb-pad")).toEqual(["hb-pad"]);
});
