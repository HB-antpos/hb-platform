import assert from "node:assert/strict";
import test from "node:test";

import type { BleScannerConnectionState } from "./ble-scanner-controller";
import { reloadWithBleScannerReleased } from "./ble-scanner-reload";

function fakeScanner(
  input: Readonly<{
    state?: BleScannerConnectionState;
    paired?: boolean;
    disconnect?: () => Promise<void>;
  }> = {},
) {
  const calls: string[] = [];
  return {
    calls,
    scanner: {
      getStatus: () => ({
        state: input.state ?? ("ready" as const),
        saved: input.paired === false ? null : ({ peripheralId: "scanner-1" } as never),
      }),
      disconnect: async () => {
        calls.push("disconnect");
        await input.disconnect?.();
      },
      reconnect: async () => {
        calls.push("reconnect");
      },
    },
  };
}

test("重载前先断开扫码枪，重载成功后不再重连（新运行时自己会连）", async () => {
  const { calls, scanner } = fakeScanner();
  await reloadWithBleScannerReleased(scanner, async () => {
    calls.push("reload");
  });
  assert.deepEqual(calls, ["disconnect", "reload"]);
});

test("休眠 / 重连中仍挂着系统连接请求，重载前同样要取消", async () => {
  for (const state of ["sleeping", "reconnecting", "connecting"] as const) {
    const { calls, scanner } = fakeScanner({ state });
    await reloadWithBleScannerReleased(scanner, async () => {
      calls.push("reload");
    });
    assert.deepEqual(calls, ["disconnect", "reload"], state);
  }
});

test("重载失败时把扫码枪接回来，并原样抛出错误", async () => {
  const { calls, scanner } = fakeScanner();
  const failure = new Error("reload failed");
  await assert.rejects(
    reloadWithBleScannerReleased(scanner, async () => {
      calls.push("reload");
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.deepEqual(calls, ["disconnect", "reload", "reconnect"]);
});

test("没有蓝牙模块、没配对、或用户手动断开时只重载，不动连接状态", async () => {
  let reloads = 0;
  const reload = async () => {
    reloads += 1;
  };
  await reloadWithBleScannerReleased(null, reload);
  for (const input of [{ paired: false }, { state: "disconnected" as const }]) {
    const { calls, scanner } = fakeScanner(input);
    await assert.rejects(
      reloadWithBleScannerReleased(scanner, async () => {
        throw new Error("reload failed");
      }),
    );
    await reloadWithBleScannerReleased(scanner, reload);
    assert.deepEqual(calls, [], JSON.stringify(input));
  }
  assert.equal(reloads, 3);
});

test("断开出错或一直不返回都不能挡住重载", async () => {
  for (const disconnect of [
    () => Promise.reject(new Error("native gone")),
    () => new Promise<void>(() => undefined),
  ]) {
    const { calls, scanner } = fakeScanner({ disconnect });
    await reloadWithBleScannerReleased(
      scanner,
      async () => {
        calls.push("reload");
      },
      10,
    );
    assert.deepEqual(calls, ["disconnect", "reload"]);
  }
});
