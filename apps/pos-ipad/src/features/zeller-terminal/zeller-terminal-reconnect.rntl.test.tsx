import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render } from "@testing-library/react-native";
import { useEffect } from "react";
import { Text } from "react-native";

import { ZellerTerminalBoundary, useZellerTerminalBoundary } from "./zeller-terminal-boundary";

import type { ZellerProbeTerminal } from "@/features/zeller-probe/zeller-probe-runner";

/**
 * 用真实的 Zeller SDK（Provider + 核心包）复现「断网时启动，网络恢复后仍一直连不上」，只把网页换成假的：
 * 每次挂载算一次「加载网页」，联网时网页会回 __OK__，断网时只触发加载结束。
 */
type MockWebViewProps = {
  onLoadEnd: () => void;
  onMessage: (event: { nativeEvent: { data: string } }) => void;
};
type MockWeb = {
  online: boolean;
  loads: number;
  requests: string[];
  /** 不自动答复的请求类型，用来模拟顾客还在刷卡。 */
  silent: string[];
  reply: ((response: unknown) => void) | null;
};
const mockWeb: MockWeb = { online: true, loads: 0, requests: [], silent: [], reply: null };

// Jest 跑不了动态 import；这里 require 的仍是真实的 SDK 包。
jest.mock("@/features/zeller-probe/load-zeller-sdk", () => ({
  loadZellerSdk: async () => jest.requireActual("@zeller-public/payments-sdk-react-native"),
}));
jest.mock("react-native-webview", () => {
  const react = jest.requireActual<typeof import("react")>("react");
  const answers: Record<string, unknown> = { Terminal_initialise: true, Terminal_getTransactions: [] };
  return {
    WebView: react.forwardRef<unknown, MockWebViewProps>(function MockWebView(props, ref) {
      const latest = react.useRef(props);
      latest.current = props;
      const reply = (response: unknown) =>
        latest.current.onMessage({
          nativeEvent: { data: typeof response === "string" ? response : JSON.stringify(response) },
        });
      react.useImperativeHandle(ref, () => ({
        injectJavaScript(script: string) {
          const text = JSON.parse(script.slice("window.onMessage(".length, -2)) as string;
          const type = (JSON.parse(text) as { query?: { $type: string } }).query?.$type ?? "Cancel";
          mockWeb.requests.push(type);
          mockWeb.reply = reply;
          if (mockWeb.silent.includes(type)) return;
          setTimeout(() => reply({ $type: "Result", value: answers[type] }), 1);
        },
      }));
      react.useEffect(() => {
        mockWeb.loads += 1;
        const { online } = mockWeb;
        const timer = setTimeout(() => {
          latest.current.onLoadEnd();
          if (online) reply("__OK__");
        }, 100);
        return () => clearTimeout(timer);
      }, []);
      return null;
    }),
  };
});
jest.mock("react-native-encrypted-storage", () => ({
  __esModule: true,
  default: { getItem: async () => null, setItem: async () => undefined },
}));
jest.mock("react-native-device-info", () => ({ getUniqueId: async () => "device-1" }));
jest.mock("react-native-url-polyfill/auto", () => ({}));
jest.mock("@react-native-community/blur", () => ({ BlurView: () => null }));

const VENDOR = {
  vendorName: "Hot Bargain",
  vendorApplicationName: "HB POS iPad",
  vendorApplicationVersion: "0.0.0",
  vendorDeviceType: "tablet",
};
/** SDK 等网页就绪的上限是 10 秒，多留一点余量。 */
const FAILED_AFTER_MS = 11_000;

let terminal: ZellerProbeTerminal | null = null;
let seen = new Set<ZellerProbeTerminal>();
let pageMounts = 0;
let boundaryState: unknown = null;

function Page() {
  const boundary = useZellerTerminalBoundary();
  const activate = boundary?.activate;
  useEffect(() => {
    pageMounts += 1;
    activate?.();
  }, [activate]);
  boundaryState = boundary?.state;
  terminal = boundary?.state.status === "ready" ? boundary.state.terminal : null;
  if (terminal) seen.add(terminal);
  return <Text>page</Text>;
}

/** 分小步走时间：React 的重新渲染在每次 act 结束时才提交，一步走完会让它晚于所有计时器。 */
async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 500) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(Math.min(left, 500));
    });
  }
}

type Tracked = { result: unknown };

/** 发起一次调用并记下结果；还没有结果时是 "pending"。 */
async function begin(call: () => PromiseLike<unknown>): Promise<Tracked> {
  const tracked: Tracked = { result: "pending" };
  await act(async () => {
    void call().then((value) => {
      tracked.result = value;
    });
  });
  await pass(10);
  return tracked;
}

