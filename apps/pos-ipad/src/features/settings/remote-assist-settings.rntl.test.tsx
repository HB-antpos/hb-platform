import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, within } from "@testing-library/react-native";
import { AppState } from "react-native";

import { RemoteAssistCard } from "./remote-assist-settings";

import {
  normalizeRemoteAssistClientConfig,
  normalizeRemoteAssistClientState,
} from "@/features/remote-assist/remote-assist-contract";
import type {
  RemoteAssistService,
  RemoteAssistView,
} from "@/features/remote-assist/remote-assist-service";
import { usePosSound } from "@/ui/feedback/pos-sound-context";

jest.mock("@/ui/feedback/pos-sound-context", () => ({ usePosSound: jest.fn() }));

const mockUsePosSound = jest.mocked(usePosSound);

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

function fakeService(view: RemoteAssistView, overrides: Partial<RemoteAssistService> = {}) {
  return {
    supported: true,
    load: jest.fn(async () => view),
    install: jest.fn(async (_config, onProgress?: (progress: { bytesWritten: number; totalBytes: number }) => void) => {
      onProgress?.({ bytesWritten: 500, totalBytes: 1000 });
      return "installer-opened" as const;
    }),
    open: jest.fn(async () => undefined),
    cleanupDownloadedPackage: jest.fn(async () => undefined),
    sync: jest.fn(async () => ({ registration: "unsupported", client: null, deviceSecure: null })),
    ...overrides,
  } as unknown as RemoteAssistService & {
    install: jest.Mock;
    open: jest.Mock;
    cleanupDownloadedPackage: jest.Mock;
  };
}

beforeEach(() => {
  mockUsePosSound.mockReturnValue({ play: jest.fn() } as never);
});

test("not installed: shows the company server and installs on tap", async () => {
  const service = fakeService({
    kind: "loaded",
    installed: NOT_INSTALLED,
    server: { status: "ready", config: CONFIG },
    action: "install",
  });
  const screen = await render(<RemoteAssistCard locale="zh" service={service} />);
  expect(await screen.findByText("服务器：rd.hotbargain.vip")).toBeTruthy();
  expect(screen.getByText("未安装")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByTestId("settings-remote-assist-install"));
  });
  expect(service.install).toHaveBeenCalledWith(CONFIG, expect.any(Function));
  expect(screen.getByText("请在系统弹窗里点「安装」，装好后回到这里。")).toBeTruthy();
  expect(screen.queryByTestId("settings-remote-assist-open")).toBeNull();
});

test("installed and current: only offers to open, and cleans the cached package", async () => {
  const service = fakeService({
    kind: "loaded",
    installed: { ...NOT_INSTALLED, installed: true, versionCode: 20, versionName: "1.4.9", signingCertificateSha256: "AB".repeat(32) },
    server: { status: "ready", config: CONFIG },
    action: "open",
  });
  const screen = await render(<RemoteAssistCard locale="zh" service={service} />);
  expect(await screen.findByText("已安装 1.4.9")).toBeTruthy();
  expect(screen.queryByTestId("settings-remote-assist-install")).toBeNull();
  await act(async () => {
    fireEvent.press(screen.getByTestId("settings-remote-assist-open"));
  });
  expect(service.open).toHaveBeenCalledTimes(1);
  expect(service.cleanupDownloadedPackage).toHaveBeenCalled();
});

test("installed client shows the readiness checklist and warns about a PIN lock", async () => {
  const service = fakeService(
    {
      kind: "loaded",
      installed: { ...NOT_INSTALLED, installed: true, versionCode: 20, versionName: "1.4.9", signingCertificateSha256: "AB".repeat(32) },
      server: { status: "ready", config: CONFIG },
      action: "open",
    },
    {
      sync: jest.fn(async () => ({
        registration: "registered" as const,
        client: {
          configReady: true,
          id: "1242514838",
          versionCode: 6705,
          screenCaptureReady: false,
          inputEnabled: true,
          startOnBoot: true,
          canStartOnBoot: true,
          permanentPasswordSet: true,
          verificationMethod: "use-permanent-password",
          approveMode: "password",
        },
        deviceSecure: true,
      })) as unknown as RemoteAssistService["sync"],
    },
  );
  const screen = await render(<RemoteAssistCard locale="zh" service={service} />);

  expect(await screen.findByTestId("settings-remote-assist-checklist")).toBeTruthy();
  expect(screen.getByText("已登记")).toBeTruthy();
  const rowText = (id: string) =>
    within(screen.getByTestId(`settings-remote-assist-check-${id}`)).getByText(/已就绪|需处理/u).props.children;
  expect(rowText("screen")).toBe("需处理");
  expect(rowText("input")).toBe("已就绪");
  expect(rowText("lock")).toBe("需处理");
  expect(screen.getByTestId("settings-remote-assist-lock-hint")).toBeTruthy();
});

