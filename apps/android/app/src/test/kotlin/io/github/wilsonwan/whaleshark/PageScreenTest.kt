package io.github.wilsonwan.whaleshark

import android.view.View
import android.view.ViewGroup
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.Turn
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

private val hint =
    hasText(
        "This page uses scripts, which do not run on the phone. Parts of it may be missing. Open it in the desktop app to see all of it."
    )

internal fun View.webViews(): List<WebView> =
    when (this) {
        is WebView -> listOf(this)
        is ViewGroup -> (0 until childCount).flatMap { getChildAt(it).webViews() }
        else -> emptyList()
    }

class PageScreenTest : ConversationFixture() {
    @Before fun install() = provider()

    private fun tag(id: String) = compose.onNodeWithTag(id)

    private fun view(): WebView {
        await(hasTestTag("page-content"))
        return compose.runOnIdle { compose.activity.window.decorView.webViews().single() }
    }

    private fun WebView.body() = request()!!.data.readBytes().decodeToString()

    private suspend fun TestScope.start(
        html: String = "one",
        title: String = "Chart",
    ): FakeMachine {
        val fake = open(0) { showPage("s", "chart", title, html) }
        await(hasTestTag("open-page-chart"))
        return fake
    }

    private fun TestScope.tap(id: String) {
        tag(id).performClick()
        settle()
    }

    @Test
    fun cardLoadingReloadBackAndRemoval() = runTest {
        val fake = start(title = "A\u202eB")
        val store = sessions.timeline.value
        val gate = fake.hold("pages.read")
        compose.onNodeWithContentDescription("Page from Fake agent").assertIsDisplayed()
        compose.onNodeWithContentDescription("Open page Ahidden character U+202EB").performClick()
        settle()
        tag("page-loading").assertIsDisplayed()
        assertEquals(
            "chart",
            fake.params("pages.read").single().getValue("page").jsonPrimitive.content,
        )
        gate.complete(Unit)
        settle()
        val first = view()
        assertEquals("one", first.body())
        compose.onNode(hint).assertDoesNotExist()
        tap("page-reload")
        val second = view()
        assertTrue(shadowOf(first).wasDestroyCalled())
        assertNotEquals(shadowOf(first).lastLoadedUrl, shadowOf(second).lastLoadedUrl)
        assertSame(store, sessions.timeline.value)
        tap("page-back")
        assertTrue(shadowOf(second).wasDestroyCalled())
        await(hasTestTag("open-page-chart"))
        assertEquals(1, fake.params("timeline.subscribe").size)
        fake.showPage("s", "chart", "Gone", null)
        settle()
        await(hasText("This page was removed to make room."))
        tag("open-page-chart").assertDoesNotExist()
    }

    @Test
    fun menuReadsPastTheLoadedHistoryAndResetsTheHint() = runTest {
        val fake =
            open(0) {
                showPage("s", "old", "Before history", "<SCRIPT")
                showPage("s", "gone", "Gone", null)
                for (i in 3..60) publish("s", row(i))
                showPage("s", "chart", "Now", "<script")
            }
        await(hasTestTag("open-page-chart"))
        tap("open-page-chart")
        assertEquals("<script", view().body())
        compose.onNode(hint).assertIsDisplayed()
        tap("close-hint")
        compose.onNode(hint).assertDoesNotExist()
        assertTrue(sessions.timeline.value!!.snapshot.value.older)
        val late = fake.hold("pages.read")
        tap("page-reload")
        tap("pages")
        tag("page-gone").assertIsNotEnabled()
        tap("page-old")
        late.complete(Unit)
        settle()
        assertEquals("<SCRIPT", view().body())
        compose.onNode(hint).assertIsDisplayed()
        text("Before history").assertIsDisplayed()
        assertEquals(1, fake.params("timeline.subscribe").size)
        assertEquals(1, fake.params("pages.list").size)
        fake.publish("s", *(62..1062).map { row(it) }.toTypedArray())
        settle()
        fake.showPage("s", "old", "Before history", null)
        settle()
        text(PAGE_REMOVED).assertIsDisplayed()
    }

    @Test
    fun newerRevisionReplacesEqualSizeThenRemovalAndRestorationWinOverLateReads() = runTest {
        val fake = start()
        tap("open-page-chart")
        val first = view()
        fake.showPage("s", "chart", "Chart", "two")
        settle()
        assertTrue(shadowOf(first).wasDestroyCalled())
        assertEquals("two", view().body())
        val late = fake.hold("pages.read")
        tap("page-reload")
        fake.showPage("s", "chart", "Chart", null)
        settle()
        text(PAGE_REMOVED).assertIsDisplayed()
        fake.showPage("s", "chart", "Restored", "three")
        settle()
        late.complete(Unit)
        settle()
        text("Restored").assertIsDisplayed()
        assertEquals("three", view().body())
    }

