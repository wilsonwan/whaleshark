package io.github.wilsonwan.whaleshark

import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import org.junit.Assert.assertEquals
import org.junit.Test

class RoundMenuTest {
    private val window = IntSize(400, 800)
    private val menu = IntSize(200, 300)

    private fun place(
        button: IntRect,
        direction: LayoutDirection = LayoutDirection.Ltr,
        size: IntSize = menu,
    ) = menuPlace(button, window, direction, size, margin = 10).let { it.offset to it.origin }

    @Test
    fun aMenuOpensUnderItsButtonFromTheSideThatKeepsItInTheWindow() {
        assertEquals(
            IntOffset(10, 60) to TransformOrigin(0f, 0f),
            place(IntRect(20, 20, 70, 70)),
        )
        assertEquals(
            IntOffset(200, 60) to TransformOrigin(1f, 0f),
            place(IntRect(340, 20, 390, 70)),
        )
    }

    @Test
    fun itOpensOverAButtonNearTheLowerEdge() {
        assertEquals(
            IntOffset(10, 410) to TransformOrigin(0f, 1f),
            place(IntRect(20, 700, 70, 750)),
        )
    }

    @Test
    fun rightToLeftPrefersTheOtherSide() {
        val middle = IntRect(180, 20, 230, 70)
        assertEquals(TransformOrigin(0f, 0f), place(middle).second)
        assertEquals(TransformOrigin(1f, 0f), place(middle, LayoutDirection.Rtl).second)
    }

    @Test
    fun aMenuTooLargeForTheWindowStartsAtItsEdge() {
        assertEquals(
            IntOffset(-10, -10),
            place(IntRect(20, 20, 70, 70), size = IntSize(600, 1000)).first,
        )
    }
}
