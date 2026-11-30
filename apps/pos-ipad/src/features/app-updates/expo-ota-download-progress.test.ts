import assert from "node:assert/strict";
import test from "node:test";

import {
  createExpoOtaDownloadProgressSubscriber,
  type ExpoUpdatesStateContextView,
} from "./expo-ota-download-progress";

function fakeEmitter() {
  const listeners = new Set<
    (event: Readonly<{ context: ExpoUpdatesStateContextView }>) => void
  >();
  return {
    listeners,
    emit(context: ExpoUpdatesStateContextView) {
      for (const listener of listeners) listener({ context });
    },
    addUpdatesStateChangeListener(
      listener: (event: Readonly<{ context: ExpoUpdatesStateContextView }>) => void,
    ) {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  };
}

test("只在下载中转发 0–1 的进度，检查阶段与非法值一律忽略", () => {
  const emitter = fakeEmitter();
  const observed: number[] = [];
  const unsubscribe = createExpoOtaDownloadProgressSubscriber(emitter)((value) =>
    observed.push(value),
  );

  emitter.emit({ isDownloading: false, downloadProgress: 0 });
  emitter.emit({ isDownloading: true, downloadProgress: 0 });
  emitter.emit({ isDownloading: true, downloadProgress: 0.42 });
  emitter.emit({ isDownloading: true, downloadProgress: Number.NaN });
  emitter.emit({ isDownloading: true, downloadProgress: 1.5 });
  emitter.emit({ isDownloading: true, downloadProgress: "0.9" });
  emitter.emit({ isDownloading: true, downloadProgress: 1 });
  assert.deepEqual(observed, [0, 0.42, 1]);

  unsubscribe();
  assert.equal(emitter.listeners.size, 0);
  emitter.emit({ isDownloading: true, downloadProgress: 0.5 });
  assert.deepEqual(observed, [0, 0.42, 1]);
});

test("订阅失败或回调抛错都不外溢：下载本身不受进度展示影响", () => {
  const broken = {
    addUpdatesStateChangeListener(): never {
      throw new Error("native event missing");
    },
  };
  const unsubscribe = createExpoOtaDownloadProgressSubscriber(broken)(() => {
    throw new Error("must not be called");
  });
  assert.doesNotThrow(unsubscribe);

  const emitter = fakeEmitter();
  createExpoOtaDownloadProgressSubscriber(emitter)(() => {
    throw new Error("ui failed");
  });
  assert.doesNotThrow(() =>
    emitter.emit({ isDownloading: true, downloadProgress: 0.3 }),
  );
});
