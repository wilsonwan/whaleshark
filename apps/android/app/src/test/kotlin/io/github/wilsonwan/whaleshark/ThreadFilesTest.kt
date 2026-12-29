package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import java.time.LocalDate
import java.time.ZoneOffset
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

/** The files that threads made: where they stand in the chat, and what a press on one shows. */
class ThreadFilesTest : ProjectChatFixture() {
    private val firstRun = appRun

    @After
    fun sameRun() {
        appRun = firstRun
    }

    private fun item(content: ItemContent): (Int) -> TimelineItem = {
        TimelineItem("i$it", it.toLong(), it.toLong(), 1_000L * it, content, 0)
    }

    private val asks = item(ItemContent.User("Ask", startsTurn = true))
    private val steers = item(ItemContent.User("Also"))
    private val works =
        item(
            ItemContent.ToolRun(
                Tool.Command("true", ToolOutput(null, false), 0),
                ToolStatus.DONE,
                1,
            )
        )
    private val starts =
        item(ItemContent.Threads(STARTED, listOf(ThreadMention("New", null, "New"))))

    private fun says(text: String) = item(ItemContent.Agent("Agent", null, text, false))

    private fun ends(outcome: TurnOutcome) = item(ItemContent.TurnEnd(outcome, null))

    /** A file as `thread/path`, with `~` before one that was only changed. */
    private fun fileOf(name: String): NewsFile {
        val (thread, path) = name.removePrefix("~").split('/')
        val change = if (name.startsWith('~')) ChangeKind.MODIFIED else ChangeKind.ADDED
        return NewsFile(thread, thread, path, change, 1, null)
    }

    private fun tells(vararg files: String, more: Long = 0) =
        item(
            ItemContent.User(
                "News",
                startsTurn = true,
                news =
                    MissionNews(
                        1,
                        0,
                        0,
                        listOf("A", "B").map { ThreadMention(it, it, "Thread $it") },
                        files.map(::fileOf),
                        more,
                    ),
            )
        )

    private fun List<ConversationRow>.words() = mapNotNull { row ->
        val made = row.made
        when {
            made != null ->
                made.files.joinToString(
                    " ",
                    "{",
                    if (made.more > 0) " +${made.more}}" else "}",
                ) { (file, title) ->
                    val mark = if (file.change == ChangeKind.ADDED) "" else "~"
                    "$mark${title.removePrefix("Thread ")}/${file.path}"
                }
            row.part == RowPart.CARD -> "(card)"
            row.part == RowPart.SUGGESTED -> "(suggested)"
            row.isSentence -> row.markdown?.text ?: (row.item.content as ItemContent.Agent).text
            else -> null
        }
    }

    private val view = ChatView(LocalDate.of(1970, 1, 1), ZoneOffset.UTC)

    private fun chat(items: List<TimelineItem>, made: Map<String, MadeFiles>) =
        conversationRows(items).asChat(view, emptySet()).withMade(made, emptySet())

    private fun assertChat(
        vararg makes: (Int) -> TimelineItem,
        rows: List<String>,
        runs: Boolean = false,
        newer: Boolean = false,
        boundary: Long? = null,
    ) {
        val items = makes.mapIndexed { index, make -> make(index + 1) }
        val snapshot =
            TimelineSnapshot(
                items = items,
                pageBoundary = boundary,
                detached = newer,
            )
        assertEquals(rows, chat(items, MadeReader().read(snapshot, runs)).words())
    }

    @Test
    fun filesStandUnderTheMessageAboutTheThreads() {
        val told = tells("A/a", "B/b", more = 5)
        val rows = listOf("On it.", "Done.", "{A/a B/b +5}")
        assertChat(asks, says("On it."), told, works, says("Done."), rows = rows)
        assertChat(asks, says("On it."), told, says("Done."), starts, rows = rows)
        assertChat(tells(), says("Done."), rows = listOf("Done."))
    }

    @Test
    fun onlyATurnThatIsOverShowsItsFiles() {
        val done = listOf("Done.", "{A/a}")
        assertChat(tells("A/a"), says("Done."), rows = listOf("Done."), runs = true)
        assertChat(tells("A/a"), says("Done."), rows = listOf("Done."), newer = true)
        assertChat(tells("A/a"), says("Done."), asks, rows = done, runs = true)
    }

