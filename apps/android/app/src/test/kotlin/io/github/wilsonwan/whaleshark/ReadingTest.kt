package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.edit
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class PlacesInTest {
    @Test
    fun sessionsStaysFirstAndShownAndEveryPlaceAppearsOnce() {
        assertEquals(Place.entries, placesIn(Place.entries, emptySet()))
        assertEquals(
            listOf(
                Place.SESSIONS,
                Place.USAGE,
                Place.FORGE,
                Place.BOTS,
                Place.MISSIONS,
                Place.AUTOMATIONS,
            ),
            placesIn(listOf(Place.USAGE, Place.SESSIONS, Place.FORGE, Place.USAGE), emptySet()),
        )
        assertEquals(
            listOf(Place.SESSIONS, Place.BOTS),
            placesIn(
                Place.entries,
                Place.entries.toSet() - Place.BOTS,
            ),
        )
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class ReadingSettingsTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    @Test
    fun readerModesUseTheirDeviceValuesAndDefaultToBalanced() = runTest {
        val store = app.getSharedPreferences("reading", Context.MODE_PRIVATE)
        val storage = NewestFirst()
        val reading = ReadingSettings(backgroundScope, app, storage)
        assertEquals(listOf("Minimal", "Balanced", "Full"), ReaderMode.entries.map { it.label })
        assertEquals(ReaderMode.BALANCED, reading.mode)
        fun restored() = runBlocking { ReadingSettings(null, app).apply { load() }.mode }
        assertEquals(ReaderMode.BALANCED, restored())
        store.edit { putString("reader.mode", "Unknown") }
        assertEquals(ReaderMode.BALANCED, restored())
        store.edit { putBoolean("reader.mode", true) }
        assertEquals(ReaderMode.BALANCED, restored())
        for (mode in ReaderMode.entries) {
            reading.mode(mode)
            assertEquals(mode, reading.mode)
            storage.runAll()
            assertEquals(mode.label, store.getString("reader.mode", null))
            assertEquals(mode, restored())
        }
        reading.mode(ReaderMode.FULL)
        reading.mode(ReaderMode.MINIMAL)
        storage.runAll()
        assertEquals(ReaderMode.MINIMAL, restored())
    }

    @Test
    fun reportFoldingIsAnOptInOnThisPhone() = runTest {
        val storage = NewestFirst()
        val reading = ReadingSettings(backgroundScope, app, storage)
        assertFalse(reading.foldReports)
        reading.foldReports(true)
        storage.runAll()
        val again = ReadingSettings(null, app)
        again.load()
        assertTrue(again.foldReports)
    }

    @Test
    fun choicesAreKeptAndMovesStayInsideTheList() = runTest {
        val storage = NewestFirst()
        val reading = ReadingSettings(backgroundScope, app, storage)
        reading.messages(TextSize.LARGEST)
        reading.code(TextSize.SMALLER)
        reading.font(CodeFont.TYPEWRITER)
        reading.move(Place.AUTOMATIONS, -1)
        reading.move(Place.FORGE, -1)
        reading.show(Place.BOTS, false)
        reading.show(Place.SESSIONS, false)
        reading.show(Place.USAGE, false)
        reading.show(Place.MISSIONS, false)
        assertEquals(
            listOf(Place.SESSIONS, Place.FORGE, Place.AUTOMATIONS),
            reading.places,
        )
        storage.runAll()
        val again = ReadingSettings(null, app)
        runBlocking { again.load() }
        assertEquals(TextSize.LARGEST, again.messages)
        assertEquals(TextSize.SMALLER, again.code)
        assertEquals(CodeFont.TYPEWRITER, again.font)
        assertEquals(reading.places, again.places)
    }

    @Test
    fun theLastOfSeveralQuickChoicesIsTheOneKept() = runTest {
        val storage = NewestFirst()
        val reading = ReadingSettings(backgroundScope, app, storage)
        reading.messages(TextSize.LARGER)
        reading.messages(TextSize.LARGEST)
        reading.move(Place.AUTOMATIONS, -1)
        reading.move(Place.AUTOMATIONS, -1)
        storage.runAll()
        val again = ReadingSettings(null, app)
        runBlocking { again.load() }
        assertEquals(TextSize.LARGEST, again.messages)
        assertEquals(reading.order, again.order)
    }
}

private fun SemanticsNodeInteraction.textLayout(): TextLayoutResult {
    val results = mutableListOf<TextLayoutResult>()
    performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(results)) }
    return results.single()
}

private fun TextLayoutResult.checkMessage(size: TextSize) {
    val words = layoutInput.text.text
    assertEquals(words, 2f * size.scale, layoutInput.density.fontScale, 0.001f)
    assertEquals(words, 16.5.sp, layoutInput.style.fontSize)
    assertFalse(words, hasVisualOverflow)
    assertEquals(words, words.length, getLineEnd(lineCount - 1, visibleEnd = true))
    for (line in 0 until lineCount) assertFalse(words, isLineEllipsized(line))
}

