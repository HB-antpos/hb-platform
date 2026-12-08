import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import {
  registerReloadSoundHolder,
  reloadWithSoundsReleased,
} from "./sound-reload";

function holder(
  calls: string[],
  release: () => Promise<void> = async () => undefined,
) {
  return {
    release: () => {
      calls.push("release");
      return release();
    },
    restore: () => {
      calls.push("restore");
    },
  };
}

test("等播放器释放完才重载，成功后不重建", async () => {
  const calls: string[] = [];
  let finishRelease = () => undefined as void;
  const unregister = registerReloadSoundHolder(
    holder(
      calls,
      () =>
        new Promise<void>((resolve) => {
          finishRelease = resolve;
        }),
    ),
  );
  try {
    const reloading = reloadWithSoundsReleased(async () => {
      calls.push("reload");
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, ["release"]);

    finishRelease();
    await reloading;
    assert.deepEqual(calls, ["release", "reload"]);
  } finally {
    unregister();
  }
});

test("重载失败时重建播放器，并原样抛出重载错误", async () => {
  const calls: string[] = [];
  const unregister = registerReloadSoundHolder(holder(calls));
  try {
    await assert.rejects(
      reloadWithSoundsReleased(async () => {
        calls.push("reload");
        throw new Error("reload failed");
      }),
      /reload failed/u,
    );
    assert.deepEqual(calls, ["release", "reload", "restore"]);
  } finally {
    unregister();
  }
});

test("释放出错、同步抛错或一直不返回，都不挡住重载", async () => {
  const releases: (() => Promise<void>)[] = [
    async () => {
      throw new Error("release failed");
    },
    () => {
      throw new Error("release threw");
    },
    () => new Promise<void>(() => undefined),
  ];
  for (const release of releases) {
    const calls: string[] = [];
    const unregister = registerReloadSoundHolder(holder(calls, release));
    try {
      await reloadWithSoundsReleased(async () => {
        calls.push("reload");
      }, 20);
      assert.deepEqual(calls, ["release", "reload"]);
    } finally {
      unregister();
    }
  }
});

test("取消登记后重载不再碰它", async () => {
  const calls: string[] = [];
  registerReloadSoundHolder(holder(calls))();
  await reloadWithSoundsReleased(async () => {
    calls.push("reload");
  });
  assert.deepEqual(calls, ["reload"]);
});

test("生产代码每一处 Updates.reloadAsync() 都先释放提示音", () => {
  const sourceRoot = join(__dirname, "../..");
  let guarded = 0;
  for (const entry of readdirSync(sourceRoot, {
    recursive: true,
    encoding: "utf8",
  })) {
    if (!/\.tsx?$/u.test(entry) || /\.test\.tsx?$/u.test(entry)) continue;
    const source = readFileSync(join(sourceRoot, entry), "utf8")
      .replace(/\/\*[\s\S]*?\*\//gu, "")
      .replace(/^\s*\/\/.*$/gmu, "")
      .replace(/\s+/gu, "");
    const all = source.split("Updates.reloadAsync()").length - 1;
    const safe =
      source.split("reloadWithSoundsReleased(()=>Updates.reloadAsync()").length -
      1;
    assert.equal(safe, all, `${entry} 有重载没有先释放提示音`);
    guarded += safe;
  }
  assert.ok(guarded > 0, "没有找到重载入口，检查方式可能已失效");
});