    @Test
    fun theLastMessageOfTheTurnHasTheFiles() {
        val rows = listOf("One.", "Two.", "{A/a}")
        assertChat(tells("A/a"), says("One."), works, says("Two."), works, rows = rows)
        assertChat(tells("A/a"), says("One."), steers, says("Two."), rows = rows)
    }

    @Test
    fun aTurnWithoutWordsLeavesItsFilesToTheNextNews() {
        val both = listOf("Both.", "{A/a B/b +5}")
        assertChat(tells("A/a", more = 2), works, rows = emptyList())
        assertChat(
            tells("A/a", more = 2),
            works,
            tells("B/b", more = 3),
            says("Both."),
            rows = both,
        )
        for (outcome in
            listOf(TurnOutcome.FAILED, TurnOutcome.STOPPED, TurnOutcome.INTERRUPTED)) assertChat(
            tells("A/a", more = 2),
            says("I look."),
            ends(outcome),
            asks,
            says("An answer."),
            tells("A/a", "B/b", more = 2),
            says("Both."),
            rows = listOf("I look.", "An answer.", "Both.", "{A/a B/b +2}"),
        )
    }

    @Test
    fun aFileStandsOnceInEachMessageAndAnAnswerHasNone() {
        assertChat(
            tells("A/a", "A/b"),
            works,
            tells("~A/a"),
            says("Done."),
            asks,
            says("Yes."),
            tells("~A/a"),
            says("Blue."),
            rows = listOf("Done.", "{~A/a A/b}", "Yes.", "Blue.", "{~A/a}"),
        )
    }

    @Test
    fun whatIsNotNextToTheNewsHasNoFiles() {
        assertChat(works, says("Done."), rows = listOf("Done."))
        val apart = arrayOf(tells("A/a"), works, says("Else."), tells("B/b"), says("Done."))
        val rows = listOf("Else.", "Done.", "{B/b}")
        assertChat(*apart, rows = rows, boundary = 3)
    }

    @Test
    fun filesThatShowStayWhileTheNextTurnBegins() {
        val items = listOf(tells("A/a")(1), says("Done.")(2))
        val reader = MadeReader()
        val before = reader.read(TimelineSnapshot(items = items), runs = false)
        assertEquals(setOf("i2"), before.keys)
        assertEquals(before, reader.read(TimelineSnapshot(items = items), runs = true))
        val next = TimelineSnapshot(items = items + asks(3) + says("Well.")(4))
        assertEquals(before, reader.read(next, runs = true))
    }

    @Test
    fun aQuestionStandsBelowTheFilesOfItsNews() {
        val items = listOf(tells("A/a")(1), says("Done.")(2), asks(3), says("Yes.")(4))
        val made = MadeReader().read(TimelineSnapshot(items = items), runs = false)
        val all = conversationRows(items)
        val rows = chat(items, made)
        for (card in
            listOf(
                CardPlace("asked", 900, "A"),
                CardPlace("asked", 2_500, "Other"),
                CardPlace("asked", 2_000, ask = true),
            )) assertEquals(
            listOf("Done.", "{A/a}", "(card)", "Yes."),
            rows.withCards(listOf(card), all, view).words(),
        )
    }

    @Test
    fun suggestionsStandBetweenTheFilesOfTheirMessageAndAQuestion() {
        val suggests =
            item(ItemContent.Threads(SUGGESTED_ACT, listOf(ThreadMention("New", null, "New"))))
        for (order in listOf(listOf(says("Done."), suggests), listOf(suggests, says("Done.")))) {
            val makes = listOf(tells("A/a")) + order + asks + says("Yes.")
            val items = makes.mapIndexed { index, make -> make(index + 1) }
            val made = MadeReader().read(TimelineSnapshot(items = items), runs = false)
            val rows = chat(items, made)
            for (card in
                listOf(
                    CardPlace("asked", 900, "A"),
                    CardPlace("asked", 3_500, ask = true),
                )) assertEquals(
                listOf("Done.", "{A/a}", "(suggested)", "(card)", "Yes."),
                rows.withCards(listOf(card), conversationRows(items), view).words(),
            )
        }
    }