test("an older HB POS package asks for an installer update", async () => {
  // 旧原生包有远程协助模块、但没有登记接口：sync 返回 unsupported。
  const service = fakeService({
    kind: "loaded",
    installed: { ...NOT_INSTALLED, installed: true, versionCode: 20, versionName: "1.4.9", signingCertificateSha256: "AB".repeat(32) },
    server: { status: "ready", config: CONFIG },
    action: "open",
  });
  const screen = await render(<RemoteAssistCard locale="zh" service={service} />);

  expect(await screen.findByText("请更新 HB POS 安装包")).toBeTruthy();
  expect(screen.queryByTestId("settings-remote-assist-check-screen")).toBeNull();
  expect(screen.queryByTestId("settings-remote-assist-check-lock")).toBeNull();
});

test("signer conflict blocks install and explains how to fix it", async () => {
  const service = fakeService({
    kind: "loaded",
    installed: { ...NOT_INSTALLED, installed: true, versionCode: 10, versionName: "1.4.8", signingCertificateSha256: "EF".repeat(32), officialClientInstalled: true },
    server: { status: "ready", config: CONFIG },
    action: "conflict",
  });
  const screen = await render(<RemoteAssistCard locale="zh" service={service} />);
  expect(await screen.findByText("不是公司版")).toBeTruthy();
  expect(screen.getByText(/请先到系统「设置 › 应用」卸载/u)).toBeTruthy();
  expect(screen.getByText(/本机另装了官方 RustDesk/u)).toBeTruthy();
  expect(screen.queryByTestId("settings-remote-assist-install")).toBeNull();
  expect(screen.queryByTestId("settings-remote-assist-open")).toBeNull();
});

test("old native build without the module asks for a newer installer", async () => {
  const service = fakeService({ kind: "native-missing" });
  const screen = await render(<RemoteAssistCard locale="en" service={service} />);
  expect(await screen.findByText(/too old for remote assistance/u)).toBeTruthy();
  expect(screen.queryByTestId("settings-remote-assist-install")).toBeNull();
});

test("verification failure tells the cashier to download again", async () => {
  const service = fakeService(
    {
      kind: "loaded",
      installed: NOT_INSTALLED,
      server: { status: "ready", config: CONFIG },
      action: "install",
    },
    {
      install: jest.fn(async () => {
        throw Object.assign(new Error("bad"), { code: "REMOTE_ASSIST_SHA256_MISMATCH" });
      }) as unknown as RemoteAssistService["install"],
    },
  );
  const screen = await render(<RemoteAssistCard locale="zh" service={service} />);
  await screen.findByText("未安装");
  await act(async () => {
    fireEvent.press(screen.getByTestId("settings-remote-assist-install"));
  });
  expect(screen.getByText("安装包校验没通过，请再点一次重新下载。")).toBeTruthy();
});

// ---- 一键设置 ----

const CLIENT_BASE = {
  protocol: 2,
  configReady: true,
  id: "1242514838",
  versionCode: 6707,
  screenCaptureReady: false,
  inputEnabled: false,
  startOnBoot: true,
  canStartOnBoot: false,
  permanentPasswordSet: true,
  verificationMethod: "use-permanent-password",
  approveMode: "password",
};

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

function readyState(overrides: Record<string, unknown> = {}) {
  return {
    registration: "registered" as const,
    client: normalizeRemoteAssistClientState({ ...CLIENT_BASE, ...overrides }),
    deviceSecure: false,
  };
}

