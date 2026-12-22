package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

private class NewestFirst : CoroutineDispatcher() {
    private val waiting = ArrayDeque<Runnable>()

    override fun dispatch(context: CoroutineContext, block: Runnable) = waiting.addLast(block)

    fun runAll() {
        while (waiting.isNotEmpty()) waiting.removeLast().run()
    }
}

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
        val storage = NewestFirst()
        val reading = ReadingSettings(backgroundScope, app, storage)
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
