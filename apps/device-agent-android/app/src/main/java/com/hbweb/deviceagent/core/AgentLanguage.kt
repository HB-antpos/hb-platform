package com.hbweb.deviceagent.core

import java.util.Locale

/**
 * 管家界面语言切换的判断（纯逻辑，本机单元测试覆盖；真正切换在 AgentLocale）。
 *
 * 文案只有英文（res/values，默认）和简体中文（res/values-zh）两套。行为照收银 App 顶栏的语言按钮：
 * 按钮上写「要切到的语言」——现在是中文就显示 EN，现在是英文就显示 中；点一下切到另一种。
 */
object AgentLanguage {
  const val ENGLISH = "en"
  const val CHINESE = "zh"

  /** 门店在澳洲：系统语言不是英文时，切英文用澳洲英文（日期写「Sunday 6 December」，没设 12/24 小时制时默认 12 小时制）。 */
  val DEFAULT_ENGLISH: Locale = Locale.forLanguageTag("en-AU")

  /** 文案是简体中文，切中文一律用简体中文（中国）。res/xml/locales_config.xml 的名单要与这两个对得上。 */
  val DEFAULT_CHINESE: Locale = Locale.forLanguageTag("zh-CN")

  /** 现在显示中文就切英文；其余（英文、或系统是别的语言、界面落回了英文）都切中文。 */
  fun nextLanguage(current: Locale): String = if (current.language == CHINESE) ENGLISH else CHINESE

  /**
   * 要切到的具体语言地区。
   * - 英文：系统本身就是带地区的英文时沿用系统的（en-US、en-GB 日期写法各不相同，系统里的地区偏好扩展也一并保留），否则澳洲英文。
   * - 中文：固定简体中文（中国）。繁体系统也用它——文案只有简体一套，免得日期是繁体、文案是简体。
   */
  fun targetLocale(language: String, system: Locale?): Locale = when (language) {
    ENGLISH -> system?.takeIf { it.language == ENGLISH && it.country.isNotEmpty() } ?: DEFAULT_ENGLISH
    else -> DEFAULT_CHINESE
  }

  /** 按钮点一下：从当前界面语言算出要设成的语言地区。 */
  fun toggleTarget(current: Locale, system: Locale?): Locale = targetLocale(nextLanguage(current), system)
}
