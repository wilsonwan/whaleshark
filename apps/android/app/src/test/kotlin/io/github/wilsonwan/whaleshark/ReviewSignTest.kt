package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

@Config(
    qualifiers = "w412dp-h915dp-notnight-xhdpi",
    shadows = [ShadowNativeHardwareRenderer::class],
)
class ReviewSignTest : ShellFixture() {
    private val long = "word ".repeat(40).trim()

    private suspend fun TestScope.open(): FakeMachine {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("notes"))
        files.diffs["unstaged:notes"] = files.diff("notes", listOf(long, "x"), listOf("y"))
        tap("session-s1")
        flush()
        tap("menu-New session")
        tap("session-changes")
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodes(line("Line 1, removed: y")).fetchSemanticsNodes().isNotEmpty()
        }
        return fake
    }

    private fun line(words: String) = hasContentDescription(words)

    private fun picture(words: String) =
        compose.onNode(line(words)).captureToImage().asAndroidBitmap()

    /** The rows and columns that hold a pixel of a colour. */
    private fun Bitmap.found(argb: Int): Pair<IntRange, IntRange>? {
        val at = buildList {
            for (y in 0 until height) for (x in 0 until width) if (getPixel(x, y) == argb)
                add(y to x)
        }
        if (at.isEmpty()) return null
        return at.minOf { it.first }..at.maxOf { it.first } to
            at.minOf { it.second }..at.maxOf { it.second }
    }

    @Test
    fun addedAndRemovedLinesHaveTheirSignOnTheFirstRow() = runTest {
        open()
        val token = with(ColorTokens) { listOf(diffAddFg, diffDelFg, diffBlueFg, diffOrangeFg) }
        val (green, red, blue, orange) = token.map { it.light.toArgb() }
        val one = picture("Line 2, added: x")
        val wrapped = picture("Line 1, added: $long")
        assertTrue("wraps", wrapped.height > one.height * 2)
        val (rows, columns) = checkNotNull(wrapped.found(green))
        assertTrue("first row", rows.last < one.height)
        assertTrue("one character", columns.last - columns.first < one.height)
        assertEquals(columns, one.found(green)?.second)
        assertNull(one.found(red))
        assertNotNull(picture("Line 1, removed: y").found(red))

        compose.runOnIdle { app.shared[Settings.changesColours] = "blue-orange" }
        flush()
        assertEquals(rows to columns, picture("Line 1, added: $long").found(blue))
        assertNull(picture("Line 1, added: $long").found(green))
        assertNotNull(picture("Line 1, removed: y").found(orange))
    }

    @Test
    fun theSignIsNotReadAloudAndNotPartOfAComment() = runTest {
        val fake = open()
        val node = compose.onNode(line("Line 1, removed: y")).fetchSemanticsNode()
        assertNotNull(node.config.getOrNull(SemanticsActions.OnClick))
        assertFalse(
            node.config.getOrNull(SemanticsProperties.Text).orEmpty().any {
                it.text.contains(Regex("[−+]"))
            }
        )
        for (sign in listOf("+", "−")) compose
            .onNodeWithText(sign, useUnmergedTree = true)
            .assertDoesNotExist()
        compose.onNode(line("Line 2, added: x")).performClick()
        flush()
        tag("comment-field").performTextInput("Why?")
        tap("comment-add")
        flush()
        tap("comments-send")
        repeat(3) { flush() }
        val sent = fake.params("sessions.send").last().getValue("text").toString()
        assertEquals("\"notes, line 2\\n> x\\n\\nWhy?\"", sent)
    }
}
