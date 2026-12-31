import { ScreenMessageHost } from "./screen-message-host";
import { useFloatingBoardContext } from "./use-floating-board-context";

import { usePosShellStore } from "@/ui/shell/pos-shell-store";

/**
 * 收银屏消息：总部 / 店长在员工 App 发给本店收银设备的文字和图片，常驻在收银屏上，
 * 店员按住 2 秒确认、发送人撤回或到期才消失。
 *
 * 挂在根路由栈之外（app-providers）：登录页、首页入口、订货页、付款页、(pos) 各页都盖得到，切页不卸载。
 * 这里只做接线，把运行时里的东西交给 ScreenMessageHost（和充气预定提醒共用的几项在 useFloatingBoardContext）：
 * - 接口：runtime.services.screenMessages（只认设备凭据，没人登录也能拉）；
 * - 空闲判定：沿用「可以安全装更新」的只读判定 appUpdates.readApplySafety()，再加上「不在付款页」；
 * - 刚收完的那一单：和收银页「支付完成」卡片同一个来源（usePaymentComplete）；付款一完成就弹消息，
 *   消息卡片会盖住找零，所以把金额、找零和打印小票一起带过去；
 * - 收银员 / 设备编号：和顶栏同一个来源；
 * - 提示音：现成的「需要处理」提示音（choice-needed），不加新音频。
 *
 * 不写客显快照、不开原生 Modal、不放输入框、不申请扫码租约，所以不会上客显，也不影响扫码。
 */
export function ScreenMessageBridge() {
  const board = useFloatingBoardContext();
  const port = board.services?.screenMessages ?? null;
  const connectivity = usePosShellStore((state) => state.connectivity);

  return (
    <ScreenMessageHost
      appVersion={port?.appVersion ?? null}
      authorized={board.authorized}
      cashier={board.cashier}
      completedSale={board.completedSale}
      deviceCode={board.deviceCode}
      identityKey={board.deviceCode}
      online={connectivity === "online"}
      playChime={board.playChime}
      port={port}
      readEnvironment={board.readEnvironment}
    />
  );
}
