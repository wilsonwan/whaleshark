package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Intent
import android.os.Build
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.net.URLDecoder
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

class AboutPageTest : ShellFixture() {
    private val clipboard
        get() =
            app.getSystemService(ClipboardManager::class.java)
                .primaryClip
                ?.getItemAt(0)
                ?.text
                ?.toString()

    private fun opened() = shadowOf(app).nextStartedActivity

    private fun text(value: String) = compose.onNodeWithText(value, substring = true)

    private fun press(name: String) {
        tag(name).performScrollTo().performClick()
        compose.waitForIdle()
    }

    private suspend fun TestScope.about(): FakeMachine {
        val fake = FakeMachine(backgroundScope)
        fake.agents =
            Json.parseToJsonElement(
                    """{"agents":[{"id":"fake","name":"Fake agent","state":"ready","version":"2.1","message":"/home/sam/secret","permissionModes":[]}]}"""
                )
                .jsonObject
        fake.connect()
        supply(fake)
        openSavedMachine()
        flush()
        openSettings("about")
        awaitTag("about")
        flush()
        return fake
    }

    private val details =
        "App: ${BuildConfig.VERSION_NAME}\nSystem: Android ${Build.VERSION.RELEASE}\nConnections: 1\n- connection 1: server 1\nAgents:\n- connection 1: Fake agent 2.1"

    @Test
    fun itShowsTheAppTheConnectionsAndTheProject() = runTest {
        about()
        text("Run coding agents on your own computers.").assertExists()
        tag("about-protocol").assertDoesNotExist()
        tag("about-m").performScrollTo()
        compose.onNode(hasText("office") and hasAnyAncestor(hasTestTag("about-m"))).assertExists()
        compose.onNode(hasText("Server 1") and hasAnyAncestor(hasTestTag("about-m"))).assertExists()
        press("about-version")
        tag("about-version").assertTextEquals("Version ${BuildConfig.VERSION_NAME} · Copied")
        assertEquals("Whaleshark ${BuildConfig.VERSION_NAME}", clipboard)
        press("about-source")
        opened().let {
            assertEquals(Intent.ACTION_VIEW, it.action)
            assertEquals(REPOSITORY, it.dataString)
        }
        press("about-guide")
        assertEquals("$REPOSITORY/blob/main/docs/README.md", opened()?.dataString)
        assertControls()
        press("about-licence")
        awaitTag("licence-text")
        tag("licence-text").assertTextContains("MIT License", substring = true)
        systemBack()
        awaitTag("about")
    }

    @Test
    fun theCopiedDetailsCarryNoNameOrAddress() = runTest {
        about()
        press("about-details")
        assertEquals(details, clipboard)
        for (private in listOf("office", "sam", "work.example", "secret", "Demo", "/")) assertFalse(
            private,
            private in clipboard!!,
        )
    }

    @Test
    fun aReportOpensANewIssueWithWhatThePersonWroteAndTheDetails() = runTest {
        about()
        press("about-report")
        awaitTag("report")
        flush()
        press("report-open")
        text("Say what happened.").assertExists()
        assertNull(opened())
        tag("report-happened").performScrollTo().performTextInput("It broke")
        tag("report-expected").performScrollTo().performTextInput("It to work")
        press("report-show")
        text("- connection 1: server 1").assertExists()
        assertControls()
        press("report-copy")
        assertEquals(
            "### What happened\nIt broke\n\n### What you expected\nIt to work\n\n### Details\n```\n$details\n```",
            clipboard,
        )
        press("report-open")
        val link = URLDecoder.decode(opened().dataString, "UTF-8")
        assertEquals("$REPOSITORY/issues/new?title=It broke&body=$clipboard", link)
        text("It is public once you submit it.").assertExists()
        press("report-include")
        tag("report-show").assertDoesNotExist()
        press("report-open")
        assertFalse("### Details" in URLDecoder.decode(opened().dataString, "UTF-8"))
    }

    @Test
    fun whatsNewShowsHostileNotesAsText() {
        val notes =
            "# Fixed\n\n<script>alert(1)</script>\n\n![tracker](https://example.com/a.png)\n\n[here](https://example.com/safe) [bad](javascript:alert(1))\n\nhid\u202Eden"
        val asked = mutableListOf<String>()
        app.notesAnswer = {
            asked += it
            releaseReply(JsonPrimitive(notes))
        }
        openSettings("about")
        awaitTag("about")
        compose.waitForIdle()
        assertEquals(emptyList<String>(), asked)
        press("about-notes")
        compose.waitUntil(10000) {
            compose.onAllNodesWithText("Fixed", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        text("What's new in 1.0.0").assertExists()
        text("<script>alert(1)</script>").assertExists()
        assertNull(opened())
        press("notes-release")
        assertEquals(RELEASE_TAGS + "1.0.0", opened().dataString)
        assertEquals(listOf(RELEASE_BY_TAG + "1.0.0"), asked)
    }

    @Test
    fun aFailureSaysWhatHappenedAndRetryAsksAgain() {
        openSettings("about")
        press("about-notes")
        compose.waitUntil(10000) {
            compose.onAllNodesWithTag("notes-retry").fetchSemanticsNodes().isNotEmpty()
        }
        tag("notes-status").assertTextEquals(NotesFailure.OFFLINE.text)
        assertControls()
        app.notesAnswer = { WebAnswer(404) }
        press("notes-retry")
        compose.waitUntil(10000) {
            compose.onAllNodesWithText(NotesFailure.MISSING.text).fetchSemanticsNodes().isNotEmpty()
        }
        tag("notes-retry").assertDoesNotExist()
        press("notes-release")
        assertEquals(RELEASES, opened().dataString)
    }

    @Test
    fun aDevelopmentBuildSaysThatItHasNoRelease() {
        app.notesVersion = BuildConfig.VERSION_NAME
        app.notesAnswer = { error("Asked") }
        openSettings("about")
        press("about-notes")
        compose.waitUntil(10000) {
            compose
                .onAllNodesWithText(NotesFailure.DEVELOPMENT.text)
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        tag("notes-retry").assertDoesNotExist()
        tag("notes-release").assertTextEquals("Open the releases page")
    }
}
