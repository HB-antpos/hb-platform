package com.hbweb.deviceagent.ui

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Insets
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Build
import android.text.format.DateFormat
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import com.hbweb.deviceagent.R
import com.hbweb.deviceagent.kiosk.KioskHomeMath
import java.io.File
import java.time.ZoneId
import java.util.Date
import java.util.Locale
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** 管家各页面共用的颜色，取自大屏收银的默认主题（藏青顶栏、米白底、橙色主按钮），两个 App 看起来是一家的。 */
internal object Palette {
  const val INK = 0xFF10253A.toInt()
  const val INK_2 = 0xFF33465B.toInt()
  const val MUTED = 0xFF5D6D7E.toInt()
  const val CANVAS = 0xFFF4F1EA.toInt()
  const val SURFACE = 0xFFFFFFFF.toInt()
  const val SURFACE_ALT = 0xFFF8F6F1.toInt()
  const val LINE = 0xFFD9D4C9.toInt()
  /** 卡片里行与行之间的细线，比卡片描边浅。 */
  const val LINE_SOFT = 0xFFEEE9DF.toInt()
  const val LINE_STRONG = 0xFFBDB7AA.toInt()
  const val DASH = 0xFFC9C3B6.toInt()
  const val ACCENT = 0xFFE65A2F.toInt()
  const val ACCENT_PRESSED = 0xFFB8431F.toInt()
  const val ACCENT_SOFT = 0xFFFCEBE4.toInt()
  const val ON_CHROME_MUTED = 0xFF9DB0C3.toInt()
  const val GREEN = 0xFF277C63.toInt()
  const val GREEN_SOFT = 0xFFE5F3ED.toInt()
  const val BLUE = 0xFF235C8C.toInt()
  const val BLUE_SOFT = 0xFFE7F0F8.toInt()
  const val YELLOW = 0xFFF2B53A.toInt()
  const val YELLOW_SOFT = 0xFFFFF5CF.toInt()
  const val YELLOW_LINE = 0xFFE4CC84.toInt()
  const val YELLOW_INK = 0xFF7A5A0E.toInt()
  const val RED = 0xFFB73932.toInt()
  const val RED_SOFT = 0xFFF9E7E5.toInt()
  const val RED_LINE = 0xFFE3B1AC.toInt()
  const val DISABLED = 0xFFE4E1DA.toInt()
  const val DISABLED_INK = 0xFF6B7176.toInt()

  /** 顶栏状态点：正常 / 留意 / 出问题 / 没开。 */
  const val DOT_OK = 0xFF3FBF8F.toInt()
  const val DOT_WARN = 0xFFF0B429.toInt()
  const val DOT_BAD = 0xFFF0564C.toInt()

  const val RIPPLE_DARK = 0x1F10253A
  const val RIPPLE_LIGHT = 0x33FFFFFF
}

/**
 * 字体。联想 ZUI 把系统默认字体换成了只有一种粗细的主题字体，按字重要粗体也出不来，
 * 所以直接用系统自带的可变字体 Roboto 并设字重轴；窄体（响铃、丢失提示的大字）用同一个文件的字宽轴。
 * 中文由系统的后备字体补上。读不到这个文件的平板退回按字重取系统字体。
 */
internal object Fonts {
  /** 安卓 12 起系统自带的 Roboto 可变字体（带字重轴、字宽轴）。 */
  private const val SYSTEM_ROBOTO = "/system/fonts/Roboto-Regular.ttf"
  private val cache = HashMap<Pair<Int, Boolean>, Typeface>()

  /** 只在主线程用（搭界面时）。 */
  fun get(weight: Int, condensed: Boolean = false): Typeface = cache.getOrPut(weight to condensed) {
    fromSystemRoboto(weight, condensed)
      ?: Typeface.create(Typeface.create(if (condensed) "sans-serif-condensed" else "sans-serif", Typeface.NORMAL), weight, false)
  }

  private fun fromSystemRoboto(weight: Int, condensed: Boolean): Typeface? {
    val file = File(SYSTEM_ROBOTO)
    if (!file.canRead()) return null
    return try {
      Typeface.Builder(file)
        .setFontVariationSettings("'wght' $weight, 'wdth' ${if (condensed) 75 else 100}")
        // 让后备的中文字体也按这个字重选（没有对应粗细时系统自己加粗）。
        .setWeight(weight)
        .build()
    } catch (error: RuntimeException) {
      // 文件不是可变字体或解析失败：用外面的退路。
      null
    }
  }
}

