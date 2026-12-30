/**
 * 按需加载 Zeller SDK 包。单独放一个文件，是因为 Jest 跑不了动态 import，测试要在这里换成 require。
 */
export function loadZellerSdk(): Promise<unknown> {
  return import("@zeller-public/payments-sdk-react-native");
}
