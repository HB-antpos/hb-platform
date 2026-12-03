package com.hbweb.expo

import android.app.Application
import android.content.res.Configuration

import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.ReactPackage
import com.facebook.react.ReactHost
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint

import expo.modules.ApplicationLifecycleDispatcher
import expo.modules.ExpoReactHostFactory

class MainApplication : Application(), ReactApplication {

  // SDK 58 起 Expo 模板改用 ExpoReactHostFactory 直接创建 ReactHost（旧的 ReactNativeHost / Wrapper 已移除）。
  // 入口模块默认 .expo/.virtual-metro-entry、仅 DEBUG 开开发支持，与升级前的定制一致。
  override val reactHost: ReactHost by lazy {
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // 蓝牙打印桥不是 autolink 模块，必须手动注册。
          add(HbPrinterPackage())
        }
    )
  }

  override fun onCreate() {
    super.onCreate()
    DefaultNewArchitectureEntryPoint.releaseLevel = try {
      ReleaseLevel.valueOf(BuildConfig.REACT_NATIVE_RELEASE_LEVEL.uppercase())
    } catch (e: IllegalArgumentException) {
      ReleaseLevel.STABLE
    }
    com.facebook.react.modules.network.OkHttpClientProvider.setOkHttpClientFactory {
      com.facebook.react.modules.network.OkHttpClientProvider.createClientBuilder(applicationContext)
        .eventListenerFactory { call ->
          if (call.request().url.encodedPath.endsWith("/react/v1/store-product-maintenance/scan-label")) {
            object : okhttp3.EventListener() {
              override fun connectionAcquired(call: okhttp3.Call, connection: okhttp3.Connection) {
                // 扫码小请求立即发送，避免 HTTP/2 分帧与套接字合包叠加等待。
                // 此属性作用于复用连接；设置失败时仍按原网络行为继续请求。
                runCatching { connection.socket().tcpNoDelay = true }
              }
            }
          } else okhttp3.EventListener.NONE
        }.build()
    }
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    ApplicationLifecycleDispatcher.onConfigurationChanged(this, newConfig)
  }
}
