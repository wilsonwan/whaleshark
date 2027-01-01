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
    private val drafts = Drafts()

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
    fun findsOlderMatchesInTheSelectedFolder() = runTest {
        val newer = (1..50).map { "z$it" }
        val machine =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.project("q", "Other", "/other"),
                    session("a", "Build", true),
                ) + newer.map { session(it, "Build", true).sessionData { put("project", "q") } },
                (newer + "a").associateWith { listOf(said(1, "build")) },
            )
        machine.conversationSearch()
        machine.features += "project-conversation-search"
        machine.connect()
        show("office" to machine)
        compose.onNodeWithTag("project-p").performClick()
        type("build")
        compose.onNodeWithTag("session-a").assertIsDisplayed()
        compose.onNodeWithTag("inside-a").assertIsDisplayed()
    }

    @Test
    fun changingFoldersOnAnOlderServerKeepsTheWordsOnlyRequest() = runTest {
        val machine = fake()
        show("office" to machine)
        type("upload")
        compose.onNodeWithTag("project-p").performClick()
        compose.mainClock.advanceTimeBy(300)
        repeat(3) { settle() }
        compose.onNodeWithTag("inside-open").assertIsDisplayed()
        val requests = machine.params("sessions.search")
        assertEquals(2, requests.size)
        assertFalse(requests[1].containsKey("project"))
    }

    @Test
    fun removesBothMatchesWhenAnotherDeviceDeletesAnArchivedSession() = runTest {
        removesBothMatches { it.call("sessions.delete", buildJsonObject { put("session", "old") }) }
    }

    @Test
    fun removesBothMatchesWhenAnotherDeviceRemovesTheFolder() = runTest {
        removesBothMatches { it.removeFolder() }
    }

    @Test
    fun removesBothMatchesWhenARefreshCoversFolderRemoval() = runTest {
        removesBothMatches {
            it.holdDirectory = true
            it.removeFolder()
            it.directory.refresh()
            it.flushDirectory()
        }
    }

    private suspend fun FakeMachine.removeFolder() {
        call(
            "projects.remove",
            buildJsonObject {
                put("id", "p")
                put("sessions", 2)
            },
        )
    }

    private suspend fun TestScope.removesBothMatches(remove: suspend (FakeMachine) -> Unit) {
        val office = fake()
        show("office" to office)
        type("icons")
        compose.onNodeWithTag("session-old").assertIsDisplayed()
        compose.onNodeWithTag("inside-old").assertIsDisplayed()

        remove(office)
        repeat(3) { settle() }
        compose.onNodeWithTag("session-old").assertDoesNotExist()
        compose.onNodeWithTag("inside-old").assertDoesNotExist()
        assertNull(office.directory.snapshot.value.session("old"))
    }

    @Test
    fun keepsAMatchingTitleWhenAnotherDeviceArchivesIt() = runTest {
        val office = fake()
        show("office" to office)
        type("Release")
        compose.onNodeWithTag("session-open").assertIsDisplayed()
        assertEquals(1, office.params("sessions.archived").size)

        office.archive("open")
        repeat(3) { settle() }
        compose.onNodeWithTag("session-open").assertIsDisplayed()
        assertEquals(2, office.params("sessions.archived").size)
        assertEquals(1, office.params("sessions.search").size)
    }

    @Test
    fun keepsAMatchingTitleWhenARefreshCoversTheArchiveChange() = runTest {
        val office = fake()
        show("office" to office)
        type("Release")
        compose.onNodeWithTag("session-open").assertIsDisplayed()

        office.holdDirectory = true
        office.archive("open")
        office.directory.refresh()
        office.flushDirectory()
        repeat(3) { settle() }
        compose.onNodeWithTag("session-open").assertIsDisplayed()
        assertEquals(2, office.params("sessions.archived").size)
        assertEquals(1, office.params("sessions.search").size)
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
                    drafts = drafts,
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
    fun matchesInConversationsAndArchivedTitlesAlsoShowDrafts() = runTest {
        show("office" to fake())
        type("upload")
        for (id in listOf("open", "old")) drafts[DraftKey("office", id)] = Draft("A private note")
        for (tag in listOf("inside-open", "session-old")) compose
            .onNodeWithTag(tag)
            .assertContentDescriptionContains("Draft", substring = true)
        compose
            .onNodeWithText(
                "Draft · Demo · Why does the upload stop halfway?",
                useUnmergedTree = true,
            )
            .assertIsDisplayed()
        compose.onNodeWithText("A private note", useUnmergedTree = true).assertDoesNotExist()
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
    fun selectingAllSearchesOnlyNewlyIncludedComputers() = runTest {
        val office = fake()
        val attic = fake()
        val archive = office.hold("sessions.archived")
        val conversation = office.hold("sessions.search")
        show("attic" to attic, "office" to office)
        compose.onNodeWithTag("filter-office").performClick()
        type("icons")
        for (method in listOf("sessions.archived", "sessions.search")) {
            assertEquals(1, office.params(method).size)
            assertEquals(0, attic.params(method).size)
        }

        compose.onNodeWithTag("filter-all").performClick()
        compose.mainClock.advanceTimeBy(300)
        repeat(3) { settle() }
        for (method in listOf("sessions.archived", "sessions.search")) {
            assertEquals(1, office.params(method).size)
            assertEquals(1, attic.params(method).size)
        }

        archive.complete(Unit)
        conversation.complete(Unit)
        repeat(3) { settle() }
        assertEquals(2, shown("session-old"))
        assertEquals(2, shown("inside-old"))

        office.call("sessions.delete", buildJsonObject { put("session", "old") })
        repeat(3) { settle() }
        assertEquals(1, shown("session-old"))
        assertEquals(1, shown("inside-old"))
    }

    @Test
    fun filteringOutASlowComputerShowsTheEmptyResultImmediately() = runTest {
        val office = fake()
        val attic = fake()
        attic.hold("sessions.search")
        show("office" to office, "attic" to attic)
        type("garden")
        compose.mainClock.advanceTimeBy(1000)
        settle()
        compose.onNodeWithText("Searching on attic…").assertExists()

        compose.onNodeWithTag("filter-office").performClick()
        settle()
        compose.onNodeWithText("Nothing has “garden” in it with this filter.").assertIsDisplayed()
        compose.onNodeWithTag("search-note").assertDoesNotExist()

        type("orchard")
        assertEquals(
            listOf("garden", "orchard"),
            office.params("sessions.search").map { it.word() },
        )
        assertEquals(listOf("garden"), attic.params("sessions.search").map { it.word() })
        assertEquals(listOf("garden"), attic.params("sessions.archived").map { it.word() })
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
        repeat(18) {
            store.loadOlder()
            testScheduler.runCurrent()
        }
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
    fun retryRestoresTheFailedDestinationAndOffset() = runTest {
        val machine = open(240)
        await(hasText("message 240"))
        machine.failNext("timeline.fetch", "busy", "busy")
        val saved = SessionPlace("s", "u40", 40, 8)
        sessions.place = saved
        repeat(4) { settle() }
        compose.onNodeWithTag("retry-timeline").assertIsEnabled().performClick()
        repeat(12) { settle() }
        assertNull(sessions.place)
        assertEquals(saved, sessions.reading)
    }

    private suspend fun TestScope.failedFollowingPage(): SessionPlace {
        val machine = open(240)
        await(hasText("message 240"))
        val target = machine.hold("timeline.fetch")
        val saved = SessionPlace("s", "u40", 40, 8)
        sessions.place = saved
        repeat(4) { settle() }
        machine.failNext("timeline.fetch", "busy", "busy")
        target.complete(Unit)
        repeat(12) { settle() }
        text("message 40").assertIsDisplayed()
        compose.onNodeWithTag("retry-timeline").assertExists()
        return saved
    }

    @Test fun reconnectResumesAnInterruptedJump() = runTest { interruptedJump(false) }

    @Test fun reconnectResumesAnInterruptedOffset() = runTest { interruptedJump(true) }

    private suspend fun TestScope.interruptedJump(followingPage: Boolean) {
        val machine = open(240)
        await(hasText("message 240"))
        val target = machine.hold("timeline.fetch")
        val held = if (followingPage) machine.hold("timeline.fetch") else target
        val saved = SessionPlace("s", "u40", 40, 8)
        sessions.place = saved
        repeat(4) { settle() }
        if (followingPage) {
            target.complete(Unit)
            repeat(8) { settle() }
            text("message 40").assertIsDisplayed()
        }
        assertTrue(sessions.timeline.value!!.snapshot.value.loadingOlder)
        machine.drop()
        repeat(4) { settle() }
        held.complete(Unit)
        assertEquals(saved, sessions.place)
        machine.connect()
        repeat(12) { settle() }
        assertNull(sessions.place)
        assertEquals(saved, sessions.reading)
    }

    @Test
    fun jumpToLatestClearsTheFailedJump() = runTest {
        val machine = open(240)
        await(hasText("message 240"))
        timeline.performScrollToKey("u205")
        settle()
        machine.failNext("timeline.fetch", "busy", "busy")
        sessions.place = SessionPlace("s", "u40", 40)
        repeat(4) { settle() }
        compose.onNodeWithTag("retry-timeline").assertExists()
        jump().performClick()
        repeat(4) { settle() }
        text("message 240").assertIsDisplayed()
        compose.onNodeWithTag("retry-timeline").assertDoesNotExist()
    }

    @Test
    fun typingAndSendingCancelsAnOutstandingJump() = runTest {
        val machine = open(240)
        await(hasText("message 240"))
        compose.onNodeWithTag("message").performTextInput("New question")
        val target = machine.hold("timeline.fetch")
        sessions.place = SessionPlace("s", "u40", 40)
        repeat(4) { settle() }
        val store = sessions.timeline.value!!
        assertTrue(store.snapshot.value.loadingOlder)
        compose.onNodeWithTag("send").performClick()
        repeat(3) { settle() }
        target.complete(Unit)
        repeat(6) { settle() }
        assertNull(sessions.place)
        assertFalse(store.snapshot.value.detached)
        text("message 240").assertIsDisplayed()
    }

    @Test
    fun jumpToLatestCancelsAnOutstandingJump() = runTest {
        val machine = open(240)
        await(hasText("message 240"))
        timeline.performScrollToKey("u205")
        settle()
        val target = machine.hold("timeline.fetch")
        sessions.place = SessionPlace("s", "u40", 40)
        repeat(4) { settle() }
        val store = sessions.timeline.value!!
        assertTrue(store.snapshot.value.loadingOlder)
        jump().performClick()
        settle()
        target.complete(Unit)
        repeat(12) { settle() }
        assertFalse(store.snapshot.value.detached)
        assertFalse(store.snapshot.value.loadingOlder)
        text("message 240").assertIsDisplayed()
    }

    @Test
    fun jumpToLatestCancelsFailedRestoration() = runTest {
        failedFollowingPage()
        jump().performClick()
        repeat(12) { settle() }
        assertNull(sessions.place)
        text("message 240").assertIsDisplayed()
    }

    @Test
    fun retryRestoresTheOffsetAfterTheFollowingPageFails() = runTest {
        val saved = failedFollowingPage()
        compose.onNodeWithTag("retry-timeline").performClick()
        repeat(12) { settle() }
        assertNull(sessions.place)
        assertEquals(saved, sessions.reading)
    }

    @Test
    fun restoresTheOffsetOfAShortMessageFarBack() = runTest {
        val machine = open(240)
        await(hasText("message 240"))
        val saved = SessionPlace("s", "u40", 40, 8)
        sessions.place = saved
        repeat(12) { settle() }
        assertNull(sessions.place)
        assertEquals(saved, sessions.reading)
        val fetches = machine.params("timeline.fetch")
        assertEquals("41", fetches.first().getValue("before").jsonPrimitive.content)
        assertTrue(fetches.size <= 2)
    }

    @Test
    fun keepsTheReadingPositionWhileWaitingForNewerMessages() = runTest {
        val machine = open(240)
        await(hasText("message 240"))
        val target = machine.hold("timeline.fetch")
        val newer = machine.hold("timeline.fetch")
        sessions.place = SessionPlace("s", "u12", 12)
        repeat(4) { settle() }
        machine.failNext("timeline.fetch", "busy", "busy")
        target.complete(Unit)
        repeat(12) { settle() }
        text("message 12").assertIsDisplayed()
        assertNull(sessions.place)
        assertTrue(sessions.timeline.value!!.snapshot.value.loadingOlder)
        assertNotNull(sessions.reading)
        newer.complete(Unit)
        repeat(4) { settle() }
        assertNotNull(sessions.timeline.value!!.snapshot.value.problem)
        assertNotNull(sessions.reading)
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
    fun aFailedArchiveRefreshKeepsMatchesUntilTheNextAnswer() = runTest {
        val office = fake()
        show("office" to office)
        type("Upload")
        compose.onNodeWithTag("session-old").assertIsDisplayed()

        office.failNext("sessions.archived", "timeout", "Timed out")
        office.archive("open")
        repeat(3) { settle() }
        compose.onNodeWithTag("session-old").assertIsDisplayed()
        compose.onNodeWithText("Could not search everything on office").assertExists()

        office.change(session("old", "Other", archived = true))
        repeat(3) { settle() }
        compose.onNodeWithTag("session-old").assertDoesNotExist()
        compose.onNodeWithTag("search-note").assertDoesNotExist()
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
