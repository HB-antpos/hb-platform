import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import type { AudioPlayer } from "expo-audio";
import { Platform } from "react-native";

import {
  AUDIO_OUTPUT_NATIVE_MODULE_NAME,
  keepPlayerOffHdmi,
} from "./native-audio-output";

const mockRequireOptionalNativeModule = jest.fn<(name: string) => unknown>();

jest.mock("expo", () => ({
  requireOptionalNativeModule: (name: string) =>
    mockRequireOptionalNativeModule(name),
}));

const player = { id: "cue" } as unknown as AudioPlayer;

beforeEach(() => {
  mockRequireOptionalNativeModule.mockReset();
});

afterEach(() => {
  jest.restoreAllMocks();
});

test("安卓上把播放器交给 HBAudioOutput", () => {
  jest.replaceProperty(Platform, "OS", "android");
  const keepOffHdmi = jest.fn<(target: AudioPlayer) => Promise<boolean>>(() =>
    Promise.resolve(true),
  );
  mockRequireOptionalNativeModule.mockReturnValue({ keepOffHdmi });

  keepPlayerOffHdmi(player);

  expect(mockRequireOptionalNativeModule).toHaveBeenCalledWith(
    AUDIO_OUTPUT_NATIVE_MODULE_NAME,
  );
  expect(keepOffHdmi).toHaveBeenCalledWith(player);
});

test("iPad 上不加载原生模块", () => {
  jest.replaceProperty(Platform, "OS", "ios");

  keepPlayerOffHdmi(player);

  expect(mockRequireOptionalNativeModule).not.toHaveBeenCalled();
});

test("旧安卓原生包没有模块时什么都不做", () => {
  jest.replaceProperty(Platform, "OS", "android");
  mockRequireOptionalNativeModule.mockReturnValue(null);

  expect(() => keepPlayerOffHdmi(player)).not.toThrow();
});

test("原生调用失败不影响调用方", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  const keepOffHdmi = jest.fn(() => Promise.reject(new Error("released")));
  mockRequireOptionalNativeModule.mockReturnValue({ keepOffHdmi });

  expect(() => keepPlayerOffHdmi(player)).not.toThrow();
  // 等拒绝被内部消化；未处理的拒绝会让 Jest 判失败。
  await Promise.resolve();

  mockRequireOptionalNativeModule.mockImplementation(() => {
    throw new Error("no native runtime");
  });
  expect(() => keepPlayerOffHdmi(player)).not.toThrow();
});
