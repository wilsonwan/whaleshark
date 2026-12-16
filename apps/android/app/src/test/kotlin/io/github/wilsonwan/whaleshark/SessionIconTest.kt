package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

class SessionIconTest : ShellFixture() {
    @Test
    fun aTileKeepsItsColourAndShowsTheFirstLetter() {
        assertEquals(ColorTokens.project3.light, tileColor("api"))
        assertEquals(ColorTokens.project7.light, tileColor("tidepool"))
        assertEquals(ColorTokens.project11.light, tileColor("Ünïcode"))
        val names = listOf("tidepool", "harbor-api", "orchard", "lantern", "field-notes", "kelp")
        assertTrue(names.map(::tileColor).distinct().size > 2)
        assertEquals("T", tileLetter("tidepool"))
        assertEquals("H", tileLetter("  .harbor"))
        assertEquals("É", tileLetter("école"))
    }

    @Test
    fun theSettingChangesTheListAndIsKept() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1", "done")),
            )
        fake.connect()
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        awaitTag("session-s1")
        compose.onNodeWithTag("project-icon", useUnmergedTree = true).assertExists()
        openSettings("appearance")
        tag("session-icon-PROJECT").assertIsSelected()
        tap("session-icon-AGENT")
        compose.waitUntil(10000) { app.sessionIcon.value == SessionIcon.AGENT }
        tap("back")
        tap("back")
        compose.onNodeWithTag("project-icon", useUnmergedTree = true).assertDoesNotExist()
        compose.waitUntil(10000) {
            app.getSharedPreferences("display", 0).getString("session-icon", null) == "AGENT"
        }
    }
}