test("wizard: names the next missing step and runs it on tap", async () => {
  const runSetupStep = jest.fn(async (_step: string) => undefined);
  const service = fakeService(INSTALLED_VIEW, {
    sync: jest.fn(async () => readyState()),
    runSetupStep,
  } as unknown as Partial<RemoteAssistService>);
  const screen = await render(<RemoteAssistCard locale="zh" service={service} />);
  expect(await screen.findByText("下一步：允许后台运行与悬浮窗")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByTestId("settings-remote-assist-wizard-start"));
  });
  expect(runSetupStep).toHaveBeenCalledTimes(1);
  expect(runSetupStep).toHaveBeenCalledWith("permissions");
  expect(screen.getByText(/在弹出的对话框点「允许」/u)).toBeTruthy();
});

test("wizard: carries on by itself when the cashier comes back from the system page", async () => {
  const listeners: ((state: string) => void)[] = [];
  // 只替换这一次调用：RN 的 jest 环境里 addEventListener 本来就是 mock，用 spyOn + mockRestore 会把它的默认实现一起抹掉。
  jest.mocked(AppState.addEventListener).mockImplementationOnce(((_type: string, listener: (state: string) => void) => {
    listeners.push(listener);
    return { remove: jest.fn() };
  }) as never);
  const runSetupStep = jest.fn(async (_step: string) => undefined);
  // 第一次读到缺权限；店员办完回来后第二次读到权限已齐、只差无障碍。
  const sync = jest
    .fn<() => Promise<ReturnType<typeof readyState>>>()
    .mockResolvedValueOnce(readyState())
    .mockResolvedValue(readyState({ canStartOnBoot: true }));
  const service = fakeService(INSTALLED_VIEW, { sync, runSetupStep } as unknown as Partial<RemoteAssistService>);
  const screen = await render(<RemoteAssistCard locale="zh" service={service} />);
  await screen.findByText("下一步：允许后台运行与悬浮窗");
  await act(async () => {
    fireEvent.press(screen.getByTestId("settings-remote-assist-wizard-start"));
  });
  expect(runSetupStep).toHaveBeenLastCalledWith("permissions");
  await act(async () => {
    for (const listener of listeners) listener("active");
  });
  expect(runSetupStep).toHaveBeenCalledTimes(2);
  expect(runSetupStep).toHaveBeenLastCalledWith("accessibility");
  expect(screen.getByText(/找到「RustDesk Input」/u)).toBeTruthy();
});

test("wizard: hidden when everything is ready, and when the installer or RustDesk cannot do it", async () => {
  const allReady = fakeService(INSTALLED_VIEW, {
    sync: jest.fn(async () => readyState({ canStartOnBoot: true, inputEnabled: true, screenCaptureReady: true })),
  } as unknown as Partial<RemoteAssistService>);
  const ready = await render(<RemoteAssistCard locale="zh" service={allReady} />);
  await ready.findByTestId("settings-remote-assist-checklist");
  expect(ready.queryByTestId("settings-remote-assist-wizard")).toBeNull();

  // 默认的假服务回 unsupported（原生包太旧）：不显示向导，只提示更新安装包。
  const outdated = fakeService(INSTALLED_VIEW);
  const old = await render(<RemoteAssistCard locale="zh" service={outdated} />);
  await old.findByText("已安装 1.4.9");
  expect(old.queryByTestId("settings-remote-assist-wizard")).toBeNull();
});

test("wizard: an outdated installer or RustDesk is explained instead of failing silently", async () => {
  const runSetupStep = jest.fn(async (_step: string) => {
    throw Object.assign(new Error("old"), { code: "REMOTE_ASSIST_NATIVE_OUTDATED" });
  });
  const service = fakeService(INSTALLED_VIEW, {
    sync: jest.fn(async () => readyState()),
    runSetupStep,
  } as unknown as Partial<RemoteAssistService>);
  const screen = await render(<RemoteAssistCard locale="zh" service={service} />);
  await screen.findByText("下一步：允许后台运行与悬浮窗");
  await act(async () => {
    fireEvent.press(screen.getByTestId("settings-remote-assist-wizard-start"));
  });
  expect(screen.getByText(/不支持远程协助，请联系总部获取最新安装包/u)).toBeTruthy();
});

