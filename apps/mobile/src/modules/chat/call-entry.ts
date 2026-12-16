// 由 index.js 在最外面加载：没有界面时（苹果锁屏接听）也要能接上电话，不能等组件挂载。
import { attachCallNative } from "./call-runtime";

attachCallNative();
