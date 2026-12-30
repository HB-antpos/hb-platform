// 策略编辑用到的两个查询。受管平板列表沿用 hooks.ts 的 useDeviceAgentDevices（与列表、详情共用一份缓存）。
import { useQuery } from "@tanstack/react-query";
import { getAllStores } from "@/modules/shop/api";
import { fetchDeviceAgentPolicy } from "./policy-api";
import { deviceAgentKeys } from "./routes";

/** 编辑时每分钟看一眼有没有新版：别人在网页端保存了，早点提醒比保存时才撞上好。 */
const POLICY_POLL_MS = 60_000;

/** 当前策略。列表页只读一次；编辑页传 poll 定时重读。 */
export function useDeviceAgentPolicy(enabled: boolean, poll = false) {
  return useQuery({
    queryKey: deviceAgentKeys.policy(),
    queryFn: fetchDeviceAgentPolicy,
    enabled,
    staleTime: 15_000,
    refetchInterval: poll ? POLICY_POLL_MS : false,
  });
}

/** 门店名称：只用来显示「1012 Glendale」和选门店。读不到就只显示门店号，不挡编辑。 */
export function useDeviceAgentStores(enabled: boolean) {
  return useQuery({
    queryKey: deviceAgentKeys.stores(),
    queryFn: getAllStores,
    enabled,
    staleTime: 10 * 60_000,
  });
}
