import { RemoteAssistKeeper } from "./remote-assist-keeper";
import { resolveRemoteAssistService } from "./remote-assist-runtime";

import { usePosRuntime } from "@/core/runtime/pos-runtime-context";
import { useCashierLoginStore } from "@/features/cashier-login";

/**
 * 组装：只有安卓平板组合根挂了 remoteAssist；离线缓存 / 应急登录没有在线收银员票据，
 * POS API 一律 403，直接不跑。
 */
export function RemoteAssistShellKeeper() {
  const runtime = usePosRuntime();
  const online = useCashierLoginStore((state) => state.activeCashier?.source === "online");
  const service = runtime.services ? resolveRemoteAssistService(runtime.services) : null;
  return <RemoteAssistKeeper service={online ? service : null} />;
}