    private fun file(
        thread: Pair<String, String>,
        path: String,
        type: String? = "text/plain",
        size: Int = 1536,
        change: String = "added",
    ) = buildJsonObject {
        put("thread", id(thread.first))
        put("session", if (thread == cart) "one" else "two")
        put("path", path)
        put("change", change)
        put("size", size)
        put("mediaType", type)
    }

    private fun made(seq: Int, vararg files: JsonObject, more: Int = 0) =
        ask(seq, "It is done.") {
            putJsonObject("news") {
                put("reported", 1)
                put("merged", 0)
                put("decided", 0)
                putJsonArray("threads") {
                    for ((name, title) in listOf(cart, pay)) addJsonObject {
                        put("id", id(name))
                        put("session", null as String?)
                        put("title", title)
                    }
                }
                put("files", JsonArray(files.toList()))
                if (more > 0) put("moreFiles", more)
            }
        }

    private val page = file(cart, "shop/cart.html", "text/html", 312)
    private val notes = file(pay, "notes.txt", change = "modified")

    private suspend fun TestScope.openWith(
        vararg files: JsonObject,
        more: Int = 0,
        before: List<JsonObject> = emptyList(),
        answer: FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake =
            open(
                before +
                    made(before.size + 1, *files, more = more) +
                    say(before.size + 2, "Both are there.")
            ) {
                shop()
                answer()
            }
        openChat()
        awaits { shows("made-a${before.size + 2}") }
        return fake
    }

    private fun card(path: String) = tag("made-file-$path")

    private fun spoken(path: String) =
        card(path).fetchSemanticsNode().config[SemanticsProperties.ContentDescription].single()

    private fun cards() =
        compose
            .onAllNodes(
                SemanticsMatcher("is a file") {
                    it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith("made-file-") ==
                        true
                }
            )
            .fetchSemanticsNodes()
            .size

    @Test
    fun aCardSaysWhatTheFileIsAndWhoseItIs() = runTest {
        openWith(page, notes, file(pay, "a\u202Eb", type = null, size = 1))
        compose.onNodeWithContentDescription("Files from this result").assertExists()
        assertEquals("Open cart.html, web page, 312 bytes, from The cart", spoken("shop/cart.html"))
        assertEquals(
            "Open notes.txt, changed, text, 1 KB, from The payment page",
            spoken("notes.txt"),
        )
        assertEquals(
            "Open ahidden character U+202Eb, file, 1 byte, from The payment page",
            spoken("a\u202Eb"),
        )
        card("notes.txt").assertHeightIsAtLeast(56.dp)
    }

    @Test
    fun fourFilesShowAndAPressOpensTheOthers() = runTest {
        openWith(*Array(7) { file(cart, "page-$it.html") }, more = 6)
        assertEquals(4, cards())
        tag("toggle-files").assertTextEquals("Show 9 more files").performClick()
        settle()
        find("toggle-files").assertTextEquals("Show fewer files")
        tag("more-files").assertTextEquals("6 more files were changed. They are in the threads.")
        tag("toggle-files").performClick()
        settle()
        assertEquals(4, cards())
        gone("more-files")
    }

    @Test
    fun aFileOfAThreadOpensOverTheChatAndOneBackLeadsThere() = runTest {
        val fake = openWith(page, notes) { files.read = { files.page("Four strings") } }
        tag("message").performClick().performTextInput("Half a th")
        settle()
        go("made-file-notes.txt")
        tag("file-title").assertTextEquals(pay.second)
        compose.onNodeWithText("Four strings").assertExists()
        assertEquals(listOf("two" to "notes.txt"), fake.read())
        assertEquals("chat", sessions().selected.value)
        assertEquals(0, fake.params("files.list").size)
        tap("back")
        settle()
        gone("files")
        card("notes.txt").assertExists()
        tag("message").assertTextContains("Half a th")
    }

    /** The session and the path of each file that was read. */
    private fun FakeMachine.read() =
        params("files.read").map {
            it.getValue("target").jsonObject.text("session") to it.text("path")
        }

    private fun sessions() = checkNotNull(app.shell.machines.value).single().sessions!!

