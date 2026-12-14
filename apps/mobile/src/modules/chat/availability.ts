import * as Application from "expo-application";
import { isChatPackageVersion } from "./access";

/**
 * 这份 JS 会随热更新发到旧安装包上，旧包没有麦克风用途说明，一申请麦克风 iOS 就会直接关掉 App。
 * 所以按安装包自己的版本号判断（不看热更新版本），旧包里把底部页签和页面都藏起来；开发包不受限制。
 */
export const isChatAvailable = __DEV__ || isChatPackageVersion(Application.nativeApplicationVersion);