const INSTALL_VIEW: RemoteAssistView = {
  kind: "loaded",
  installed: NOT_INSTALLED,
  server: { status: "ready", config: CONFIG },
  action: "install",
};

async function pressInstall(service: RemoteAssistService, onInstallAudit: jest.Mock) {
  const screen = await render(
    <RemoteAssistCard
      locale="zh"
      onInstallAudit={onInstallAudit as never}
      service={service}
    />,
  );
  await screen.findByText("服务器：rd.hotbargain.vip");
  await act(async () => {
    fireEvent.press(screen.getByTestId("settings-remote-assist-install"));
  });
  return screen;
}

test("install audit: opening the system installer records Succeeded", async () => {
  const onInstallAudit = jest.fn(async (_audit: unknown) => undefined);
  await pressInstall(fakeService(INSTALL_VIEW), onInstallAudit);
  expect(onInstallAudit).toHaveBeenCalledTimes(1);
  expect(onInstallAudit).toHaveBeenCalledWith({
    outcome: "Succeeded",
    result: "installer-opened",
  });
});

test("install audit: only opening the install-permission page records nothing", async () => {
  const onInstallAudit = jest.fn(async (_audit: unknown) => undefined);
  await pressInstall(
    fakeService(INSTALL_VIEW, {
      install: jest.fn(async () => "permission-settings-opened" as const),
    } as Partial<RemoteAssistService>),
    onInstallAudit,
  );
  expect(onInstallAudit).not.toHaveBeenCalled();
});

test("install audit: a failed install records Failed and a throwing audit does not hide the error", async () => {
  const failure = new Error("REMOTE_ASSIST_DOWNLOAD_FAILED");
  const onInstallAudit = jest.fn(async (_audit: unknown): Promise<void> => {
    throw new Error("audit store unavailable");
  });
  const screen = await pressInstall(
    fakeService(INSTALL_VIEW, {
      install: jest.fn(async () => {
        throw failure;
      }),
    } as Partial<RemoteAssistService>),
    onInstallAudit,
  );
  expect(onInstallAudit).toHaveBeenCalledWith({
    outcome: "Failed",
    result: "failed",
    error: failure,
  });
  // 卡片仍可再点安装（busy 已复位）。
  expect(screen.getByTestId("settings-remote-assist-install")).toBeTruthy();
});

test("install audit: installing through the one-tap wizard is recorded exactly like the manual button", async () => {
  // 安装会在本机开放远程控制：向导里的安装步和手动「下载并安装」共用同一条安装路径，都必须留痕。
  const onInstallAudit = jest.fn(async (_audit: unknown) => undefined);
  const service = fakeService(INSTALL_VIEW);
  const screen = await render(
    <RemoteAssistCard locale="zh" onInstallAudit={onInstallAudit as never} service={service} />,
  );
  await screen.findByText("下一步：下载并安装 RustDesk");
  await act(async () => {
    fireEvent.press(screen.getByTestId("settings-remote-assist-wizard-start"));
  });
  expect(service.install).toHaveBeenCalledTimes(1);
  expect(onInstallAudit).toHaveBeenCalledTimes(1);
  expect(onInstallAudit).toHaveBeenCalledWith({ outcome: "Succeeded", result: "installer-opened" });
});

const UNTRUSTED_VIEW: RemoteAssistView = {
  ...INSTALLED_VIEW,
  installed: { ...(INSTALLED_VIEW as Extract<RemoteAssistView, { kind: "loaded" }>).installed, installedFromUntrustedSource: true },
} as RemoteAssistView;

