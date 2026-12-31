// 对讲在本机记的两样东西：这台手机的固定编号、聊天页底部上次停在打字还是按住说话。
// 群聊模块里只有这里和 heard-voices.ts 可以落盘；对讲令牌不经过这里，只交给原生层。
import { randomUUID } from "expo-crypto";
import { AppAsyncStorage } from "@/shared/storage/async-storage";

const DEVICE_KEY = "chat.intercom.deviceId";
const PANEL_KEY = "chat.intercom.panel";

/** 服务端用它认出「在另一台手机上开着」。重装 App 会换一个，等于换了一台手机。 */
export async function loadIntercomDeviceId(): Promise<string> {
  const stored = await AppAsyncStorage.getString(DEVICE_KEY).catch(() => null);
  if (stored) return stored;
  const created = randomUUID();
  void AppAsyncStorage.setString(DEVICE_KEY, created).catch(() => undefined);
  return created;
}

/** 没选过的时候停在按住说话。 */
export const loadIntercomPanel = async (): Promise<boolean> =>
  (await AppAsyncStorage.getString(PANEL_KEY).catch(() => null)) !== "0";

export const saveIntercomPanel = (panel: boolean) =>
  void AppAsyncStorage.setString(PANEL_KEY, panel ? "1" : "0").catch(() => undefined);
