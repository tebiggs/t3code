package expo.modules.t3screenrecording

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.util.DisplayMetrics
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.Chronometer
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import kotlin.math.abs
import kotlin.math.roundToInt

private const val PILL_COLOR = 0xFFE5484D.toInt()
private const val TARGET_COLOR = 0x99000000.toInt()
private const val TARGET_SIZE_DP = 64
private const val TARGET_WINDOW_DP = 84
private const val TARGET_BOTTOM_DP = 48
private const val TARGET_ACTIVE_SCALE = 1.25f
private const val TARGET_REACT_MS = 120L
private const val SETTLE_MS = 200L
private const val EDGE_MARGIN_DP = 8

/**
 * A red pill drawn over other apps while recording. Tapping it stops the recording; dragging it
 * shows a dismiss target near the bottom, and dropping it there removes it for this recording.
 * Every window call is guarded: Android removes overlays itself when the permission is revoked.
 */
internal class RecordingOverlay(
  private val context: Context,
  stopLabel: String,
  startedAt: Long,
  onStop: () -> Unit
) {
  private val windowManager = context.getSystemService(WindowManager::class.java)
  private val chronometer = Chronometer(context).apply {
    base = startedAt
    setTextColor(Color.WHITE)
    setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
  }
  private val view = LinearLayout(context).apply {
    orientation = LinearLayout.HORIZONTAL
    gravity = Gravity.CENTER_VERTICAL
    setPadding(dp(10), dp(6), dp(14), dp(6))
    background = GradientDrawable().apply {
      setColor(PILL_COLOR)
      cornerRadius = dp(24).toFloat()
    }
    elevation = dp(4).toFloat()
    contentDescription = stopLabel
    addView(
      ImageView(context).apply { setImageResource(R.drawable.t3_screen_recording_stop) },
      LinearLayout.LayoutParams(dp(20), dp(20)).apply { marginEnd = dp(6) },
    )
    addView(chronometer)
    setOnClickListener { onStop() }
  }
  private val params = overlayParams(WindowManager.LayoutParams.WRAP_CONTENT).apply {
    gravity = Gravity.TOP or Gravity.START
    x = dp(EDGE_MARGIN_DP)
    y = dp(120)
  }
  private val targetBackground = GradientDrawable().apply {
    shape = GradientDrawable.OVAL
    setColor(TARGET_COLOR)
  }
  private val targetCircle = FrameLayout(context).apply {
    background = targetBackground
    addView(
      ImageView(context).apply { setImageResource(R.drawable.t3_screen_recording_dismiss) },
      FrameLayout.LayoutParams(dp(28), dp(28), Gravity.CENTER),
    )
  }

  // The window is larger than the circle so the circle can grow without being clipped.
  private val target = FrameLayout(context).apply {
    visibility = View.INVISIBLE
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    addView(
      targetCircle,
      FrameLayout.LayoutParams(dp(TARGET_SIZE_DP), dp(TARGET_SIZE_DP), Gravity.CENTER)
    )
  }
  private val targetParams =
    overlayParams(dp(TARGET_WINDOW_DP), WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE).apply {
      gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
      y = dp(TARGET_BOTTOM_DP)
    }
  private var pillAttached = false
  private var targetAttached = false
  private var settle: ValueAnimator? = null

  /** Returns false when the pill could not be drawn, for example without the permission. */
  fun show(): Boolean {
    // Added first so the pill, added after it, is drawn above the target while dragged over it.
    targetAttached = runCatching { windowManager.addView(target, targetParams) }.isSuccess
    view.setOnTouchListener(DragToMove())
    pillAttached = runCatching { windowManager.addView(view, params) }.isSuccess
    if (!pillAttached) {
      remove()
      return false
    }
    chronometer.start()
    return true
  }

  /** Removes every window. Safe to call more than once and after Android removed them. */
  fun remove() {
    settle?.cancel()
    settle = null
    chronometer.stop()
    if (pillAttached) runCatching { windowManager.removeView(view) }
    if (targetAttached) runCatching { windowManager.removeView(target) }
    pillAttached = false
    targetAttached = false
  }

  /** Puts the pill back against a side after a rotation or a fold changes the screen size. */
  fun fitScreen() {
    if (!pillAttached) return
    view.post {
      val clamped = clampToScreen(OverlayPoint(params.x, params.y), pillSize(), screenSize())
      params.x = clamped.x
      params.y = clamped.y
      settleAgainstEdge()
    }
  }

  private fun updatePill() {
    if (pillAttached &&
      runCatching { windowManager.updateViewLayout(view, params) }.isFailure
    ) {
      remove()
    }
  }

  private fun pillSize() = OverlaySize(view.width, view.height)

  /** The area overlay windows are laid out in: the screen without the system bars and the cutout. */
  private fun screenSize(): OverlaySize =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      // Maximum, not current: a service has no window, and its current metrics can follow the app's.
      val metrics = windowManager.maximumWindowMetrics
      val insets = metrics.windowInsets.getInsetsIgnoringVisibility(
        WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout(),
      )
      OverlaySize(
        metrics.bounds.width() - insets.left - insets.right,
        metrics.bounds.height() - insets.top - insets.bottom,
      )
    } else {
      @Suppress("DEPRECATION")
      val metrics = DisplayMetrics().also { windowManager.defaultDisplay.getRealMetrics(it) }
      OverlaySize(metrics.widthPixels, metrics.heightPixels)
    }

  private fun showTarget(visible: Boolean) {
    if (!targetAttached) return
    target.visibility = if (visible) View.VISIBLE else View.INVISIBLE
    if (!visible) highlightTarget(false)
  }

  private fun highlightTarget(active: Boolean) {
    targetBackground.setColor(if (active) PILL_COLOR else TARGET_COLOR)
    val scale = if (active) TARGET_ACTIVE_SCALE else 1f
    targetCircle.animate().scaleX(scale).scaleY(scale).setDuration(TARGET_REACT_MS).start()
  }

  /** The finger is over the target when it is within the target's diameter of its centre. */
  private fun isOverTarget(rawX: Float, rawY: Float): Boolean {
    if (!targetAttached || target.width == 0) return false
    val location = IntArray(2).also { target.getLocationOnScreen(it) }
    val centre = OverlayPoint(location[0] + target.width / 2, location[1] + target.height / 2)
    return isWithin(OverlayPoint(rawX.roundToInt(), rawY.roundToInt()), centre, dp(TARGET_SIZE_DP))
  }

  private fun settleAgainstEdge() {
    settle?.cancel()
    if (!pillAttached) return
    val screen = screenSize()
    val endX = settledX(params.x, view.width, screen.width, dp(EDGE_MARGIN_DP))
    settle = ValueAnimator.ofInt(params.x, endX).apply {
      duration = SETTLE_MS
      addUpdateListener {
        params.x = it.animatedValue as Int
        updatePill()
      }
      start()
    }
  }

  private fun dp(value: Int): Int =
    TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      value.toFloat(),
      context.resources.displayMetrics
    )
      .roundToInt()

  /** Moves the pill with the finger; a touch that stays within the touch slop is a tap. */
  private inner class DragToMove : View.OnTouchListener {
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var downX = 0f
    private var downY = 0f
    private var startX = 0
    private var startY = 0
    private var dragging = false
    private var overTarget = false

    @SuppressLint("ClickableViewAccessibility") // Taps go through performClick below.
    override fun onTouch(touched: View, event: MotionEvent): Boolean {
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> down(event)
        MotionEvent.ACTION_MOVE -> move(event)
        MotionEvent.ACTION_UP -> if (dragging) release() else touched.performClick()
        MotionEvent.ACTION_CANCEL -> if (dragging) release(cancelled = true)
      }
      return true
    }

    private fun down(event: MotionEvent) {
      settle?.cancel()
      settle = null
      downX = event.rawX
      downY = event.rawY
      startX = params.x
      startY = params.y
      dragging = false
      overTarget = false
    }

    private fun move(event: MotionEvent) {
      val dx = event.rawX - downX
      val dy = event.rawY - downY
      if (!dragging && (abs(dx) > slop || abs(dy) > slop)) {
        dragging = true
        showTarget(true)
      }
      if (!dragging) return
      val moved = OverlayPoint(startX + dx.roundToInt(), startY + dy.roundToInt())
      val clamped = clampToScreen(moved, pillSize(), screenSize())
      params.x = clamped.x
      params.y = clamped.y
      updatePill()
      val over = isOverTarget(event.rawX, event.rawY)
      if (over != overTarget) {
        overTarget = over
        highlightTarget(over)
      }
    }

    private fun release(cancelled: Boolean = false) {
      dragging = false
      showTarget(false)
      if (overTarget && !cancelled) {
        remove()
      } else {
        settleAgainstEdge()
      }
      overTarget = false
    }
  }
}

private fun overlayParams(size: Int, extraFlags: Int = 0) =
  WindowManager.LayoutParams(
    size,
    size,
    overlayType(),
    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or extraFlags,
    PixelFormat.TRANSLUCENT,
  )

private fun overlayType(): Int =
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
  } else {
    @Suppress("DEPRECATION")
    WindowManager.LayoutParams.TYPE_PHONE
  }
