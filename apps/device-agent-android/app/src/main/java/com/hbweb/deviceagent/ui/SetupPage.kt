package com.hbweb.deviceagent.ui

import android.view.Gravity
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import kotlin.math.max

/**
 * 首次开通页和手动登记页共用的版面：大标题、一句说明、一张卡片、底下的按钮。
 * 横屏左边说明、右边卡片和按钮（填完接着按），竖屏上下排。整页能滚：键盘弹出时，正在填的那一格不会被盖住。
 */
internal class SetupPage(ui: AgentUi) {
  val title: TextView = ui.text(ui.pick(52f, 56f), Palette.INK, 700).apply { setLineSpacing(0f, 1.02f) }
  val subtitle: TextView = ui.text(ui.pick(25f, 27f), Palette.INK_2).apply { setLineSpacing(0f, 1.2f) }
  val card: LinearLayout = ui.card()
  /** 一行按钮，页面自己往里放。 */
  val actions: LinearLayout = ui.row()
  val view: LinearLayout

  init {
    val content = LinearLayout(ui.activity)
    if (ui.landscape) {
      content.orientation = LinearLayout.HORIZONTAL
      content.gravity = Gravity.CENTER_VERTICAL
      val words = ui.column().apply {
        addView(title, ui.fillWidth())
        addView(subtitle, ui.fillWidth(top = 16))
      }
      val work = ui.column().apply {
        addView(card, ui.fillWidth())
        addView(actions, ui.fillWidth(top = 24))
      }
      content.addView(words, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      content.addView(work, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.2f).apply { marginStart = ui.px(56) })
    } else {
      content.orientation = LinearLayout.VERTICAL
      content.addView(title, ui.fillWidth())
      content.addView(subtitle, ui.fillWidth(top = 14))
      content.addView(card, ui.fillWidth(top = 34))
      content.addView(actions, ui.fillWidth(top = 34))
    }
    val scroll = ScrollView(ui.activity).apply {
      isFillViewport = true
      addView(content, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    val bar = plainTopBar(ui)
    view = ui.column().apply {
      setBackgroundColor(Palette.CANVAS)
      addView(bar, ui.fillWidth())
      addView(scroll, ui.growHeight())
    }
    ui.onInsets(view, keyboard = true) { left, top, right, bottom ->
      bar.setPadding(max(left, ui.px(28)), top + ui.px(8), max(right, ui.px(28)), ui.px(10))
      content.setPadding(max(left, ui.px(56)), ui.px(ui.pick(36, 64)), max(right, ui.px(56)), bottom + ui.px(36))
    }
  }
}