/**
 * 搭界面的尺子和小零件。设计图按联想平板的 1400×875dp 画，这里的尺寸都写设计图上的数，
 * 由 [px] 按屏幕大小等比换算：别的尺寸的平板上版式不变、整体缩放，不会有字挤出去或按钮掉到屏幕外。
 */
internal class AgentUi(val activity: Activity) {
  val landscape: Boolean
  /** 设计图上的 1 = 多少像素。 */
  private val unit: Float
  /** 系统字体调大时跟着放大，但最多一成：页面是整屏定版，再大就放不下了。 */
  private val fontScale: Float

  init {
    val bounds = activity.windowManager.currentWindowMetrics.bounds
    val long = max(bounds.width(), bounds.height()).toFloat()
    val short = min(bounds.width(), bounds.height()).toFloat()
    landscape = bounds.width() >= bounds.height()
    unit = min(long / DESIGN_LONG, short / DESIGN_SHORT)
    fontScale = activity.resources.configuration.fontScale.coerceIn(1f, MAX_FONT_SCALE)
  }

  fun px(value: Float): Int = (value * unit).roundToInt()

  fun px(value: Int): Int = px(value.toFloat())

  /** 横竖屏取不同的数。 */
  fun <T> pick(landscape: T, portrait: T): T = if (this.landscape) landscape else portrait

  fun string(res: Int, vararg args: Any): String = activity.getString(res, *args)

  // ---------------------------------------------------------------- 文字与图标

  fun text(size: Float, color: Int, weight: Int = 400, condensed: Boolean = false): TextView =
    TextView(activity).also { style(it, size, color, weight, condensed) }

  /** 一行放不下就自动缩小的大字（标题、电话号码）：语言、号码长短不一，宁可小一点也不能断开或出屏。 */
  fun fitText(size: Float, color: Int, weight: Int = 700, condensed: Boolean = false): TextView =
    FitLineText(activity, size * unit * fontScale).also { style(it, size, color, weight, condensed) }

  fun style(view: TextView, size: Float, color: Int, weight: Int, condensed: Boolean = false) {
    view.setTextSize(TypedValue.COMPLEX_UNIT_PX, size * unit * fontScale)
    view.setTextColor(color)
    view.typeface = Fonts.get(weight, condensed)
    view.includeFontPadding = false
    // 中文由后备字体补，系统默认会按后备字体把行再撑高；关掉后中英文行高一样，换语言版面不跳。
    view.isFallbackLineSpacing = false
    view.fontFeatureSettings = "tnum"
  }

  /** 矢量图标按颜色着色；都是装饰，读屏只念旁边的字。 */
  fun icon(res: Int, size: Int, tint: Int): ImageView = ImageView(activity).apply {
    setImageResource(res)
    imageTintList = ColorStateList.valueOf(tint)
    layoutParams = FrameLayout.LayoutParams(px(size), px(size), Gravity.CENTER)
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  /** 图标放进圆形或圆角方块里。[radius] 为 null 时是圆形。 */
  fun badge(res: Int, size: Int, iconSize: Int, fill: Int, tint: Int, radius: Float? = null): View = FrameLayout(activity).apply {
    background = rounded(fill, radius ?: (size / 2f))
    addView(icon(res, iconSize, tint))
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
  }

  // ---------------------------------------------------------------- 排版

  fun column(): LinearLayout = LinearLayout(activity).apply { orientation = LinearLayout.VERTICAL }

  fun row(): LinearLayout = LinearLayout(activity).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
  }

