import { beforeEach, expect, jest, test } from "@jest/globals";
import { act, fireEvent, render, within } from "@testing-library/react-native";

import { RemoteAssistCard } from "./remote-assist-settings";

import { normalizeRemoteAssistClientConfig } from "@/features/remote-assist/remote-assist-contract";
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
