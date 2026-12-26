package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.FoundPlace
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import io.github.wilsonwan.whaleshark.watch.sessionData
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Test

class WordSearchTest : ConversationFixture() {
    private val opened = mutableListOf<Triple<String, String, FoundPlace?>>()

    private fun said(seq: Int, text: String) = buildJsonObject {
        put("kind", "user")
        put("id", "i$seq")
        put("seq", seq)
        put("rev", seq)
        put("time", seq)
        put("text", text)
    }

    private fun session(id: String, title: String, archived: Boolean = false): JsonObject =
        FakeMachine.session(id).sessionData {
            put("title", title)
            if (archived) put("archivedAt", 5)
        }

    @Test
    fun findsAnArchivedTitleAfterAnEmptyScan() = runTest {
        val machine =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    session("z", "Other", true),
                    session("a", "Needle", true),
                ),
            )
        machine.archiveScan = 1
        machine.connect()
        show("office" to machine)
        type("Needle")
        compose.onNodeWithTag("session-a").assertIsDisplayed()
    }

    @Test
    fun aBranchAndALinkOnAnotherComputerUseTheExistingRequests() = runTest {
        val remote =
            session("remote", "Handle an expired login").sessionData {
                put(
                    "worktree",
                    Json.parseToJsonElement("""{"branch":"fix/cache","state":"ready"}"""),
                )
                put(
                    "search",
                    Json.parseToJsonElement(
                        """{"links":[{"number":142,"title":"Refresh tokens"}]}"""
                    ),
                )
            }
        val machine =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), remote), emptyMap())
        machine.features += "session-search"
        machine.connect()
        show("office" to fake(), "studio" to machine)
        type("cache")
        compose
            .onNodeWithText("fix/cache", substring = true, useUnmergedTree = true)
            .assertIsDisplayed()
        type("#142")
        compose
            .onNodeWithText("#142 Refresh tokens", substring = true, useUnmergedTree = true)
            .assertIsDisplayed()
        assertEquals(2, machine.params("sessions.archived").size)
        assertTrue(machine.params("links.list").isEmpty())
        compose.onNodeWithTag("session-remote").performClick()
        assertEquals("studio", opened.single().first)
    }

    private suspend fun TestScope.fake(searches: Boolean = true) =
        FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    session("open", "Release notes"),
                    session("old", "Upload icons", archived = true),
                ),
                mapOf(
                    "open" to
                        listOf(said(1, "Why does the upload stop halfway?"), said(2, "Go on")),
                    "old" to listOf(said(1, "Draw the icons")),
                ),
            )
            .also {
                if (searches) it.conversationSearch()
                it.connect()
            }

    private fun TestScope.show(vararg machines: Pair<String, FakeMachine>) {
        val all = machines.map { (name, fake) ->
            name to
                MachineSessions(
                    fake,
                    name,
                    backgroundScope,
                    MutableStateFlow(null),
                    StandardTestDispatcher(testScheduler),
                )
        }
        testScheduler.runCurrent()
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme {
                    val sources = all.map { (name, sessions) ->
                        val state by sessions.link.state.collectAsState()
                        val directory by sessions.link.directory.snapshot.collectAsState()
                        HomeSource(
                            name,
                            name,
                            MachineIcon.LAPTOP,
                            state,
                            directory,
                            sessions,
                        )
                    }
                    val sheet = rememberSideSheet()
                    var filter by remember { mutableStateOf(HomeFilter()) }
                    HomePane(
                        Frame(Place.SESSIONS, null, sheet, false) {},
                        sources,
                        filter,
                        rememberHomeView(),
                        null,
                        HomeActions(
                            { connection, session, place ->
                                opened += Triple(connection, session, place)
                            },
                            rowMenu(sources, 60000L) { _, _, _ -> },
                            { filter = it },
                            {},
                            {},
                            null,
                        ),
                        currentTime = { 60000 },
                    )
                }
            }
        }
        settle()
        compose.onNodeWithTag("search").performClick()
        settle()
    }

    private fun TestScope.type(words: String) {
        compose.onNodeWithTag("session-search").performTextReplacement(words)
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(300)
        repeat(3) { settle() }
    }

    private fun shown(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().size

    @Test
    fun findsTitlesThenConversationsAndOpensAtThePlace() = runTest {
        show("office" to fake())
        type("upload")
        compose.onNodeWithText("Sessions").assertIsDisplayed()
        compose.onNodeWithTag("session-old").assertIsDisplayed()
        compose.onNodeWithText("In the conversation").assertIsDisplayed()
        compose
            .onNodeWithText(
                "Demo · Why does the upload stop halfway?",
                useUnmergedTree = true,
            )
            .assertIsDisplayed()
        compose.onNodeWithTag("inside-open").performClick()
        compose.onNodeWithTag("session-old").performClick()
        assertEquals(listOf("open", "old"), opened.map { it.second })
        assertEquals(1L, opened.first().third?.seq)
        assertNull(opened.last().third)
    }

    @Test
    fun aRowSaysTheFoundLineToScreenReaders() = runTest {
        show("office" to fake())
        type("upload")
        compose
            .onNodeWithTag("inside-open")
            .assert(hasContentDescription("Why does the upload stop halfway?", substring = true))
    }

    @Test
    fun asksOnceNobodyTypesAndSaysWhenNothingIsFound() = runTest {
        val fake = fake()
        show("office" to fake)
        for (words in listOf("g", "ga", "gar")) {
            compose.onNodeWithTag("session-search").performTextReplacement(words)
            compose.mainClock.advanceTimeBy(100)
            settle()
        }
        assertEquals(0, fake.params("sessions.search").size)
        compose.onNodeWithText("Nothing has", substring = true).assertDoesNotExist()
        type("garden")
        assertEquals(listOf("garden"), fake.params("sessions.search").map { it.word() })
        compose.onNodeWithText("Nothing has “garden” in it.").assertIsDisplayed()
    }

    private fun JsonObject.word() = getValue("query").toString().trim('"')

    @Test
    fun sendsQuotesUnchangedToEachComputer() = runTest {
        val office = fake()
        val attic = fake()
        show("office" to office, "attic" to attic)
        val words = "\"connection lost\" “timed out”"
        type(words)
        for (computer in listOf(office, attic)) {
            val query = computer.params("sessions.search").single().getValue("query")
            assertEquals(words, query.jsonPrimitive.content)
        }
    }

    @Test
    fun aSlowComputerHoldsUpNoOtherAndIsNamed() = runTest {
        val slow = fake()
        val gate = slow.hold("sessions.search")
        show("office" to fake(), "attic" to slow)
        type("upload")
        assertEquals(1, shown("inside-open"))
        compose.mainClock.advanceTimeBy(1000)
        settle()
        compose.onNodeWithText("Searching on attic…").assertExists()
        gate.complete(Unit)
        repeat(3) { settle() }
        assertEquals(2, shown("inside-open"))
        compose.onNodeWithText("Searching on attic…").assertDoesNotExist()
    }

    @Test
    fun anOlderServerIsAskedForItsTitlesOnly() = runTest {
        val fake = fake(searches = false)
        show("office" to fake)
        type("upload")
        assertEquals(1, shown("session-old"))
        assertEquals(0, fake.params("sessions.search").size)
        compose.onNodeWithTag("search-note").assertDoesNotExist()
    }

    @Test
    fun saysWhatCouldNotBeSearched() = runTest {
        val fake = fake()
        fake.failNext("sessions.search", "failed", "no")
        show("office" to fake)
        type("upload")
        compose.onNodeWithText("Could not search everything on office").assertExists()
        fake.searchComplete = false
        type("icons")
        compose.onNodeWithText("Older conversations on office are still being read").assertExists()
    }

    @Test
    fun aSavedPlacePastTheEndCanStillUseTheLastRow() = runTest {
        open(120)
        await(hasText("message 120"))
        val store = sessions.timeline.value!!
        assertTrue(store.loadPlace(121) { store.snapshot.value })
    }

    @Test fun aSkippedPageStillShowsTheDestination() = runTest { skippedPage(60) }

    @Test fun aSkippedPageReloadsAnEvictedDestination() = runTest { skippedPage(51) }

    private suspend fun TestScope.skippedPage(seq: Long) {
        val machine = open(1050)
        await(hasText("message 1050"))
        val store = sessions.timeline.value!!
        var displayed by mutableStateOf(store.snapshot.value)
        val loaded = async { store.loadPlace(seq) { displayed } }
        testScheduler.runCurrent()
        assertEquals(51L, store.snapshot.value.pageBoundary)
        assertFalse(loaded.isCompleted)
        machine.publish("s", row(1051))
        testScheduler.runCurrent()
        assertEquals(52L, store.snapshot.value.pageBoundary)
        displayed = store.snapshot.value
        settle()
        displayed = store.snapshot.value
        settle()
        assertTrue(loaded.isCompleted)
        assertTrue(loaded.await())
        assertTrue(displayed.items.any { it.seq == seq })
    }

    @Test
    fun anOpenedPlaceBetweenAnEarlyEditAndTheLatestPageShowsTheMessage() = runTest {
        val machine = open(120)
        settle()
        machine.publish("s", row(3, 121))
        settle()
        sessions.place = SessionPlace("s", "u40", 40)
        repeat(12) { settle() }
        text("message 40").assertIsDisplayed()
    }

    @Test
    fun anOpenedPlaceShowsAMessageFarBack() = runTest {
        open(240)
        text("message 240").assertIsDisplayed()
        sessions.place = SessionPlace("s", "u12", 12)
        repeat(12) { settle() }
        text("message 12").assertIsDisplayed()
        text("message 240").assertDoesNotExist()
        assertNull(sessions.place)
        jump().performClick()
        settle()
        text("message 240").assertIsDisplayed()
    }

    @Test
    fun onlyUnfinishedSearchesAreRepeatedWhileOpen() = runTest {
        val office = fake()
        val attic = fake()
        office.searchComplete = false
        show("office" to office, "attic" to attic)
        type("garden")
        val reading = compose.onNodeWithText("Older conversations on office are still being read")
        reading.assertExists()
        compose.onNodeWithTag("inside-old").assertDoesNotExist()
        office.publish("old", said(2, "Draw the garden"))
        office.searchComplete = true
        compose.mainClock.advanceTimeBy(2500)
        repeat(3) { settle() }
        reading.assertDoesNotExist()
        compose.onNodeWithTag("inside-old").assertIsDisplayed()
        office.searchComplete = false
        type("upload")
        type("")
        compose.mainClock.advanceTimeBy(3000)
        repeat(3) { settle() }
        assertEquals(
            listOf("garden", "garden", "upload"),
            office.params("sessions.search").map { it.word() },
        )
        assertEquals(listOf("garden", "upload"), attic.params("sessions.search").map { it.word() })
    }

    @Test
    fun aFailedRefreshKeepsMatchesAndTriesAgain() = runTest {
        val office = fake()
        office.searchComplete = false
        show("office" to office)
        type("upload")
        compose.onNodeWithTag("inside-open").assertIsDisplayed()
        office.failNext("sessions.search", "timeout", "Timed out")
        compose.mainClock.advanceTimeBy(2500)
        repeat(3) { settle() }
        compose.onNodeWithTag("inside-open").assertIsDisplayed()
        office.publish("old", said(2, "Check the upload"))
        office.searchComplete = true
        compose.mainClock.advanceTimeBy(2500)
        repeat(3) { settle() }
        compose.onNodeWithTag("inside-old").assertIsDisplayed()
        compose.onNodeWithTag("search-note").assertDoesNotExist()
    }
}