    @Test
    fun theChatIsAtTheSamePlaceAfterAFile() = runTest {
        val talk = List(20) { if (it % 2 == 0) ask(it + 1, "Ask $it") else say(it + 1, "Say $it") }
        val fake = openWith(page, before = talk) { files.read = { files.page("Cart") } }
        for (seq in 23..45) fake.publish(
            "chat",
            if (seq % 2 == 1) ask(seq, "Ask") else say(seq, "Say"),
        )
        settle()
        find("made-file-shop/cart.html")
        settle()
        val before = top("made-file-shop/cart.html")
        go("made-file-shop/cart.html")
        tag("files").assertExists()
        tap("back")
        settle()
        assertEquals(before, top("made-file-shop/cart.html"), 1f)
    }

    @Test
    fun thePageLeadsToTheThread() = runTest {
        openWith(notes) { files.read = { files.page("Four strings") } }
        go("made-file-notes.txt", "file-thread")
        gone("files")
        assertEquals("two", sessions().selected.value)
        tap("back")
        settle()
        assertEquals("chat", sessions().selected.value)
        card("notes.txt").assertExists()
    }

    @Test
    fun aFileThatIsGoneLeadsToItsThread() = runTest {
        val fake = openWith(notes)
        for (code in goneFiles) {
            fake.failNext("files.read", code, "Whatever the server says")
            go("made-file-notes.txt")
            tag("file-gone").assertTextEquals("This file is not there any more.")
            gone("files-retry")
            tap("back")
            settle()
            card("notes.txt").assertExists()
        }
        fake.failNext("files.read", "not_found", "Whatever the server says")
        go("made-file-notes.txt", "gone-thread")
        assertEquals("two", sessions().selected.value)
    }

    @Test
    fun whatFailedOrChangedIsReadAnew() = runTest {
        val fake = openWith(notes) { files.read = { files.page("Four strings") } }
        fake.failNext("files.read", "files_busy", "Too many files are being read.")
        go("made-file-notes.txt")
        compose.onNodeWithText("Too many files are being read.").assertExists()
        tap("files-retry")
        settle()
        compose.onNodeWithText("Four strings").assertExists()
        fake.files.read = { fake.files.page("Six strings", version = "new") }
        fake.drop()
        settle()
        fake.connect()
        settle()
        tag("file-reload").assertTextEquals("Try again").performClick()
        settle()
        compose.onNodeWithText("Six strings").assertExists()
    }

    @Test
    fun withoutAConnectionThePageSaysSoAndReadsLater() = runTest {
        val fake = openWith(notes) { files.read = { files.page("Four strings") } }
        fake.drop()
        settle()
        go("made-file-notes.txt")
        compose.onNodeWithText("Not connected.").assertExists()
        fake.connect()
        settle()
        compose.onNodeWithText("Four strings").assertExists()
        compose.onNodeWithText("Not connected.").assertDoesNotExist()
    }

    @Test
    fun thePageSurvivesTurningThePhoneAndARestart() = runTest {
        val fake = openWith(notes) { files.read = { files.page("Four strings") } }
        go("made-file-notes.txt")
        compose.activityRule.scenario.recreate()
        settle()
        compose.onNodeWithText("Four strings").assertExists()
        endApp()
        settle()
        awaits { shows("file-lines") }
        compose.onNodeWithText("Four strings").assertExists()
        assertEquals("two" to "notes.txt", fake.read().last())
        tap("back")
        settle()
        awaits { shows("made-file-notes.txt") }
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp", fontScale = 2f)
    fun largeTextMakesTheCardHigher() = runTest {
        val name = "a-very-long-name-of-a-page-that-does-not-fit-on-one-line.html"
        openWith(file(cart, name, "text/html"), notes)
        find("made-file-$name").assertHeightIsAtLeast(80.dp)
        val group =
            compose
                .onNodeWithContentDescription("Files from this result")
                .fetchSemanticsNode()
                .boundsInRoot
        assertEquals(group.width, card(name).fetchSemanticsNode().boundsInRoot.width, 1f)
    }

    @Test
    fun newsOfAServerThatNamesNoFilesShowsNone() = runTest {
        open(listOf(news(1, "It is done.", cart), say(2, "Done.")))
        openChat()
        awaits { shows("item-a2") }
        assertEquals(0, cards())
    }
}