test("restricted settings: at the accessibility step a RustDesk installed from a local file gets the allow-restricted-settings guide", async () => {
  const openClientAppDetails = jest.fn(async () => undefined);
  const service = fakeService(UNTRUSTED_VIEW, {
    sync: jest.fn(async () => readyState({ canStartOnBoot: true })),
    canOpenClientAppDetails: true,
    openClientAppDetails,
  } as unknown as Partial<RemoteAssistService>);
  const screen = await render(<RemoteAssistCard locale="zh" service={service} />);
  expect(await screen.findByText("下一步：开启远程控制（无障碍）")).toBeTruthy();
  // 清单直接写明是被系统限制，而不是笼统的「需处理」。
  expect(within(screen.getByTestId("settings-remote-assist-check-input")).getByText("被系统限制，需先放行")).toBeTruthy();
  expect(screen.getByTestId("settings-remote-assist-restricted-hint").props.children).toMatch(/这台平板的系统会拦住 RustDesk Input/u);
  await act(async () => {
    fireEvent.press(screen.getByTestId("settings-remote-assist-app-details"));
  });
  expect(openClientAppDetails).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId("settings-remote-assist-feedback").props.children).toMatch(/允许受限制的设置/u);
});

test("restricted settings: other installs still get a fallback hint; other steps and a ready tablet show none", async () => {
  const accessibility = fakeService(INSTALLED_VIEW, {
    sync: jest.fn(async () => readyState({ canStartOnBoot: true })),
  } as unknown as Partial<RemoteAssistService>);
  const atStep = await render(<RemoteAssistCard locale="en" service={accessibility} />);
  await atStep.findByTestId("settings-remote-assist-restricted");
  expect(atStep.getByTestId("settings-remote-assist-restricted-hint").props.children).toMatch(/^If RustDesk Input is greyed out/u);
  // 旧安卓原生包打不开应用信息页：不显示按钮，只靠文字里的「Settings › Apps › RustDesk」路径。
  expect(atStep.queryByTestId("settings-remote-assist-app-details")).toBeNull();
  expect(atStep.getByTestId("settings-remote-assist-restricted-hint").props.children).toMatch(/Settings › Apps › RustDesk/u);
  expect(within(atStep.getByTestId("settings-remote-assist-check-input")).getByText("Needs action")).toBeTruthy();

  // 还在权限那一步：先不出放行引导（要先被系统拦过一次，应用信息里才有那个菜单）。
  const permissions = fakeService(UNTRUSTED_VIEW, {
    sync: jest.fn(async () => readyState()),
  } as unknown as Partial<RemoteAssistService>);
  const earlier = await render(<RemoteAssistCard locale="zh" service={permissions} />);
  await earlier.findByText("下一步：允许后台运行与悬浮窗");
  expect(earlier.queryByTestId("settings-remote-assist-restricted")).toBeNull();

  // 已放行并开了无障碍：来源仍是本地文件，但清单照实显示已就绪。
  const done = fakeService(UNTRUSTED_VIEW, {
    sync: jest.fn(async () => readyState({ canStartOnBoot: true, inputEnabled: true, screenCaptureReady: true })),
  } as unknown as Partial<RemoteAssistService>);
  const ready = await render(<RemoteAssistCard locale="zh" service={done} />);
  await ready.findByTestId("settings-remote-assist-checklist");
  expect(within(ready.getByTestId("settings-remote-assist-check-input")).getByText("已就绪")).toBeTruthy();
  expect(ready.queryByTestId("settings-remote-assist-restricted")).toBeNull();
});

const SESSION_INSTALLED_VIEW: RemoteAssistView = {
  ...INSTALLED_VIEW,
  installed: { ...(INSTALLED_VIEW as Extract<RemoteAssistView, { kind: "loaded" }>).installed, installedFromUntrustedSource: false },
} as RemoteAssistView;

test("restricted settings: on Android 16 even a session-installed RustDesk gets the strong guide", async () => {
  // 12-04 实测（Tab S10+，SDK 36）：会话安装 packageSource=0，无障碍照样「由受限设置控制」。
  const service = fakeService(SESSION_INSTALLED_VIEW, {
    sync: jest.fn(async () => readyState({ canStartOnBoot: true })),
    canOpenClientAppDetails: true,
  } as unknown as Partial<RemoteAssistService>);
  const screen = await render(<RemoteAssistCard androidApiLevel={36} locale="zh" service={service} />);
  expect(await screen.findByText("下一步：开启远程控制（无障碍）")).toBeTruthy();
  expect(within(screen.getByTestId("settings-remote-assist-check-input")).getByText("被系统限制，需先放行")).toBeTruthy();
  expect(screen.getByTestId("settings-remote-assist-restricted-hint").props.children).toMatch(/这台平板的系统会拦住 RustDesk Input/u);
  expect(screen.getByTestId("settings-remote-assist-app-details")).toBeTruthy();
});

