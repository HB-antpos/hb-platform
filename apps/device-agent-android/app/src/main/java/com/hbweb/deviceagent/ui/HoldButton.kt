package com.hbweb.deviceagent.ui

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.drawable.Drawable
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import com.hbweb.deviceagent.R

/**
 * 要按住 2 秒才算数的按钮（总部解锁、解除锁机）：按住时从左到右填满，提前松手或只点一下就提示「要按住」。
 *
 * 到没到 2 秒只看系统时钟和定时回调，不看动画：系统里把动画时长关成 0 时属性动画会立刻结束，等于一碰就触发。
 * 读屏用「双击并按住」，直接算按住。
 */
@SuppressLint("ViewConstructor")
internal class HoldButton(
  private val ui: AgentUi,
  private val look: Look,
  label: String,
  hint: String?,
  private val onHeld: () -> Unit,
) : FrameLayout(ui.activity) {
  class Look(
    val textSize: Float,
    val color: Int,
    val hintColor: Int,
    val fill: Int,
    val radius: Float,
    val iconRes: Int?,
    val background: Drawable,
    /** 提前松手时短暂换成的底图。 */
    val shortBackground: Drawable,
  )

  private val timer = Handler(Looper.getMainLooper())
  private val idleText = label
  private val hintText = hint
  private val content: LinearLayout = ui.row().apply { gravity = Gravity.CENTER }
  private val labelView: TextView = ui.text(look.textSize, look.color, 700).apply { maxLines = 1 }
  private val hintView: TextView = ui.text(look.textSize * 0.8f, look.hintColor, 500).apply { maxLines = 1 }
  private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = look.fill }
  private val clip = Path()
  /** 按下的时刻（SystemClock.uptimeMillis）；0 表示没按着。 */
  private var pressedAt = 0L
  private val complete = Runnable { finishHold() }
  private val backToIdle = Runnable { showIdle() }

  init {
    look.iconRes?.let { content.addView(ui.icon(it, 24, look.color), ui.box(24, 24)) }
    content.addView(labelView, ui.wrap(start = if (look.iconRes != null) 12 else 0))
    content.addView(hintView, ui.wrap(start = 12))
    // 按内容大小居中，不用撑满：FrameLayout 只有一个撑满的子控件时，不会按最小宽度再量一次，换成短的字就偏左了。
    addView(content, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER))
    setPadding(ui.px(24), 0, ui.px(24), 0)
    setWillNotDraw(false)
    isClickable = true
    isFocusable = true
    contentDescription = listOfNotNull(idleText, hintText).joinToString("，")
    showIdle()
  }

  private fun showIdle() {
    timer.removeCallbacks(backToIdle)
    background = look.background
    labelView.text = idleText
    hintView.text = hintText.orEmpty()
    hintView.visibility = if (hintText == null) GONE else VISIBLE
    invalidate()
  }

  private fun startHold() {
    timer.removeCallbacks(backToIdle)
    background = look.background
    pressedAt = SystemClock.uptimeMillis()
    // 字变了宽度也会变：先把现在的宽度定住，按着的时候按钮不能自己缩。
    minimumWidth = width
    labelView.setText(R.string.ui_hold_keep)
    hintView.visibility = GONE
    timer.postDelayed(complete, HOLD_MS)
    invalidate()
  }

  private fun cancelHold() {
    if (pressedAt == 0L) return
    pressedAt = 0L
    timer.removeCallbacks(complete)
    background = look.shortBackground
    labelView.setText(R.string.ui_hold_short)
    hintView.visibility = GONE
    timer.postDelayed(backToIdle, SHORT_NOTICE_MS)
    invalidate()
  }

  private fun finishHold() {
    pressedAt = 0L
    performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
    showIdle()
    onHeld()
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> startHold()
      MotionEvent.ACTION_MOVE ->
        if (event.x < 0 || event.y < 0 || event.x > width || event.y > height) cancelHold()
      MotionEvent.ACTION_UP -> if (pressedAt != 0L) performClick()
      MotionEvent.ACTION_CANCEL -> cancelHold()
    }
    return true
  }

  /** 只点一下（或提前松手、读屏里双击）：提示要按住。 */
  override fun performClick(): Boolean {
    super.performClick()
    if (pressedAt == 0L) pressedAt = SystemClock.uptimeMillis()
    cancelHold()
    return true
  }

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    info.className = Button::class.java.name
    info.addAction(AccessibilityNodeInfo.AccessibilityAction(AccessibilityNodeInfo.ACTION_LONG_CLICK, idleText))
  }

  override fun performAccessibilityAction(action: Int, arguments: android.os.Bundle?): Boolean {
    if (action == AccessibilityNodeInfo.ACTION_LONG_CLICK) {
      finishHold()
      return true
    }
    return super.performAccessibilityAction(action, arguments)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    val radius = ui.px(look.radius).toFloat()
    clip.reset()
    clip.addRoundRect(0f, 0f, w.toFloat(), h.toFloat(), radius, radius, Path.Direction.CW)
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (pressedAt == 0L) return
    val done = ((SystemClock.uptimeMillis() - pressedAt).toFloat() / HOLD_MS).coerceIn(0f, 1f)
    canvas.save()
    canvas.clipPath(clip)
    canvas.drawRect(0f, 0f, width * done, height.toFloat(), fillPaint)
    canvas.restore()
    postInvalidateOnAnimation()
  }

  override fun onDetachedFromWindow() {
    timer.removeCallbacksAndMessages(null)
    pressedAt = 0L
    super.onDetachedFromWindow()
  }

  private companion object {
    const val HOLD_MS = 2_000L
    const val SHORT_NOTICE_MS = 2_500L
  }
}
