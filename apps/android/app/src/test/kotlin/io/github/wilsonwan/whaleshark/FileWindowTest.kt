package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class FileWindowTest : ConversationFixture() {
    @Test
    fun largestNameIsAccessibleAndTheLongLineScrollsWithinTheDrawingLimit() = runTest {
        val name = "🐋".repeat(4096)
        val fake = open(0) { files.list = { files.listing("", listOf(name, "long")) } }
        val files = SessionFiles(sessions, "s")
        files.observe(true, sessions.connection)
        testScheduler.runCurrent()
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent { WhalesharkTheme { FilesScreen(files, "s".repeat(101)) {} } }
        }
        await(hasTestTag("entry-0"))
        text("s".repeat(100)).assertExists()
        compose.onNodeWithTag("entry-0").assertContentDescriptionEquals("$name, 13 B")
        compose.onNodeWithTag("entry-1").assertHeightIsAtLeast(48.dp).performClick()
        settle()
        settle()
        await(hasText("x".repeat(5000) + "… 2092152 more characters"))
        assertEquals(2, fake.params("files.read").size)
        compose.onNodeWithTag("file-lines").performTouchInput { swipeLeft() }
        compose.onAllNodes(hasSetTextAction()).assertCountEquals(0)
    }

    @Test
    fun emptyResultsAndPullToRefresh() = runTest {
        val fake = open(0) { files.list = { files.listing("", emptyList()) } }
        val files = SessionFiles(sessions, "s")
        files.observe(true, sessions.connection)
        testScheduler.runCurrent()
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent { WhalesharkTheme { FilesScreen(files, "Session") {} } }
        }
        await(hasText("This folder is empty."))
        compose.onNodeWithTag("file-entries").performTouchInput { swipeDown() }
        settle()
        assertEquals(2, fake.params("files.list").size)
        fake.foundFiles = buildJsonObject {
            putJsonArray("files") {}
            put("complete", true)
        }
        fake.files.search = {
            buildJsonObject {
                putJsonArray("files") {}
                put("complete", true)
                put("skipped", 0)
            }
        }
        compose.onNodeWithTag("file-query").performTextInput("nothing")
        compose.onNodeWithTag("file-query").performImeAction()
        settle()
        await(hasText("No results"))
    }

    @Test
    fun clippedViewerShowsTheFileSizeAndLimitNotice() = runTest {
        val fake = open(0)
        val data = "a".repeat(1048576)
        fake.files.read = { params ->
            val start = params["offset"]?.toString()?.toLong() ?: 0L
            fake.files.page(data, start, start + 1048576, size = 5242880)
        }
        val files = SessionFiles(sessions, "s")
        files.observe(true, sessions.connection)
        files.open("long", 2)
        testScheduler.runCurrent()
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent { WhalesharkTheme { FilesScreen(files, "Session") {} } }
        }
        text("The rest of this file (5 MB) is not shown on the phone.").assertIsDisplayed()
        text("This line is beyond what can be shown on the phone.").assertIsDisplayed()
    }
}