  fun wrap(top: Int = 0, start: Int = 0): LinearLayout.LayoutParams =
    LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
      topMargin = px(top)
      marginStart = px(start)
    }

  fun fillWidth(top: Int = 0, height: Int? = null): LinearLayout.LayoutParams =
    LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, height?.let { px(it) } ?: ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = px(top) }

  /**
   * 超大字用的满宽排版：把字体自带行高（字号的 1.17 倍）在首行上面、末行下面多出来的空收掉，
   * 看起来像行高 [lineHeight] 倍。几百号的字不收，上下各多出几十像素，会把别的内容挤出屏幕。
   */
  fun tightLine(size: Float, lineHeight: Float, top: Int = 0): LinearLayout.LayoutParams = fillWidth(top).apply {
    val trim = px(size * fontScale * (FONT_LINE - lineHeight) / 2)
    topMargin -= trim
    bottomMargin = -trim
  }

  /** 超大字多行时的行距倍数，与 [tightLine] 配套。 */
  fun tightSpacing(lineHeight: Float): Float = lineHeight / FONT_LINE

  fun box(width: Int, height: Int, top: Int = 0, start: Int = 0): LinearLayout.LayoutParams =
    LinearLayout.LayoutParams(px(width), px(height)).apply {
      topMargin = px(top)
      marginStart = px(start)
    }

  /** 横排里占满剩余宽度。 */
  fun growWidth(start: Int = 0, height: Int? = null): LinearLayout.LayoutParams =
    LinearLayout.LayoutParams(0, height?.let { px(it) } ?: ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = px(start) }

  /** 竖排里占满剩余高度。 */
  fun growHeight(top: Int = 0, weight: Float = 1f): LinearLayout.LayoutParams =
    LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, weight).apply { topMargin = px(top) }

  /** 竖排或横排里的弹性空白。 */
  fun spacer(): View = View(activity)

  fun pad(view: View, horizontal: Int, vertical: Int) = view.setPadding(px(horizontal), px(vertical), px(horizontal), px(vertical))

  // ---------------------------------------------------------------- 底图

  fun rounded(fill: Int, radius: Float, stroke: Int? = null, strokeWidth: Float = 1.5f): GradientDrawable = GradientDrawable().apply {
    setColor(fill)
    cornerRadius = radius * unit
    if (stroke != null) setStroke(max(1, px(strokeWidth)), stroke)
  }

  /** 底边带一道深色的按钮底图，看得出能按下去（与收银主按钮一致）。 */
  fun raised(fill: Int, edge: Int, radius: Float, edgeHeight: Float = 4f): Drawable =
    LayerDrawable(arrayOf<Drawable>(rounded(edge, radius), rounded(fill, radius))).apply { setLayerInsetBottom(1, px(edgeHeight)) }

  /** 按下有水波纹；遮罩用同样圆角，透明底的按钮按下时整块都有反馈，不只是描边。 */
  fun pressable(view: View, content: Drawable, radius: Float, ripple: Int = Palette.RIPPLE_DARK) {
    view.background = RippleDrawable(ColorStateList.valueOf(ripple), content, rounded(Color.WHITE, radius))
    view.isClickable = true
    view.isFocusable = true
  }

  // ---------------------------------------------------------------- 按钮

  /** [OFF] 是按不了的样子（正在做、还没填完）。 */
  enum class ButtonKind { PRIMARY, SECONDARY, DARK, OFF }

  /** 普通按钮：可带一个图标。读屏按「按钮」念。 */
  fun button(kind: ButtonKind, label: String, height: Int, size: Float, iconRes: Int? = null, onClick: () -> Unit): LinearLayout {
    val color = when (kind) {
      ButtonKind.SECONDARY -> Palette.INK
      ButtonKind.OFF -> Palette.DISABLED_INK
      ButtonKind.PRIMARY, ButtonKind.DARK -> Color.WHITE
    }
    return row().apply {
      gravity = Gravity.CENTER
      minimumHeight = px(height)
      setPadding(px(26), 0, px(26), 0)
      if (iconRes != null) addView(icon(iconRes, (size * 1.2f).roundToInt(), color), box((size * 1.2f).roundToInt(), (size * 1.2f).roundToInt()))
      addView(
        text(size, color, 700).apply {
          text = label
          maxLines = 1
        },
        wrap(start = if (iconRes != null) 12 else 0),
      )
      when (kind) {
        ButtonKind.PRIMARY -> pressable(this, raised(Palette.ACCENT, Palette.ACCENT_PRESSED, 12f), 12f, Palette.RIPPLE_LIGHT)
        ButtonKind.SECONDARY -> pressable(this, rounded(Palette.SURFACE, 12f, Palette.INK, 2f), 12f)
        ButtonKind.DARK -> pressable(this, rounded(Palette.INK, 12f), 12f, Palette.RIPPLE_LIGHT)
        ButtonKind.OFF -> background = rounded(Palette.DISABLED, 12f, Palette.LINE)
      }
      asButton(this)
      if (kind == ButtonKind.OFF) isEnabled = false else setOnClickListener { onClick() }
    }
  }

  /** 用布局拼出来的按钮：读屏当成一个按钮，把里面的字连起来念。 */
  fun asButton(view: View) {
    view.accessibilityDelegate = object : View.AccessibilityDelegate() {
      override fun onInitializeAccessibilityNodeInfo(host: View, info: android.view.accessibility.AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(host, info)
        info.className = android.widget.Button::class.java.name
      }
    }
  }

  // ---------------------------------------------------------------- 整页

  /** 白底卡片。 */
  fun card(): LinearLayout = column().apply { background = rounded(Palette.SURFACE, 18f, Palette.LINE) }

  /** 顶栏下面的「返回 + 标题」一行。边距由页面在 [onInsets] 里给。 */
  fun titleRow(title: Int, onBack: () -> Unit): LinearLayout = row().apply {
    val back = FrameLayout(activity).apply {
      contentDescription = string(R.string.ui_back)
      addView(icon(R.drawable.ic_ui_back, 28, Palette.INK))
      pressable(this, rounded(Palette.SURFACE, 12f, Palette.INK, 2f), 12f)
      asButton(this)
      setOnClickListener { onBack() }
    }
    addView(back, box(64, 60))
    addView(text(34f, Palette.INK, 700).apply { setText(title) }, wrap(start = 20))
  }

  /** 今天的只写时分，更早的带上月日。 */
  fun shortTime(atMs: Long, nowMs: Long = System.currentTimeMillis()): String {
    val skeleton = KioskHomeMath.syncTimeSkeleton(atMs, nowMs, ZoneId.systemDefault(), DateFormat.is24HourFormat(activity))
    return DateFormat.format(DateFormat.getBestDateTimePattern(Locale.getDefault(), skeleton), Date(atMs)).toString()
  }

  /**
   * 页面铺到状态栏和导航条底下（安卓 15 起系统强制这样，更早的手动打开，看起来一致），
   * 再按底色决定状态栏的时间、电量和手势条用深色还是浅色。
   */
  fun edgeToEdge(darkStatusIcons: Boolean, darkNavigationIcons: Boolean) {
    val window = activity.window
    window.setDecorFitsSystemWindows(false)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
      @Suppress("DEPRECATION")
      window.statusBarColor = Color.TRANSPARENT
      @Suppress("DEPRECATION")
      window.navigationBarColor = Color.TRANSPARENT
    }
    setSystemBarIcons(darkStatusIcons, darkNavigationIcons)
  }

  fun setSystemBarIcons(darkStatusIcons: Boolean, darkNavigationIcons: Boolean) {
    val status = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
    val navigation = WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
    val appearance = (if (darkStatusIcons) status else 0) or (if (darkNavigationIcons) navigation else 0)
    // 从 decorView 取，不用 window.insetsController：后者在 setContentView 之前调会空指针（窗口的根视图还没建），
    // 锁机桌面页在 onCreate 里崩就会触发崩溃自救、解除锁机。取 decorView 会顺带把根视图建好。
    activity.window.decorView.windowInsetsController?.setSystemBarsAppearance(appearance, status or navigation)
  }

  /** 手势条（平板上连同任务栏）看不看得见，每次系统报告占边时通知一次；只有锁机页面用，见 KioskTaskbar。 */
  var onNavigationBarVisible: ((Boolean) -> Unit)? = null

  /** 状态栏、手势条、挖孔占掉的边。[apply] 收到四边像素，各页自己决定怎么让。[keyboard] 为 true 时弹出的键盘也算下边。 */
  fun onInsets(root: View, keyboard: Boolean = false, apply: (left: Int, top: Int, right: Int, bottom: Int) -> Unit) {
    val always = WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
    val types = always or (if (keyboard) WindowInsets.Type.ime() else 0)
    root.setOnApplyWindowInsetsListener { _, insets ->
      // 锁机页面会把手势条藏起来（见 KioskTaskbar）：藏着时也照样留出它的位置，不然一藏一显页面就跳一下。
      val bars = Insets.max(insets.getInsets(types), insets.getInsetsIgnoringVisibility(always))
      apply(bars.left, bars.top, bars.right, bars.bottom)
      onNavigationBarVisible?.invoke(insets.isVisible(WindowInsets.Type.navigationBars()))
      WindowInsets.CONSUMED
    }
  }

  private companion object {
    const val DESIGN_LONG = 1400f
    const val DESIGN_SHORT = 875f
    const val MAX_FONT_SCALE = 1.1f
    /** Roboto 自带的行高是字号的多少倍。 */
    const val FONT_LINE = 1.172f
  }
}

