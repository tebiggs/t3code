package expo.modules.t3screenrecording

internal data class OverlayPoint(val x: Int, val y: Int)

internal data class OverlaySize(val width: Int, val height: Int)

/** Keeps a window of [view] size at its top-left [point] fully inside [screen]. */
internal fun clampToScreen(
  point: OverlayPoint,
  view: OverlaySize,
  screen: OverlaySize
): OverlayPoint =
  OverlayPoint(
    point.x.coerceIn(0, (screen.width - view.width).coerceAtLeast(0)),
    point.y.coerceIn(0, (screen.height - view.height).coerceAtLeast(0)),
  )

/** The x of the nearest left or right edge, [margin] in from it, for a window of [viewWidth]. */
internal fun settledX(x: Int, viewWidth: Int, screenWidth: Int, margin: Int): Int {
  val right = (screenWidth - viewWidth - margin).coerceAtLeast(0)
  val left = margin.coerceAtMost(right)
  return if (x + viewWidth / 2 < screenWidth / 2) left else right
}

/** Whether two centres are within [radius] of each other. */
internal fun isWithin(a: OverlayPoint, b: OverlayPoint, radius: Int): Boolean {
  val dx = (a.x - b.x).toLong()
  val dy = (a.y - b.y).toLong()
  return dx * dx + dy * dy <= radius.toLong() * radius
}
