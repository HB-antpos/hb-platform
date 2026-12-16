package expo.modules.hbintercom

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowInsets
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Space
import android.widget.TextView

/**
 * 整屏来电界面，锁着屏也能显示。用原生画：被推送叫醒时 JS 还没跑，等它起来再画要好几秒。
 * 接通以后交给 App 的通话页，自己关掉。样子见 docs/design/mobile-chat-call-20261216 第 8、10 屏。
 */
class HBCallActivity : Activity() {
  private val observer: () -> Unit = { render() }
  private var shownPhase: HBCallCenter.Phase? = null
  private lateinit var root: LinearLayout

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    HBCallWindow.showWhenLocked(this, true)
    HBCallService.ensureChannels(this)
    @Suppress("DEPRECATION")
    run {
      window.statusBarColor = BACKGROUND
      window.navigationBarColor = BACKGROUND
    }
    root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_HORIZONTAL
      setBackgroundColor(BACKGROUND)
      setOnApplyWindowInsetsListener { view, insets ->
        @Suppress("DEPRECATION")
        view.setPadding(0, insets.systemWindowInsetTop, 0, insets.systemWindowInsetBottom)
        insets
      }
    }
    setContentView(root, android.view.ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    HBCallCenter.observers.add(observer)
    render()
    answerIfAsked(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    answerIfAsked(intent)
  }

  override fun onDestroy() {
    HBCallCenter.observers.remove(observer)
    super.onDestroy()
  }

  /** 锁屏上按返回键不算拒接：什么都不做，接着响。 */
  @Deprecated("Deprecated in Java")
  override fun onBackPressed() = Unit

  /** 通知上点的是「接听」。 */
  private fun answerIfAsked(intent: Intent?) {
    if (intent?.getBooleanExtra(EXTRA_ANSWER, false) == true) HBCallCenter.answer(this, voiceOnly = false)
  }

  private fun render() {
    val call = HBCallCenter.call
    val invite = call?.invite
    // 接通了、挂了、别的手机接了：这一屏的事做完了。
    if (invite == null || call.phase == HBCallCenter.Phase.Active) {
      finish()
      return
    }
    if (shownPhase == call.phase) return
    shownPhase = call.phase
    root.removeAllViews()
    val kind = text(HBCallText.kind(this, invite), 15f, SECONDARY)
    val name = HBCallText.callerName(this, invite)
    root.addView(weight(1f))
    root.addView(kind)
    root.addView(avatar(name, invite.callerGuid), size(dp(96), dp(96), top = 28))
    root.addView(text(name, 26f, Color.WHITE, bold = true, lines = 2), wide(top = 18))
    if (invite.test) {
      root.addView(text(HBCallStore.label(this, "testHint", "Your phone can ring"), 15f, SECONDARY), wide(top = 6))
    } else {
      root.addView(text(invite.conversationName, 15f, SECONDARY, lines = 2), wide(top = 6))
      HBCallText.alsoCalled(this, invite)?.let { root.addView(text(it, 15f, SECONDARY, lines = 2), wide(top = 2)) }
    }
    root.addView(weight(3f))
    root.addView(if (call.phase == HBCallCenter.Phase.Ringing) buttons(invite) else connecting(), wide(top = 12, bottom = 28))
  }

  private fun connecting() = text(HBCallStore.label(this, "connecting", "Connecting…"), 17f, Color.WHITE)

  private fun buttons(invite: CallInvite) = LinearLayout(this).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = Gravity.CENTER
    fun add(label: String, icon: Int, color: Int, onClick: () -> Unit) =
      addView(button(label, icon, color, onClick), LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
    add(HBCallStore.label(context, "decline", "Decline"), R.drawable.hb_call_end, DANGER) {
      HBCallCenter.hangUp(context)
    }
    if (invite.isVideo) {
      add(HBCallStore.label(context, "voiceOnly", "Voice only"), R.drawable.hb_call, NEUTRAL) {
        HBCallCenter.answer(context, voiceOnly = true)
      }
    }
    add(
      HBCallStore.label(context, "answer", "Answer"),
      if (invite.isVideo) R.drawable.hb_call_video else R.drawable.hb_call,
      ACCEPT,
    ) { HBCallCenter.answer(context, voiceOnly = false) }
  }

  /** 圆按钮加下面一行字，整块都能点。 */
  private fun button(label: String, icon: Int, color: Int, onClick: () -> Unit): View = LinearLayout(this).apply {
    orientation = LinearLayout.VERTICAL
    gravity = Gravity.CENTER_HORIZONTAL
    val circle = GradientDrawable().apply {
      shape = GradientDrawable.OVAL
      setColor(color)
    }
    val image = ImageView(context).apply {
      setImageResource(icon)
      background = RippleDrawable(ColorStateList.valueOf(0x40FFFFFF), circle, null)
      val inset = dp(18)
      setPadding(inset, inset, inset, inset)
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }
    addView(image, LinearLayout.LayoutParams(dp(64), dp(64)))
    addView(text(label, 13f, Color.WHITE), wide(top = 8))
    isClickable = true
    isFocusable = true
    contentDescription = label
    setOnClickListener { onClick() }
  }

  private fun avatar(name: String, userGuid: String) = TextView(this).apply {
    val (back, front) = toneOf(userGuid)
    text = name.trim().take(1).uppercase()
    textSize = 38f
    setTextColor(front)
    typeface = Typeface.DEFAULT_BOLD
    gravity = Gravity.CENTER
    background = GradientDrawable().apply {
      cornerRadius = dp(22).toFloat()
      setColor(back)
    }
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  /** 和 App 里同一个人的头像颜色一致：照搬 src/shared/utils/entity-color.ts 的 getEntityTone(…, "store")。 */
  private fun toneOf(userGuid: String): Pair<Int, Int> {
    var hash = 0
    for (char in userGuid.trim().lowercase()) hash = hash * 31 + char.code
    return TONES[(hash.toUInt() % TONES.size.toUInt()).toInt()]
  }

  private fun text(value: String, size: Float, color: Int, bold: Boolean = false, lines: Int = 1) = TextView(this).apply {
    text = value
    textSize = size
    setTextColor(color)
    if (bold) typeface = Typeface.DEFAULT_BOLD
    gravity = Gravity.CENTER
    maxLines = lines
    ellipsize = TextUtils.TruncateAt.END
    val side = dp(24)
    setPadding(side, 0, side, 0)
  }

  private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

  private fun weight(value: Float) = Space(this).also { it.layoutParams = LinearLayout.LayoutParams(1, 0, value) }

  private fun wide(top: Int = 0, bottom: Int = 0) = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
    topMargin = dp(top)
    bottomMargin = dp(bottom)
  }

  private fun size(width: Int, height: Int, top: Int) = LinearLayout.LayoutParams(width, height).apply { topMargin = dp(top) }

  companion object {
    internal const val EXTRA_ANSWER = "answer"
    private const val BACKGROUND = 0xFF1D2939.toInt()
    private const val SECONDARY = 0xFFD0D5DD.toInt()
    private const val DANGER = 0xFFD92D20.toInt()
    private const val ACCEPT = 0xFF12A15A.toInt()
    private const val NEUTRAL = 0xFF475467.toInt()
    private val TONES = listOf(
      0xFFE8F3FF.toInt() to 0xFF0F5CB8.toInt(),
      0xFFEAFBF2.toInt() to 0xFF18794E.toInt(),
      0xFFFFF4E6.toInt() to 0xFFB25A00.toInt(),
      0xFFF4EEFF.toInt() to 0xFF6B3FD6.toInt(),
      0xFFFFF1F0.toInt() to 0xFFC5342D.toInt(),
      0xFFEAF7F8.toInt() to 0xFF0F6E78.toInt(),
    )
  }
}
