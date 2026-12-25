package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.FoundPlace
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import io.github.wilsonwan.whaleshark.watch.sessionData
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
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
                            { _, _, _ -> },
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
        compose.onNodeWithText("Titles").assertIsDisplayed()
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
}
