// 打卡成功后重取对讲状态：上班卡要弹「开启对讲」，下班卡要把对讲关掉。
// 服务端也会发实时通知，但通知可能丢，也可能晚几秒；这里主动取一次，提示才能紧跟着打卡成功出来。
// 单独一个小文件：打卡页只依赖它和 routes.ts，不把整个群聊模块带进打卡页。
import type { QueryClient } from "@tanstack/react-query";
import { chatKeys } from "./routes";

const [ROOT, , LEAF] = chatKeys.intercom("");

/**
 * 按缓存键的形状找对讲状态，不用打卡页告诉它是哪个账号。
 * 旧包、没有群聊权限时这个查询没在用，调了也不会发请求。
 */
export function refreshIntercomAfterPunch(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    predicate: ({ queryKey }) => queryKey.length === 3 && queryKey[0] === ROOT && queryKey[2] === LEAF,
  });
}
