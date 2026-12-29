package io.github.wilsonwan.whaleshark

import android.webkit.WebView
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.protocol.FILE_VIEWS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val LEFT_OUT = "Scripts and linked files are left out."

@Config(shadows = [PageCalls::class])
class HtmlPageTest : ShellFixture() {
    private val files = mutableMapOf("report.html" to "<h1>Tides</h1>", "Old.HTM" to "<p>Old</p>")
    private var version = "one"

    @Before
    fun page() {
        provider()
        PageCalls.reset()
    }

    private fun TestScope.settle() {
        repeat(3) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }
        compose.waitForIdle()
    }

    private suspend fun TestScope.open(): FakeMachine {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf(FILE_VIEWS)
        fake.files.list = { fake.files.listing("", files.keys.toList()) }
        fake.files.read = {
            val text = files.getValue(it.getValue("path").jsonPrimitive.content)
            fake.files.page(text, version = version, size = text.length.toLong())
        }
        openList(fake)
        tap("session-s1")
        settle()
        tap("menu-New session")
        tap("session-files")
        settle()
        compose.awaitNodes(hasTestTag("entry-0"))
        return fake
    }

    private fun TestScope.enter(entry: Int = 0) {
        tap("entry-$entry")
        settle()
    }

    private fun view() = compose.activity.window.decorView.webViews().single()

    private fun WebView.html() = request()!!.data.readBytes().decodeToString()

    private fun WebView.gone() = shadowOf(this).wasDestroyCalled()

    private fun TestScope.leaveAndReturn() {
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        testScheduler.runCurrent()
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
    }

    @Test
    fun aPageShowsFirstAndRawIsKeptForThisKind() = runTest {
        open()
        enter()
        val first = view()
        assertEquals("<h1>Tides</h1>", first.html())
        assertFalse(first.settings.javaScriptEnabled)
        tag("file-page").assertContentDescriptionEquals("Page report.html").assertIsDisplayed()
        tag("page-left-out").assertDoesNotExist()
        tag("line-1").assertDoesNotExist()
        tag("page-loading").assertDoesNotExist()
        assertEquals(compose.activity.window.decorView.width, first.width)
        tap("file-raw")
        settle()
        assertTrue(first.gone())
        tag("line-1").assertExists()
        tap("back")
        enter(1)
        tag("file-raw").assertIsSelected()
        tap("file-shown")
        settle()
        val second = view()
        assertEquals("<p>Old</p>", second.html())
        tap("back")
        settle()
        assertTrue(second.gone())
    }

    @Test
    fun aLineSaysThatScriptsAndLinkedFilesAreLeftOut() = runTest {
        files["report.html"] = "\uFEFF<script src=a.js></script><p>Tides"
        open()
        enter()
        compose.onNodeWithText(LEFT_OUT).assertExists()
        assertEquals("<script src=a.js></script><p>Tides", view().html())
    }

    @Test
    fun aPageDoesNotWaitForThatLine() = runTest {
        files["report.html"] = "<script src=a.js></script><p>Tides"
        open()
        tap("entry-0")
        PageCalls.loaded.clear()
        repeat(9) {
            compose.waitForIdle()
            if (PageCalls.loaded.isEmpty()) testScheduler.runCurrent()
        }
        tag("file-page").assertExists()
        tag("page-left-out").assertDoesNotExist()
        settle()
        tag("page-left-out").assertExists()
        assertEquals(1, PageCalls.loaded.size)
    }

    @Test
    fun aLoadingPageShowsNeitherItsTextNorABlankSheet() = runTest {
        PageCalls.finishes = false
        open()
        enter()
        tag("page-loading").assertExists()
        tag("line-1").assertDoesNotExist()
    }

    @Test
    fun aLargePageHasLinesAndNoChoice() = runTest {
        val limit = 4L * 1024 * 1024
        val fake = open()
        var size = limit + 1
        fake.files.read = { fake.files.page("<p>", size = size) }
        enter()
        tag("file-shown").assertDoesNotExist()
        tag("line-1").assertExists()
        tap("back")
        size = limit
        enter()
        tag("file-shown").assertIsSelected()
    }

    @Test
    fun aFoundLineOpensRawForThisVisitAlone() = runTest {
        val fake = open()
        fake.files.search = { fake.files.matches("report.html", line = 1) }
        tag("file-query").performTextInput("Tides")
        tag("file-query").performImeAction()
        settle()
        tap("match-0-0")
        settle()
        tag("file-raw").assertIsSelected()
        tag("line-1").assertExists()
        tap("back")
        tap("back")
        settle()
        enter()
        tag("file-shown").assertIsSelected()
    }

    @Test
    fun aChangedPageIsDrawnAgainButRawAsksFirst() = runTest {
        open()
        enter()
        val first = view()
        files["report.html"] = "<h1>New tides</h1>"
        version = "two"
        leaveAndReturn()
        compose.onNodeWithText("This file changed on disk.").assertDoesNotExist()
        assertEquals("<h1>New tides</h1>", view().html())
        assertTrue(first.gone())
        tag("file-shown").assertIsSelected()
        tap("file-raw")
        version = "three"
        leaveAndReturn()
        compose.onNodeWithText("This file changed on disk.").assertExists()
        compose.onNodeWithText("<h1>New tides</h1>", substring = true).assertExists()
    }

    @Test
    fun aChangedPageThatIsGoneSaysSo() = runTest {
        val fake = open()
        enter()
        version = "two"
        val read = fake.files.read
        var calls = 0
        fake.files.read = {
            if (calls++ == 0)
                fake.failNext("files.read", "not_found", "The file is not there any more")
            read(it)
        }
        leaveAndReturn()
        compose.onNodeWithText("The file is not there any more").assertExists()
        tag("file-page").assertDoesNotExist()
        tag("line-1").assertDoesNotExist()
        tap("files-retry")
        settle()
        tag("file-page").assertExists()
    }

    @Test
    fun anOldWebViewSaysToUpdateItAndRawStillWorks() = runTest {
        provider("151.0")
        open()
        enter()
        compose.onNodeWithText("Update Android System WebView to see this page.").assertExists()
        tag("page-retry").assertDoesNotExist()
        tap("file-raw")
        settle()
        tag("line-1").assertExists()
    }

    @Test
    fun aPageThatStopsCanBeTriedAgain() = runTest {
        open()
        enter()
        val first = view()
        compose.runOnUiThread { shadowOf(first).webViewClient.onRenderProcessGone(first, null) }
        settle()
        compose.onNodeWithText("This page could not be shown.").assertExists()
        assertTrue(first.gone())
        tag("file-raw").assertExists()
        tap("page-retry")
        settle()
        assertEquals("<h1>Tides</h1>", view().html())
        compose.onNodeWithText("This page could not be shown.").assertDoesNotExist()
    }

    @Test
    fun aPageThatAndroidEndsUnseenIsDrawnAgainOnReturn() = runTest {
        open()
        enter()
        val first = view()
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.activityRule.scenario.onActivity {
            shadowOf(first).webViewClient.onRenderProcessGone(first, null)
        }
        assertEquals(1, PageCalls.loaded.size)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
        compose.onNodeWithText("This page could not be shown.").assertDoesNotExist()
        assertEquals("<h1>Tides</h1>", view().html())
    }

    @Test
    fun rotationKeepsThePageAndClosingFilesEndsIt() = runTest {
        open()
        enter()
        val first = view()
        compose.activityRule.scenario.recreate()
        awaitTag("file-title")
        settle()
        assertTrue(first.gone())
        val second = view()
        assertEquals("<h1>Tides</h1>", second.html())
        tag("file-shown").assertIsSelected()
        tap("back")
        tap("back")
        settle()
        assertTrue(second.gone())
    }

    @Test
    fun anOlderServerShowsLines() = runTest {
        val fake = open()
        fake.drop()
        fake.features = emptyList()
        fake.connect()
        settle()
        enter()
        tag("file-shown").assertDoesNotExist()
        tag("line-1").assertExists()
    }
}
