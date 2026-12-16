// LiveKit 的三个包都从这里取，而且只能用 import：livekit-client 给 require 和 import 各备了一份文件，
// 混着用 App 里会有两份，画面组件认不出对方的画面，就不会上报这一格多大，服务器一直只给最低的清晰度。
// 这个文件只能由 call-media.ts 在要打电话时才加载：旧安装包没有 LiveKit 的原生部分，一加载就报错。
export * as client from "livekit-client";
export * as reactNative from "@livekit/react-native";
export * as webrtc from "@livekit/react-native-webrtc";