    @Test
    fun pageFollowsRevisionsWhileOlderHistoryKeepsItsPlace() = runTest {
        val fake =
            open(0) {
                showPage("s", "chart", "Chart", "one")
                publish("s", *(2..1011).map { row(it) }.toTypedArray())
            }
        await(hasText("message 1011"))
        val store = sessions.timeline.value!!
        repeat(20) {
            store.loadOlder()
            testScheduler.runCurrent()
        }
        assertTrue(store.snapshot.value.detached)
        assertEquals(1, fake.params("timeline.unsubscribe").size)
        await(hasContentDescription("Jump to latest"))
        timeline.performScrollToKey("item-1")
        tap("open-page-chart")
        val first = view()
        assertEquals("one", first.body())
        fake.showPage("s", "chart", "Chart", "two")
        settle()
        assertEquals(2, fake.params("pages.read").size)
        assertTrue(shadowOf(first).wasDestroyCalled())
        val second = view()
        assertEquals("two", second.body())
        fake.showPage("s", "chart", "Chart", null)
        settle()
        assertTrue(shadowOf(second).wasDestroyCalled())
        text(PAGE_REMOVED).assertIsDisplayed()
        val subscriptions = fake.params("timeline.subscribe")
        assertEquals(2, subscriptions.size)
        val cursor = subscriptions.last().getValue("cursor").jsonObject
        assertEquals(1011L, cursor.getValue("seq").jsonPrimitive.long)
        tap("page-back")
        assertSame(store, sessions.timeline.value)
        assertTrue(store.snapshot.value.detached)
        assertEquals((1L..1000L).toList(), store.snapshot.value.items.map { it.seq })
        assertEquals(2, fake.params("timeline.unsubscribe").size)
        await(hasContentDescription("Jump to latest"))
        timeline.performScrollToKey("item-1")
        await(hasText(PAGE_REMOVED))
        tag("open-page-chart").assertDoesNotExist()
    }

    @Test
    fun restoredMenuEntryOpensBeforeTimelineReconnectFinishes() = runTest {
        val fake =
            open(0) {
                showPage("s", "old", "Former", null)
                showPage("s", "chart", "Chart", "one")
            }
        await(hasTestTag("open-page-chart"))
        tap("open-page-chart")
        fake.drop()
        settle()
        fake.showPage("s", "old", "Restored", "two")
        val timelineReply = fake.hold("timeline.subscribe")
        fake.connect()
        settle()
        tap("pages")
        tag("page-old").assertIsEnabled()
        val read = fake.hold("pages.read")
        tap("page-old")
        text("Restored").assertIsDisplayed()
        tag("page-loading").assertIsDisplayed()
        read.complete(Unit)
        settle()
        assertEquals("two", view().body())
        timelineReply.complete(Unit)
        settle()
        text("Restored").assertIsDisplayed()
    }

    @Test
    fun readForAnotherPageDoesNotReplaceTheRequestedPage() = runTest {
        val fake = start()
        fake.showPage("s", "other", "Other", "two")
        settle()
        fake.nextPageRead = "other"
        tap("open-page-chart")
        text("The server returned a different page.").assertIsDisplayed()
        tag("page-content").assertDoesNotExist()
        text("Chart").assertIsDisplayed()
        tap("page-retry")
        assertEquals("one", view().body())
    }

    @Test
    fun lateListsAreDiscardedAfterReopeningOrReconnecting() = runTest {
        val fake = start()
        tap("open-page-chart")
        for (reconnect in listOf(false, true)) {
            val viewer = sessions.page!!
            val connection = sessions.connection!!
            val gate = fake.hold("pages.list")
            val result = async { viewer.pages(connection) }
            testScheduler.runCurrent()
            if (reconnect) {
                fake.drop()
                fake.connect()
                settle()
                assertSame(viewer, sessions.page)
            } else {
                tap("page-back")
                await(hasTestTag("open-page-chart"))
                tap("open-page-chart")
                assertSame(connection, sessions.connection)
            }
            gate.complete(Unit)
            assertNull(result.await())
        }
    }

    @Test
    fun lateMenuCannotReplaceTheListForANewerRevision() = runTest {
        val fake = start()
        tap("open-page-chart")
        val late = fake.hold("pages.list")
        tap("pages")
        text("Loading…").assertIsDisplayed()
        fake.showPage("s", "other", "New entry", "two")
        settle()
        tag("page-other").assertIsEnabled()
        late.complete(Unit)
        settle()
        assertEquals(2, fake.params("pages.list").size)
        tap("page-other")
        assertEquals("two", view().body())
    }

    @Test
    fun failuresRetryAndAnOldProviderNeverGetsContent() = runTest {
        val fake = start()
        fake.failNext("pages.read", "unknown_method", "old")
        tap("open-page-chart")
        text("Update the server to show pages.").assertIsDisplayed()
        fake.failNext("pages.read", "page_removed", "lost")
        tap("page-reload")
        text(PAGE_REMOVED).assertIsDisplayed()
        fake.failNext("pages.read", "internal", "Could not read")
        tap("page-reload")
        text("Could not read").assertIsDisplayed()
        provider("151.0")
        tap("page-retry")
        await(hasText("Update Android System WebView to see this page."))
        assertTrue(compose.activity.window.decorView.webViews().isEmpty())
        tap("page-back")
        await(hasTestTag("open-page-chart"))
    }

