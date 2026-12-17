package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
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
            listOf(Place.SESSIONS, Place.USAGE, Place.FORGE, Place.BOTS, Place.AUTOMATIONS),
            placesIn(listOf(Place.USAGE, Place.SESSIONS, Place.FORGE, Place.USAGE), emptySet()),
        )
        assertEquals(
            listOf(Place.SESSIONS, Place.BOTS),
            placesIn(
                Place.entries,
                setOf(Place.SESSIONS, Place.FORGE, Place.USAGE, Place.AUTOMATIONS),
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
        val reading = ReadingSettings(backgroundScope, app)
        reading.messages(TextSize.LARGEST)
        reading.code(TextSize.SMALLER)
        reading.font(CodeFont.TYPEWRITER)
        reading.move(Place.AUTOMATIONS, -1)
        reading.move(Place.FORGE, -1)
        reading.show(Place.BOTS, false)
        reading.show(Place.SESSIONS, false)
        assertEquals(
            listOf(Place.SESSIONS, Place.FORGE, Place.AUTOMATIONS, Place.USAGE),
            reading.places,
        )
        val stored = app.getSharedPreferences("reading", 0)
        val deadline = System.currentTimeMillis() + 5000
        while (!stored.contains("hidden") && System.currentTimeMillis() < deadline) Thread.sleep(10)
        val again = ReadingSettings(null, app)
        runBlocking { again.load() }
        assertEquals(TextSize.LARGEST, again.messages)
        assertEquals(TextSize.SMALLER, again.code)
        assertEquals(CodeFont.TYPEWRITER, again.font)
        assertEquals(reading.places, again.places)
    }
}

class ReadingShellTest : ShellFixture() {
    @Test
    fun hidingAndMovingPlacesChangesTheBar() {
        openSettings("appearance")
        awaitTag("appearance")
        tag("place-SESSIONS").performScrollTo().assertIsOn().assertIsNotEnabled()
        tag("place-FORGE").performScrollTo().performClick()
        assertFalse(Place.FORGE in app.reading.places)
        tag("place-up-USAGE").performScrollTo().performClick()
        assertEquals(
            listOf(Place.SESSIONS, Place.USAGE, Place.BOTS, Place.AUTOMATIONS),
            app.reading.places,
        )
        tag("place-up-FORGE").performScrollTo().assertIsNotEnabled()
        tag("message-size-LARGER").performScrollTo().performClick()
        assertEquals(TextSize.LARGER, app.reading.messages)
        tag("code-font-TYPEWRITER").performScrollTo().performClick()
        assertEquals(CodeFont.TYPEWRITER, app.reading.font)
    }
}