test("restricted settings: on Android 13-15 an old native build is assumed restricted, a session install only gets the fallback", async () => {
  const sync = () => jest.fn(async () => readyState({ canStartOnBoot: true }));
  // 旧原生包不回安装来源（门店现役包都经系统安装器装）：按受限提示。
  const old = await render(
    <RemoteAssistCard androidApiLevel={34} locale="en" service={fakeService(INSTALLED_VIEW, { sync: sync() } as unknown as Partial<RemoteAssistService>)} />,
  );
  await old.findByTestId("settings-remote-assist-restricted");
  expect(old.getByTestId("settings-remote-assist-restricted-hint").props.children).toMatch(/^Android blocks RustDesk Input/u);
  expect(within(old.getByTestId("settings-remote-assist-check-input")).getByText("Blocked by Android, allow it first")).toBeTruthy();

  // 新原生包明确回「不是本地文件」：13～15 按 AOSP 不受限，只给兜底说明。
  const fresh = await render(
    <RemoteAssistCard
      androidApiLevel={34}
      locale="en"
      service={fakeService(SESSION_INSTALLED_VIEW, { sync: sync() } as unknown as Partial<RemoteAssistService>)}
    />,
  );
  await fresh.findByTestId("settings-remote-assist-restricted");
  expect(fresh.getByTestId("settings-remote-assist-restricted-hint").props.children).toMatch(/^If RustDesk Input is greyed out/u);
  expect(within(fresh.getByTestId("settings-remote-assist-check-input")).getByText("Needs action")).toBeTruthy();
});

test("managed tablet: no install or update here; the card says the device agent handles it", async () => {
  // 没装：没有「下载并安装」，也没有一键设置，只说明在等设备管家。
  const missing = await render(
    <RemoteAssistCard
      locale="zh"
      service={fakeService({
        kind: "loaded",
        installed: { ...NOT_INSTALLED, managedByDeviceAgent: true },
        server: { status: "not-ready" },
        action: "none",
      })}
    />,
  );
  expect(await missing.findByText("这台平板由设备管家管理，远程协助由它自动安装和更新。")).toBeTruthy();
  expect(missing.getByText(/设备管家还没装好远程协助/u)).toBeTruthy();
  // 「总部尚未发布安装包」说的是收银 App 自己下载那条路，受管平板上不该出现。
  expect(missing.queryByText("总部尚未发布平板远程协助安装包。")).toBeNull();
  expect(missing.queryByTestId("settings-remote-assist-install")).toBeNull();
  expect(missing.queryByTestId("settings-remote-assist-wizard")).toBeNull();
  await missing.unmount();

  // 设备管家装好的：向导照常走要人点的步骤，但不再显示「受限制的设置」放行引导（安卓 16 也不显示）。
  const installedView = INSTALLED_VIEW as Extract<RemoteAssistView, { kind: "loaded" }>;
  const ready = await render(
    <RemoteAssistCard
      androidApiLevel={36}
      locale="zh"
      service={fakeService(
        {
          ...installedView,
          installed: { ...installedView.installed, managedByDeviceAgent: true, installedByDeviceAgent: true },
        },
        {
          sync: jest.fn(async () => readyState({ canStartOnBoot: true })),
          canOpenClientAppDetails: true,
        } as unknown as Partial<RemoteAssistService>,
      )}
    />,
  );
  expect(await ready.findByText("下一步：开启远程控制（无障碍）")).toBeTruthy();
  expect(ready.getByText("这台平板由设备管家管理，远程协助由它自动安装和更新。")).toBeTruthy();
  expect(ready.queryByTestId("settings-remote-assist-restricted")).toBeNull();
  expect(within(ready.getByTestId("settings-remote-assist-check-input")).queryByText("被系统限制，需先放行")).toBeNull();
  expect(ready.queryByTestId("settings-remote-assist-install")).toBeNull();
});