async function settle(call: () => PromiseLike<unknown>): Promise<unknown> {
  const tracked = await begin(call);
  await pass(FAILED_AFTER_MS);
  return tracked.result;
}

/** 假网页对最近一次请求给出答复。 */
async function reply(response: unknown): Promise<void> {
  await act(async () => mockWeb.reply?.(response));
  await pass(10);
}

const networkFailure = expect.objectContaining({ type: "Network Failure" });

beforeEach(async () => {
  jest.useFakeTimers();
  // SDK 自己的调试日志，每一步都打。
  jest.spyOn(console, "debug").mockImplementation(() => undefined);
  Object.assign(mockWeb, { online: true, loads: 0, requests: [], silent: [], reply: null });
  terminal = null;
  seen = new Set();
  pageMounts = 0;
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

async function start(online: boolean): Promise<ZellerProbeTerminal> {
  mockWeb.online = online;
  await render(
    <ZellerTerminalBoundary settingsTabAvailable vendor={VENDOR}>
      <Page />
    </ZellerTerminalBoundary>,
  );
  await pass(1_000);
  if (terminal === null) throw new Error(`SDK did not become ready: ${JSON.stringify(boundaryState)}`);
  return terminal;
}

describe("Zeller 断网后重连", () => {
  it("断网时启动：网络恢复后，下一次配对检查会重新加载网页并成功，不用重启 App", async () => {
    const client = await start(false);
    expect(await settle(() => client.initialise())).toEqual(networkFailure);

    mockWeb.online = true;
    expect(await settle(() => client.initialise())).toBe(true);
    // 页面不能跟着重新挂载，拿在手里的终端也要一直有效。
    expect(pageMounts).toBe(1);
    expect(seen.size).toBe(1);
  });

  it("断网时启动：按 reference 的核实查询也能重连", async () => {
    const client = await start(false);
    expect(await settle(() => client.getTransactions({ reference: "HBZ-1" }))).toEqual(networkFailure);

    mockWeb.online = true;
    expect(await settle(() => client.getTransactions({ reference: "HBZ-1" }))).toEqual([]);
  });

  it("网络一直没恢复：每次都如实返回网络失败，恢复后仍能连上", async () => {
    const client = await start(false);
    expect(await settle(() => client.initialise())).toEqual(networkFailure);
    expect(await settle(() => client.initialise())).toEqual(networkFailure);

    mockWeb.online = true;
    expect(await settle(() => client.initialise())).toBe(true);
  });

  it("没有失败过就不重新加载网页", async () => {
    const client = await start(true);
    expect(await settle(() => client.initialise())).toBe(true);
    expect(await settle(() => client.getTransactions({ reference: "HBZ-1" }))).toEqual([]);
    expect(mockWeb.loads).toBe(1);
  });

  it("扣款遇到网络失败：绝不重发扣款，随后的核实查询用重新加载的网页", async () => {
    const client = await start(true);
    mockWeb.silent = ["Terminal_purchase"];
    const purchase = await begin(() =>
      client.purchase({ amount: 100, reference: "HBZ-1", unattended: true }),
    );
    expect(purchase.result).toBe("pending");
    await reply({ $type: "ResultError", value: { type: "Network Failure" } });
    expect(purchase.result).toEqual(networkFailure);

    expect(await settle(() => client.getTransactions({ reference: "HBZ-1" }))).toEqual([]);
    expect(mockWeb.loads).toBe(2);
    expect(mockWeb.requests).toEqual(["Terminal_purchase", "Terminal_getTransactions"]);
  });

  it("失败之后有扣款正在进行：别的检查不会重新加载网页，扣款照常拿到结果", async () => {
    const client = await start(true);
    mockWeb.silent = ["Terminal_initialise", "Terminal_purchase"];
    const check = await begin(() => client.initialise());
    await reply({ $type: "ResultError", value: { type: "Network Failure" } });
    expect(check.result).toEqual(networkFailure);

    const purchase = await begin(() =>
      client.purchase({ amount: 100, reference: "HBZ-1", unattended: true }),
    );
    expect(await settle(() => client.initialise())).toEqual(
      expect.objectContaining({ type: "Operation Busy" }),
    );
    expect(mockWeb.loads).toBe(1);

    await reply({ $type: "ResultError", value: { type: "Cancelled" } });
    expect(purchase.result).toEqual(expect.objectContaining({ type: "Cancelled" }));
  });
});