/** 见 [AgentUi.fitText]：按可用宽度缩小字号，最长的一行刚好放下；放得下时用原字号。 */
@SuppressLint("ViewConstructor")
private class FitLineText(context: Context, private val fullSize: Float) : TextView(context) {
  /** 只用来量宽度，反复复用，量一次不新建一个。 */
  private val probe = Paint()

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    if (MeasureSpec.getMode(widthMeasureSpec) != MeasureSpec.UNSPECIFIED) {
      val available = MeasureSpec.getSize(widthMeasureSpec) - compoundPaddingLeft - compoundPaddingRight
      probe.set(paint)
      probe.textSize = fullSize
      val widest = text.toString().split('\n').maxOf { probe.measureText(it) }
      // 留 1%：字形的实际宽度和量出来的有零点几像素出入，卡得太死会多折一行。
      val target = if (available > 0 && widest > available) fullSize * available / widest * 0.99f else fullSize
      if (kotlin.math.abs(target - textSize) > 0.5f) setTextSize(TypedValue.COMPLEX_UNIT_PX, target)
    }
    super.onMeasure(widthMeasureSpec, heightMeasureSpec)
  }
}

/** 小票纸片：要念给总部听、要留底的内容放在上面。上下边可以各自做成锯齿撕口。 */
internal class TicketDrawable(
  private val ui: AgentUi,
  private val tornTop: Boolean,
  private val cornerRadius: Float,
) : Drawable() {
  private val paper = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Palette.SURFACE }
  private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Palette.LINE }
  private val path = Path()

  override fun onBoundsChange(bounds: android.graphics.Rect) {
    val tooth = ui.px(TOOTH).toFloat()
    val count = max(1, (bounds.width() / (tooth * 2)).roundToInt())
    val step = bounds.width().toFloat() / count
    val left = bounds.left.toFloat()
    val right = bounds.right.toFloat()
    val top = bounds.top + if (tornTop) tooth else 0f
    val bottom = bounds.bottom - tooth
    val radius = ui.px(cornerRadius).toFloat()
    path.reset()
    if (tornTop) {
      path.moveTo(left, top)
      for (index in 0 until count) {
        path.lineTo(left + step * (index + 0.5f), top - tooth)
        path.lineTo(left + step * (index + 1), top)
      }
    } else {
      path.moveTo(left, top + radius)
      path.quadTo(left, top, left + radius, top)
      path.lineTo(right - radius, top)
      path.quadTo(right, top, right, top + radius)
    }
    path.lineTo(right, bottom)
    for (index in 0 until count) {
      path.lineTo(right - step * (index + 0.5f), bottom + tooth)
      path.lineTo(right - step * (index + 1), bottom)
    }
    path.close()
  }

  override fun draw(canvas: Canvas) {
    // 底下错开一点先画一遍浅灰，当纸片的影子。
    canvas.save()
    canvas.translate(0f, ui.px(2).toFloat())
    canvas.drawPath(path, edge)
    canvas.restore()
    canvas.drawPath(path, paper)
  }

  override fun setAlpha(alpha: Int) = Unit

  override fun setColorFilter(colorFilter: ColorFilter?) = Unit

  @Deprecated("系统不再使用")
  override fun getOpacity(): Int = PixelFormat.TRANSLUCENT

  companion object {
    /** 锯齿的高；内容的上下内边距要把它让出来。 */
    const val TOOTH = 12
  }
}

/** 小票上的虚线。 */
internal class DashDrawable(private val ui: AgentUi) : Drawable() {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    color = Palette.DASH
    style = Paint.Style.STROKE
    strokeWidth = ui.px(2.5f).toFloat()
    pathEffect = android.graphics.DashPathEffect(floatArrayOf(ui.px(9).toFloat(), ui.px(7).toFloat()), 0f)
  }

  override fun draw(canvas: Canvas) {
    val y = bounds.exactCenterY()
    canvas.drawLine(bounds.left.toFloat(), y, bounds.right.toFloat(), y, paint)
  }

  override fun setAlpha(alpha: Int) = Unit

  override fun setColorFilter(colorFilter: ColorFilter?) = Unit

  @Deprecated("系统不再使用")
  override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
}
