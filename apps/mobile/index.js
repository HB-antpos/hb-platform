// App 的入口。先加载路由（它注册界面），再接上通话的原生事件。
// 苹果手机锁屏接听时系统只在后台启动 App，不建界面，写在组件里的代码不会跑，所以通话这一句要放在这里。
import "expo-router/entry";
import "./src/modules/chat/call-entry";
