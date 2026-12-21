package expo.modules.t3screenrecording

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OverlayPlacementTest {
  private val view = OverlaySize(100, 40)
  private val screen = OverlaySize(1080, 2400)

  @Test
  fun keepsTheButtonInsideTheScreen() {
    assertEquals(OverlayPoint(0, 0), clampToScreen(OverlayPoint(-50, -10), view, screen))
    assertEquals(OverlayPoint(980, 2360), clampToScreen(OverlayPoint(2000, 3000), view, screen))
    assertEquals(OverlayPoint(300, 500), clampToScreen(OverlayPoint(300, 500), view, screen))
  }

  @Test
  fun reclampsWhenTheScreenShrinks() {
    val unfolded = OverlayPoint(1700, 1200)
    assertEquals(OverlayPoint(980, 1200), clampToScreen(unfolded, view, screen))
    assertEquals(OverlayPoint(0, 0), clampToScreen(unfolded, view, OverlaySize(60, 20)))
  }

  @Test
  fun settlesAgainstTheNearestSideEdge() {
    assertEquals(16, settledX(400, 100, 1080, 16))
    assertEquals(964, settledX(600, 100, 1080, 16))
    assertEquals(0, settledX(10, 100, 90, 16))
  }

  @Test
  fun detectsTheButtonOverTheDismissTarget() {
    assertTrue(isWithin(OverlayPoint(540, 2200), OverlayPoint(560, 2180), 40))
    assertFalse(isWithin(OverlayPoint(540, 2200), OverlayPoint(540, 2100), 40))
  }
}