class ReadingShellTest : ShellFixture() {
    @Test
    @Config(qualifiers = "w320dp-h900dp-mdpi", fontScale = 2f)
    fun theOfflineExchangeGrowsAndWrapsWithoutChangingCode() {
        assertTrue(settingsMatches("message preview").any { it.id == "appearance" })
        openSettings("appearance")
        awaitTag("appearance")
        val sample = hasTestTag("message-sample")
        val action =
            hasClickAction() or
                SemanticsMatcher.keyIsDefined(SemanticsActions.OnLongClick) or
                SemanticsMatcher.keyIsDefined(SemanticsActions.CustomActions)
        compose
            .onAllNodes(action and (sample or hasAnyAncestor(sample)), useUnmergedTree = true)
            .assertCountEquals(0)
        val code = tag("code-sample").textLayout()
        val user = tag("message-sample-user")
        val heading = tag("message-sample-heading")
        val reply = tag("message-sample-reply")
        fun measure(size: TextSize): List<Int> {
            tag("message-size-$size").performScrollTo().performClick().assertIsSelected()
            val userBounds = user.getUnclippedBoundsInRoot()
            val titleBounds = heading.getUnclippedBoundsInRoot()
            val replyBounds = reply.getUnclippedBoundsInRoot()
            assertTrue(userBounds.left > titleBounds.left)
            assertTrue(userBounds.bottom < titleBounds.top && titleBounds.bottom < replyBounds.top)
            assertTrue(replyBounds.bottom < tag("code-size-SMALLER").getUnclippedBoundsInRoot().top)
            heading.assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
            assertEquals(FontWeight.Bold, heading.textLayout().layoutInput.style.fontWeight)
            val layouts =
                listOf(user, heading, reply).map { node ->
                    val bounds = node.getUnclippedBoundsInRoot()
                    assertTrue("$bounds", bounds.left >= 0.dp && bounds.right <= 320.dp)
                    node.textLayout().also { it.checkMessage(size) }
                }
            assertTrue(layouts.first().lineCount > 1)
            assertTrue(layouts.last().lineCount > 1)
            val unchanged = tag("code-sample").textLayout()
            assertEquals(code.size, unchanged.size)
            assertEquals(2f, unchanged.layoutInput.density.fontScale, 0.001f)
            assertEquals(code.layoutInput.style.fontFamily, unchanged.layoutInput.style.fontFamily)
            return layouts.map { it.size.height }
        }
        val small = measure(TextSize.SMALLER)
        val large = measure(TextSize.LARGEST)
        for (index in small.indices) assertTrue(large[index] > small[index])
        tag("code-size-LARGEST").performScrollTo().assertIsDisplayed().performClick()
        tag("code-font-TYPEWRITER").performScrollTo().assertIsDisplayed().performClick()
        val changed = tag("code-sample").performScrollTo().textLayout().layoutInput
        assertEquals(CodeFont.TYPEWRITER.family, changed.style.fontFamily)
        assertEquals(code.layoutInput.style.fontSize * 1.3f, changed.style.fontSize)
        assertEquals(2f, changed.density.fontScale, 0.001f)
        for ((index, node) in listOf(user, heading, reply).withIndex()) {
            val result = node.textLayout()
            result.checkMessage(TextSize.LARGEST)
            assertEquals(large[index], result.size.height)
        }
        tag("message-size-SMALLER").performScrollTo().assertIsDisplayed().performClick()
        val kept = tag("code-sample").textLayout().layoutInput
        assertEquals(changed.style.fontSize, kept.style.fontSize)
        assertEquals(changed.style.fontFamily, kept.style.fontFamily)
        assertEquals(2f, kept.density.fontScale, 0.001f)
    }

    @Test
    @Config(qualifiers = "w320dp-h900dp-mdpi", fontScale = 2f)
    fun whatToShowStacksAndExplainsTheSelectedMode() {
        openSettings("appearance")
        awaitTag("appearance")
        compose.onNodeWithText("What to show").performScrollTo().assertIsDisplayed()
        tag("reader-fold-reports").performScrollTo().assertIsOff().performClick().assertIsOn()
        assertTrue(app.reading.foldReports)
        tag("reader-mode-BALANCED").performScrollTo().assertIsSelected()
        val bounds =
            ReaderMode.entries.map { mode ->
                tag("reader-mode-$mode").assertTextEquals(mode.label).getUnclippedBoundsInRoot()
            }
        bounds.zipWithNext().forEach { (above, below) ->
            assertEquals(above.left, below.left)
            assertTrue(above.bottom <= below.top)
        }
        for (mode in ReaderMode.entries) {
            tag("reader-mode-$mode").performScrollTo().performClick().assertIsSelected()
            assertEquals(mode, app.reading.mode)
            compose.onNodeWithText(mode.explanation).performScrollTo().assertIsDisplayed()
        }
    }

