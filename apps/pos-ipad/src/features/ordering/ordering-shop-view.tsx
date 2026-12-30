import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from "react-native-webview";

import { ORDERING_SHOP_SCAN_SCRIPT } from "./generated/ordering-shop-scan.generated";
import { ORDERING_ACTIVITY_CHANNEL, ORDERING_ACTIVITY_SCRIPT } from "./ordering-activity";
import {
  isOrderingLoginUrl,
  isOrderingShopUrl,
  ORDERING_EMBED_MODE,
  ORDERING_HID_SCAN_FLAG,
  ORDERING_SCAN_CHANNEL,
  ORDERING_SCAN_EVENT,
  ORDERING_SHOP_PATH,
  ORDERING_WEB_ORIGIN,
} from "./ordering-config";
import type { OrderingWebBridge } from "./ordering-web-bridge";

export type OrderingShopViewHandle = Readonly<{
  /** 扫到的码交给网页：网页按货号 / 条码搜索。 */
  sendScan(barcode: string): void;
  reload(): void;
}>;

export type OrderingShopViewProps = Readonly<{
  bridge: OrderingWebBridge;
  onActivity(): void;
  /** 网页跳去了登录页：会话已失效。 */
  onSessionLost(): void;
  /** 网页想去 /shop 以外的页面，已拦回 /shop。 */
  onBlockedNavigation(): void;
  /** 网页里识别出一枪键盘模式（HID）扫码枪的完整条码。 */
  onScan(barcode: string): void;
}>;

/**
 * 页面脚本执行前注入：
 * 1. 告诉网页「嵌在订货模式里」（网页隐藏自己的退出、后台入口）；
 * 2. 告诉网页「键盘扫码由 App 识别」（网页扫码模式不再监听键盘，免得一枪处理两次）；
 * 3. 挂上 HID 扫码识别（比网页自己的键盘监听先挂，识别出条码后拦下的回车不会再触发网页的提交）。
 */
const BEFORE_CONTENT_SCRIPT = [
  `window.__HB_EMBED_MODE__=${JSON.stringify(ORDERING_EMBED_MODE)};`,
  `window[${JSON.stringify(ORDERING_HID_SCAN_FLAG)}]=true;`,
  `${ORDERING_SHOP_SCAN_SCRIPT};`,
  "true;",
].join("");

/** 网页发来的扫码码：只收插件识别器会放行的字符与长度（与 barcode-scan.js 一致），其余丢弃。 */
const SCANNED_CODE_PATTERN = /^[0-9A-Za-z._-]{1,50}$/;

function readScannedCode(envelope: Record<string, unknown>): string | null {
  if (envelope.channel !== ORDERING_SCAN_CHANNEL) return null;
  const barcode = envelope.barcode;
  return typeof barcode === "string" && SCANNED_CODE_PATTERN.test(barcode) ? barcode : null;
}

function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * 仓库订货页签：整页内嵌 hotbargain.vip/shop（订货前台）。
 *
 * 中文注释：
 * 1. 这个网页窗口同时是订货模式的「会话宿主」：登录后的 Cookie、续期都在这里；
 *    订货助手的授权码、退出也通过 OrderingWebBridge 在这里同源执行。
 * 2. 只允许停在 /shop 及其子页：网站内部跳到别的页面（后台等）立即拦回 /shop；
 *    跳到登录页说明会话没了，交给工作台退出；外站链接一律不打开。
 * 3. 网页拿着键盘焦点时，键盘模式扫码枪的按键进的是网页：由注入的识别脚本拼出完整条码，
 *    发回 App（onScan），工作台再按当前页签分发，与蓝牙扫码枪同一条路径。
 */
export const OrderingShopView = forwardRef<OrderingShopViewHandle, OrderingShopViewProps>(
  function OrderingShopView({ bridge, onActivity, onBlockedNavigation, onScan, onSessionLost }, ref) {
    const webViewRef = useRef<WebView>(null);
    const inject = useCallback((script: string) => {
      webViewRef.current?.injectJavaScript(script);
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        sendScan: (barcode: string) => {
          inject(
            `window.dispatchEvent(new CustomEvent(${JSON.stringify(ORDERING_SCAN_EVENT)},{detail:{barcode:${JSON.stringify(barcode)}}}));true;`,
          );
        },
        reload: () => webViewRef.current?.reload(),
      }),
      [inject],
    );

    // 卸载时撤掉注入函数，等待中的授权请求立即失败，不会挂着。
    useEffect(() => () => bridge.attach(null), [bridge]);

    const onLoadEnd = useCallback(
      (event: { nativeEvent: { url?: string } }) => {
        if (originOf(event.nativeEvent.url) === ORDERING_WEB_ORIGIN) bridge.attach(inject);
      },
      [bridge, inject],
    );

    const onNavigationStateChange = useCallback(
      (navigation: WebViewNavigation) => {
        if (isOrderingLoginUrl(navigation.url)) {
          onSessionLost();
          return;
        }
        if (originOf(navigation.url) === ORDERING_WEB_ORIGIN && !isOrderingShopUrl(navigation.url)) {
          inject(`location.replace(${JSON.stringify(ORDERING_SHOP_PATH)});true;`);
          onBlockedNavigation();
        }
      },
      [inject, onBlockedNavigation, onSessionLost],
    );

    const onShouldStartLoadWithRequest = useCallback(
      (request: { url: string }) => {
        if (request.url === "about:blank") return true;
        if (originOf(request.url) === ORDERING_WEB_ORIGIN) return true;
        // 外站链接（帮助文档、供应商网站等）不在订货模式里打开。
        onBlockedNavigation();
        return false;
      },
      [onBlockedNavigation],
    );

    const onMessage = useCallback(
      (event: WebViewMessageEvent) => {
        const { data, url } = event.nativeEvent;
        if (bridge.handleMessage(data, url)) return;
        try {
          const envelope = JSON.parse(data) as Record<string, unknown>;
          if (envelope.channel === ORDERING_ACTIVITY_CHANNEL) onActivity();
          // 扫码只收 hotbargain.vip 页面发来的（网页窗口本就只停在这个站，再核一次来源）。
          const scanned = originOf(url) === ORDERING_WEB_ORIGIN ? readScannedCode(envelope) : null;
          if (scanned) onScan(scanned);
        } catch {
          // 其他消息忽略
        }
      },
      [bridge, onActivity, onScan],
    );

    return (
      <WebView
        ref={webViewRef}
        injectedJavaScript={`${ORDERING_ACTIVITY_SCRIPT};true;`}
        injectedJavaScriptBeforeContentLoaded={BEFORE_CONTENT_SCRIPT}
        onLoadEnd={onLoadEnd}
        onMessage={onMessage}
        onNavigationStateChange={onNavigationStateChange}
        onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
        originWhitelist={["https://*"]}
        setSupportMultipleWindows={false}
        sharedCookiesEnabled
        source={{ uri: `${ORDERING_WEB_ORIGIN}${ORDERING_SHOP_PATH}` }}
        testID="ordering-shop-webview"
      />
    );
  },
);
