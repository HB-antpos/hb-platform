import type { RemoteAssistService } from "./remote-assist-service";

/** 组合根把 RemoteAssistService 挂在 services.remoteAssist；没有（iPad）时返回 null，设置页不显示入口。 */
export function resolveRemoteAssistService(services: object): RemoteAssistService | null {
  if (!("remoteAssist" in services)) return null;
  const candidate = services.remoteAssist;
  if (
    typeof candidate !== "object" ||
    candidate === null ||
    !("load" in candidate) ||
    typeof candidate.load !== "function"
  ) {
    return null;
  }
  return candidate as RemoteAssistService;
}
