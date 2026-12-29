package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.saved.Settings
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class SettingsPathsTest : ComputersFixture() {
    private val children =
        linkedMapOf(
            "dictation" to "Dictation",
            "word-list" to "Word list",
            "read-aloud" to "Read aloud",
            "conversation" to "Voice conversation",
        )

    @Test
    fun speechHasOneRowAndEveryChildReturnsToIt() {
        openSavedMachine()
        val top = settingsMatches("").map { it.id }
        assertTrue("speech" in top)
        assertTrue("diagnostics" in top)
        assertFalse("key" in top)
        assertTrue(children.keys.none { it in top })
        openSettings("speech")
        tag("speech-dictation").assertTextContains("Model on office")
        tag("speech-read-aloud").assertTextContains("Model on office")
        tag("speech-conversation").assertTextContains("Full answers", substring = true)
        for (id in children.keys) {
            tap("speech-$id")
            awaitTag("$id-settings")
            systemBack()
            awaitTag("speech")
        }
        systemBack()
        awaitTag("settings-list")
    }

    @Test
    fun theSessionAndFixedComputersHaveDifferentSummaries() = runTest {
        computers("office" to emptyList(), "studio" to emptyList()) {
            features = features + "dictation"
        }
        app.voice.chooseModel()
        app.shared[Settings.dictationModelComputer] = "studio"
        openSettings("speech")
        settle()
        tag("speech-dictation").assertTextContains("Model on studio")
        tag("speech-word-list").assertTextContains("Personal words on ", substring = true)
        tag("speech-read-aloud").assertTextContains("Model on the session’s computer")
    }

    @Test
    fun choicesChangeTheSummaries() {
        openSavedMachine()
        compose.runOnIdle {
            app.voice.chooseCloud("openai")
            app.voice.chooseFirstPart(true)
            app.readAloudSettings.choose { copy(with = ReadWith.DEVICE) }
        }
        openSettings("speech")
        tag("speech-dictation").assertTextContains("OpenAI through office")
        tag("speech-read-aloud").assertTextContains("This phone’s voice")
        tag("speech-conversation").assertTextContains("First part only", substring = true)
        compose.runOnIdle {
            app.readAloudSettings.choose {
                copy(with = ReadWith.CLOUD, service = "groq", cloudComputer = "gone")
            }
        }
        tag("speech-read-aloud").assertTextContains("Groq through a missing computer")
    }

    @Test
    fun searchGoesDirectlyToThePageAndBackToTheQuery() {
        openSavedMachine()
        tap("side-sheet-open")
        tap("settings-open")
        tap("settings-search-open")
        for ((id, title) in children + ("key" to "Phone key")) {
            tag("settings-search").performTextReplacement(title)
            tap("settings-$id")
            awaitTag(if (id == "key") "qr" else "$id-settings")
            systemBack()
            awaitTag("settings-search")
            tag("settings-search").assertTextContains(title)
        }
    }

    @Test
    fun theManualKeyReturnsToConnections() {
        openSettings("connections")
        tag("connections-key")
            .assertTextContains("This phone's key")
            .assertTextContains("Only for a computer you connect by hand")
            .performScrollTo()
            .performClick()
        awaitTag("qr")
        systemBack()
        awaitTag("connections")
    }

    @Test
    fun diagnosticsReturnsToAbout() {
        openSettings("about")
        tag("about-diagnostics").performScrollTo().performClick()
        awaitTag("diagnostics")
        systemBack()
        awaitTag("about")
    }

    @Test
    fun whyTheAppClosedIsFoundAndReturnsToDiagnostics() {
        closedByItself(app)
        tap("side-sheet-open")
        tap("settings-open")
        tap("settings-search-open")
        for (word in listOf("crash", "closed")) {
            tag("settings-search").performTextReplacement(word)
            tag("settings-diagnostics").assertExists()
        }
        tap("settings-diagnostics")
        tag("diagnostics-closing").performScrollTo().performClick()
        awaitTag("closing")
        tag("closing-problem").performScrollTo().performClick()
        awaitTag("report")
        systemBack()
        awaitTag("closing")
        systemBack()
        awaitTag("diagnostics")
        systemBack()
        awaitTag("settings-search")
    }
}