    @Test
    fun backgroundCutoffReleasesTheViewWithoutAnotherComposeFrame() = runTest {
        val fake = start()
        tap("open-page-chart")
        val shown = view()
        backgroundScope.launch {
            delay(30_000)
            fake.drop()
        }
        delay(29_999)
        assertFalse(shadowOf(shown).wasDestroyCalled())
        delay(1)
        testScheduler.runCurrent()
        assertTrue(shadowOf(shown).wasDestroyCalled())
        assertSame(PageState.Offline, sessions.page?.state)
    }

    @Test
    fun oldListsReadsAndPendingResponsesCannotCrossConnectionsOrSessions() = runTest {
        val fake = start()
        tap("open-page-chart")
        val first = view()
        fake.drop()
        assertEquals(403, first.request()!!.statusCode)
        testScheduler.runCurrent()
        assertTrue(shadowOf(first).wasDestroyCalled())
        settle()
        text("Offline").assertIsDisplayed()
        val late = fake.hold("pages.read")
        fake.connect()
        settle()
        val list = fake.hold("pages.list")
        tap("pages")
        fake.drop()
        fake.showPage("s", "chart", "Fresh", "fresh")
        fake.connect()
        settle()
        late.complete(Unit)
        list.complete(Unit)
        settle()
        tag("page-chart").assertDoesNotExist()
        assertEquals("fresh", view().body())
        val pending = fake.hold("pages.read")
        tap("page-reload")
        sessions.selected.value = null
        settle()
        pending.complete(Unit)
        settle()
        assertNull(sessions.page)
        tag("page-screen").assertDoesNotExist()
    }

    @Test
    fun onlyMainFrameDeparturesAndRendererLossStopThePageUntilReload() = runTest {
        val fake = start()
        tap("open-page-chart")
        val other = Resource("https://other.invalid")
        val resource = Resource("https://other.invalid", false)
        val error = WebResourceResponse("text/plain", "utf-8", null)
        for (kind in listOf("error", "http", "crash")) {
            val old = view()
            val client = shadowOf(old).webViewClient
            compose.runOnIdle {
                client.onReceivedError(old, resource, null)
                client.onReceivedHttpError(old, resource, error)
                client.onReceivedError(old, Resource(shadowOf(old).lastLoadedUrl), null)
                client.onReceivedHttpError(old, Resource(shadowOf(old).lastLoadedUrl), error)
                assertFalse(shadowOf(old).wasDestroyCalled())
                when (kind) {
                    "error" -> client.onReceivedError(old, other, null)
                    "http" -> client.onReceivedHttpError(old, other, error)
                    else -> assertTrue(client.onRenderProcessGone(old, null))
                }
                assertTrue(shadowOf(old).wasDestroyCalled())
                assertNull(old.parent)
            }
            val count = fake.params("pages.read").size
            fake.showPage("s", "chart", "Chart", null)
            settle()
            fake.showPage("s", "chart", "Chart", kind)
            settle()
            fake.drop()
            settle()
            fake.connect()
            settle()
            assertEquals(count, fake.params("pages.read").size)
            text(
                    if (kind == "crash") "This page stopped."
                    else "This page tried to open another address and was stopped."
                )
                .assertIsDisplayed()
            tap("page-reload")
            compose.runOnIdle { assertTrue(client.onRenderProcessGone(old, null)) }
            assertEquals(kind, view().body())
        }
    }

    @Test
    fun rotationKeepsThePageInMemoryAndWideSelectionLeavesIt() = runTest {
        val app = compose.activity.application as ScriptedApp
        await(hasTestTag("add"))
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s"),
                    FakeMachine.session("other"),
                ),
            )
        fake.connect()
        fake.showPage("s", "chart", "Chart", "cached")
        app.sessions = { _, project ->
            MachineSessions(
                    fake,
                    "test",
                    backgroundScope,
                    project,
                    StandardTestDispatcher(testScheduler),
                )
                .also { sessions = it }
        }
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        app.shell.load()
        await(hasTestTag("filter"))
        tap("session-s")
        await(hasTestTag("open-page-chart"))
        tap("open-page-chart")
        val before = view()
        assertEquals("cached", before.body())
        RuntimeEnvironment.setQualifiers("w840dp-h900dp")
        compose.activityRule.scenario.recreate()
        settle()
        val after = view()
        assertTrue(shadowOf(before).wasDestroyCalled())
        assertEquals("cached", after.body())
        assertEquals(1, fake.params("pages.read").size)
        assertEquals(1, fake.params("timeline.subscribe").size)
        tag("session-s").assertIsSelected()
        fake.play("s", Turn.REPLY)
        settle()
        tap("session-s")
        assertTrue(fake.params("sessions.markRead").isEmpty())
        assertSame(after, view())
        tap("session-other")
        assertTrue(shadowOf(after).wasDestroyCalled())
        assertNull(sessions.page)
        compose.awaitNodes(hasTestTag("page-screen"), 0)
    }
}