    @Test
    @Config(qualifiers = "w320dp-h900dp-mdpi", fontScale = 2f)
    fun largeSizeChoicesFitAndChangeTheSample() {
        openSettings("appearance")
        awaitTag("appearance")
        fun layout(name: String) = tag(name).textLayout()
        val before = layout("code-sample").layoutInput.style.fontSize
        for (kind in listOf("message", "code")) {
            for (size in TextSize.entries) {
                val name = "$kind-size-$size"
                tag(name).performScrollTo().assertTextEquals(size.label)
                val result = layout(name)
                assertEquals(name, 1, result.lineCount)
                assertEquals(name, size.label.length, result.getLineEnd(0, visibleEnd = true))
                assertFalse(name, result.isLineEllipsized(0))
            }
            tag("$kind-size-LARGEST").performClick().assertIsSelected()
        }
        assertEquals(TextSize.LARGEST, app.reading.messages)
        assertEquals(
            before * TextSize.LARGEST.scale,
            layout("code-sample").layoutInput.style.fontSize,
        )
    }

    @Test
    fun hidingAndMovingPlacesChangesTheBar() {
        openSettings("appearance")
        awaitTag("appearance")
        tag("place-SESSIONS").performScrollTo().assertIsOn().assertIsNotEnabled()
        tag("place-FORGE").performScrollTo().performClick()
        assertFalse(Place.FORGE in app.reading.places)
        tag("place-up-USAGE").performScrollTo().performClick()
        assertEquals(
            listOf(
                Place.SESSIONS,
                Place.USAGE,
                Place.BOTS,
                Place.MISSIONS,
                Place.AUTOMATIONS,
            ),
            app.reading.places,
        )
        tag("place-up-FORGE").performScrollTo().assertIsNotEnabled()
        tag("message-size-LARGER").performScrollTo().performClick()
        assertEquals(TextSize.LARGER, app.reading.messages)
        tag("code-font-TYPEWRITER").performScrollTo().performClick()
        assertEquals(CodeFont.TYPEWRITER, app.reading.font)
    }
}

class ReadingTest : ReaderFixture() {
    @Test
    fun anOpenConversationChangesModeEvenWhileOffline() = runTest {
        val machine =
            open(1) {
                publish(
                    "s",
                    update(2, "Looking around"),
                    command(3),
                    command(4),
                    update(5, "Compare the totals").changed { put("kind", "thinking") },
                    update(6, "Found it"),
                )
            }
        settle()
        await(hasText("Found it"))
        text("Looking around").assertIsDisplayed()
        text("Ran 2 commands").assertIsDisplayed()
        machine.drop()
        settle()
        await(hasText("Waiting for connection"))
        compose.runOnIdle { reading.mode(ReaderMode.MINIMAL) }
        await(hasText("Show steps"))
        text("Found it").assertIsDisplayed()
        text("Looking around").assertDoesNotExist()
        text("Ran 2 commands").assertDoesNotExist()
        compose.runOnIdle { reading.mode(ReaderMode.FULL) }
        await(hasText("check 3"))
        text("check 4").assertIsDisplayed()
        text("Looking around").assertIsDisplayed()
        text("Show steps").assertDoesNotExist()
        text("Compare the totals").assertDoesNotExist()
        compose.onNodeWithContentDescription("Thinking").performClick()
        text("Compare the totals").assertIsDisplayed()
        compose.runOnIdle { reading.mode(ReaderMode.BALANCED) }
        await(hasText("Ran 2 commands"))
        text("check 3").assertDoesNotExist()
        assertEquals(1, machine.calls.count { it.method == "timeline.subscribe" })
    }
}

class ReadingConversationTest : ConversationFixture() {
    @Test
    @Config(qualifiers = "w320dp-h900dp-mdpi", fontScale = 2f)
    fun theSameSizesReachSentWordsReplyHeadingsAndProseAndTheMenuStillOpens() = runTest {
        val reading = ReadingSettings()
        around = { content ->
            CompositionLocalProvider(LocalReading provides reading, content = content)
        }
        val answer =
            row(2).changed {
                put("kind", "agent")
                put("author", "Agent")
                put("model", JsonNull)
                put("streaming", false)
                put("text", "# By bike\n\nTake the river path.")
            }
        open(2, { if (it == 2) answer else row(it) }) {
            drop()
            goesBack(
                buildJsonObject {
                    put("edit", true)
                    put("copy", true)
                    put("goBack", "files")
                }
            )
            connect()
        }
        settle()
        await(hasText("By bike"))
        for (size in listOf(TextSize.SMALLER, TextSize.LARGEST)) {
            compose.runOnIdle { reading.messages(size) }
            settle()
            timeline.performScrollToKey("u2")
            text("By bike").assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Heading))
            for (words in listOf("By bike", "Take the river path.")) {
                text(words).textLayout().checkMessage(size)
            }
            timeline.performScrollToKey("u1")
            text("message 1").textLayout().checkMessage(size)
            text("message 1").performTouchInput { longClick() }
            settle()
            compose.onNodeWithTag("message-edit").performScrollTo().assertIsDisplayed()
            val edit = compose.onNodeWithText("Edit and send again", useUnmergedTree = true)
            assertFalse(edit.textLayout().hasVisualOverflow)
            compose.onNodeWithTag("message-copy").performScrollTo().performClick()
            settle()
        }
    }
}
