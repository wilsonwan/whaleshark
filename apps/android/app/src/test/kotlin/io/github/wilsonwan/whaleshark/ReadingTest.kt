package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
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

class ReadingShellTest : ShellFixture() {
    @Test
    @Config(qualifiers = "w320dp-h900dp-mdpi", fontScale = 2f)
    fun largeSizeChoicesFitAndChangeTheSample() {
        openSettings("appearance")
        awaitTag("appearance")
        fun layout(name: String): TextLayoutResult {
            val results = mutableListOf<TextLayoutResult>()
            tag(name).performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                assertTrue(it(results))
            }
            return results.single()
        }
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
