import assert from "node:assert/strict";
import test from "node:test";

import {
  deviceHasNetwork,
  isPosServerReachable,
  posLinkStateStore,
  resolvePosLinkState,
} from "./pos-link-state";

test("服务器实测可达就是在线，即使系统网络状态误报断网", () => {
  assert.equal(
    resolvePosLinkState({ isConnected: false, isInternetReachable: false }, true),
    "online",
  );
  assert.equal(resolvePosLinkState(null, true), "online");
});

test("服务器连不上时：设备有网络算「服务器断开」，没有网络算「没有网络」", () => {
  assert.equal(
    resolvePosLinkState({ isConnected: true, isInternetReachable: true }, false),
    "server-unreachable",
  );
  // 系统没报外网可达性（null）时按有网络算，与发起刷卡前的检查一致。
  assert.equal(
    resolvePosLinkState({ isConnected: true, isInternetReachable: null }, false),
    "server-unreachable",
  );
  assert.equal(
    resolvePosLinkState({ isConnected: false, isInternetReachable: false }, false),
    "no-network",
  );
  // 连着路由器但没有外网：刷卡机的云也连不上，按没有网络处理。
  assert.equal(
    resolvePosLinkState({ isConnected: true, isInternetReachable: false }, false),
    "no-network",
  );
  // 读不到系统网络状态：不能证明有网络，按没有网络处理。
  assert.equal(resolvePosLinkState(null, false), "no-network");
});

test("服务器还没探测完：系统明确断网才算「没有网络」，其余显示检查中", () => {
  assert.equal(
    resolvePosLinkState({ isConnected: true, isInternetReachable: true }, null),
    "checking",
  );
  assert.equal(
    resolvePosLinkState({ isConnected: true, isInternetReachable: false }, null),
    "checking",
  );
  assert.equal(resolvePosLinkState(null, null), "checking");
  assert.equal(
    resolvePosLinkState({ isConnected: false }, null),
    "no-network",
  );
  assert.equal(
    resolvePosLinkState({ isInternetReachable: false }, null),
    "no-network",
  );
});

test("设备有没有网络：与发起刷卡前的检查同一条规则", () => {
  assert.equal(deviceHasNetwork({ isConnected: true }), true);
  assert.equal(deviceHasNetwork({ isConnected: true, isInternetReachable: false }), false);
  assert.equal(deviceHasNetwork({ isConnected: null, isInternetReachable: true }), false);
  assert.equal(deviceHasNetwork(null), false);
});

test("经服务器的功能：在线和检查中放行，两种离线都拦", () => {
  assert.equal(isPosServerReachable("online"), true);
  assert.equal(isPosServerReachable("checking"), true);
  assert.equal(isPosServerReachable("server-unreachable"), false);
  assert.equal(isPosServerReachable("no-network"), false);
});

test("联网状态容器：状态变了才通知订阅者，取消订阅后不再通知", () => {
  posLinkStateStore.set("checking");
  let notified = 0;
  const unsubscribe = posLinkStateStore.subscribe(() => {
    notified += 1;
  });
  posLinkStateStore.set("checking");
  assert.equal(notified, 0);
  posLinkStateStore.set("server-unreachable");
  assert.equal(notified, 1);
  assert.equal(posLinkStateStore.get(), "server-unreachable");
  unsubscribe();
  posLinkStateStore.set("no-network");
  assert.equal(notified, 1);
  posLinkStateStore.set("checking");
});
