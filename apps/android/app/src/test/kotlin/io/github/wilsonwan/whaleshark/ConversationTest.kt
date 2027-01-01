package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Intent
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

internal val exampleItems by lazy {
    val source =
        checkNotNull(FakeMachine::class.java.getResourceAsStream("/protocol-examples.json"))
            .bufferedReader()
            .use { it.readText() }
    Json.parseToJsonElement(source).jsonObject.getValue("items").jsonArray
}

internal fun example(seq: Int) =
    exampleItems.first { it.jsonObject.getValue("seq").jsonPrimitive.int == seq }.jsonObject

internal fun questionRecord(sample: Int, seq: Int, session: String?) =
    JsonObject(example(sample) - "answeredBy").changed {
        put("id", "question-$seq")
        put("request", "request-$seq")
        put("seq", seq)
        put("rev", seq)
        if (session != null) putJsonObject("answeredBy") { put("session", session) }
    }

abstract class ReaderFixture : ConversationFixture() {
    internal val reading = ReadingSettings()

    init {
        around = { content ->
            CompositionLocalProvider(LocalReading provides reading) { content() }
        }
    }

    internal fun update(index: Int, words: String) = buildJsonObject {
        put("kind", "agent")
        put("id", "a$index")
        put("seq", index)
        put("rev", index)
        put("time", 1)
        put("author", "Agent")
        put("model", JsonNull)
        put("text", words)
        put("streaming", false)
    }

    internal fun command(index: Int, exit: Int = 0) = buildJsonObject {
        put("kind", "tool")
        put("id", "c$index")
        put("seq", index)
        put("rev", index)
        put("time", 1)
        put("status", "done")
        put("duration", JsonNull)
        putJsonObject("tool") {
            put("kind", "command")
            put("command", "check $index")
            put("exitCode", exit)
            put("output", "result $index")
            put("outputTruncated", false)
        }
    }
}

class MinimalConversationTest : ReaderFixture() {
    private fun newTurn(index: Int) =
        row(index).changed {
            putJsonObject("turn") {
                put("model", JsonNull)
                put("effort", JsonNull)
            }
        }

    private fun closeSteps() {
        compose.dismissSheet()
        compose.awaitNodes(hasTestTag("steps-list"), count = 0)
    }

    @Test
    @Config(qualifiers = "w400dp-h1000dp-mdpi")
    fun aCorrectionKeepsBothCommandsWithTheTitleAndLeavesTheAuthorSeparate() = runTest {
        reading.mode(ReaderMode.MINIMAL)
        open(1, { row(it).changed { put("text", "Find the title") } }) {
            publish("s", command(2), update(3, "Reading the catalogue."))
            setQueue("s", listOf(queued("correction", "Exclude the preface", "steer")))
            takeSteer("s", "correction")
            publish(
                "s",
                command(5),
                update(6, "Crossing the river"),
                row(7).changed { put("text", "Find the author") },
                command(8),
                update(9, "Robin"),
            )
        }
        settle()
        await(hasText("Robin"))
        text("Reading the catalogue.").assertDoesNotExist()
        text("Exclude the preface").assertIsDisplayed()
        text("Crossing the river").assertIsDisplayed()
        val controls = compose.onAllNodesWithText("Show steps")
        controls.assertCountEquals(2)
        controls[0].performClick()
        await(hasText("2 commands"))
        text("check 2").assertIsDisplayed()
        text("check 5").assertIsDisplayed()
        text("check 8").assertDoesNotExist()
        closeSteps()
        controls[1].performClick()
        await(hasText("1 command"))
        text("check 8").assertIsDisplayed()
        text("check 5").assertDoesNotExist()
        closeSteps()
    }

    private fun watch(index: Int) =
        newTurn(index).changed {
            put("automatic", "watch")
            put("automaticId", "31")
        }

    @Test
    fun pagingAnOpenReportGroupKeepsTheAnswerInPlaceAndFetchesOnlyOnePage() = runTest {
        reading.foldReports(true)
        val machine =
            open(
                120,
                rowAt = {
                    when {
                        it > 100 -> newTurn(it)
                        it % 2 == 1 -> watch(it)
                        else -> update(it, "Answer $it")
                    }
                },
            )
        await(hasText("message 120"))
        val gate = machine.hold("timeline.fetch")
        timeline.performScrollToIndex(1)
        val pixels = with(compose.density) { 32.dp.toPx() }
        timeline.performSemanticsAction(SemanticsActions.ScrollBy) { assertTrue(it(0f, -pixels)) }
        compose.waitForIdle()
        compose.onNodeWithContentDescription("14 earlier reports").performClick()
        settle()
        text("Answer 72").assertIsDisplayed()
        assertTrue(machine.params("timeline.fetch").isEmpty())

        timeline.performScrollToIndex(0)
        settle()
        await(hasTestTag("timeline-loading"))
        fun answerTop() =
            text("Answer 72").assertIsDisplayed().getUnclippedBoundsInRoot().top -
                timeline.getUnclippedBoundsInRoot().top
        val before = answerTop()
        gate.complete(Unit)
        repeat(3) { settle() }
        compose.awaitNodes(hasTestTag("timeline-loading"), count = 0)
        assertEquals(before, answerTop())
        assertEquals(21L, sessions.timeline.value!!.snapshot.value.pageBoundary)
        assertEquals(1, machine.params("timeline.fetch").size)
    }

    @Test
    @Config(qualifiers = "w400dp-h1400dp-mdpi")
    fun foldingReportsReactsToSettingsAndAQuoteOpensTheRightAnswer() = runTest {
        val report =
            newTurn(3).changed {
                putJsonObject("from") { put("session", "child") }
                put("text", "Subagent \"Build\" (child) ended its turn: done.")
            }
        val question =
            newTurn(7).changed {
                put("text", "> First\n\nWhich one?")
                putJsonArray("quotes") {
                    addJsonObject {
                        put("item", "a2")
                        put("seq", 2)
                        put("start", 0)
                        put("end", 5)
                    }
                }
            }
        open(1, { watch(it) }) {
            drop()
            features = listOf(QUOTE_PLACES)
            connect()
            publish(
                "s",
                update(2, "First report"),
                report,
                update(4, "Second report"),
                watch(5),
                update(6, "Third report"),
                question,
            )
        }
        settle()
        await(hasText("First report"))
        compose.runOnIdle { reading.foldReports(true) }
        await(hasContentDescription("2 earlier reports"))
        val line = compose.onNodeWithContentDescription("2 earlier reports")
        line.assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        line.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Collapsed"))
        text("First report").assertDoesNotExist()
        text("Second report").assertDoesNotExist()
        text("Third report").assertIsDisplayed()
        line.performClick()
        settle()
        text("First report").assertIsDisplayed()
        text("Second report").assertIsDisplayed()
        line.performClick()
        compose.runOnIdle { reading.mode(ReaderMode.MINIMAL) }
        settle()
        text("First report").assertDoesNotExist()
        compose.onNodeWithTag("sent-quote-0").performClick()
        settle()
        await(hasText("First report"))
        compose.onNodeWithTag("marked-answer").assertExists()
        line.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Expanded"))
        line.performClick()
        settle()
        compose.runOnIdle { reading.foldReports(false) }
        await(hasText("Second report"))
        line.assertDoesNotExist()
        text("First report").assertIsDisplayed()
        text("Second report").assertIsDisplayed()
        text("Third report").assertIsDisplayed()
    }

    @Test
    fun followingAQuoteRevealsTheUpdateAndLeavesItsTurnClosed() = runTest {
        reading.mode(ReaderMode.MINIMAL)
        val question =
            newTurn(5).changed {
                put("text", "> Totals\n\nWhat changed?")
                putJsonArray("quotes") {
                    addJsonObject {
                        put("item", "a2")
                        put("seq", 2)
                        put("start", 0)
                        put("end", 8)
                    }
                }
            }
        open(1) {
            drop()
            features = listOf(QUOTE_PLACES)
            connect()
            publish("s", update(2, "Totals so far"), command(3), update(4, "All done"), question)
        }
        settle()
        await(hasTestTag("sent-quote-0"))
        compose.onNodeWithTag("item-a2").assertDoesNotExist()
        compose.onNodeWithTag("sent-quote-0").performClick()
        settle()
        await(hasText("Totals so far"))
        compose.onNodeWithTag("marked-answer").assertExists()
        text("All done").assertIsDisplayed()
        text("Show steps").assertIsDisplayed()
        compose.onNodeWithTag("steps-list").assertDoesNotExist()
        assertEquals(ReaderMode.MINIMAL, reading.mode)
    }

    @Test
    @Config(qualifiers = "w320dp-h900dp-mdpi", fontScale = 2f)
    fun anUpdateFitsOneLineAndOnlyOpensWhenThereIsWorkToSee() = runTest {
        reading.mode(ReaderMode.MINIMAL)
        val machine =
            open(1) {
                change(
                    FakeMachine.session("s").sessionData {
                        put("state", "working")
                        put("workingSince", System.currentTimeMillis() - 4_000)
                    }
                )
                publish("s", update(2, "Checking the report\n" + "one row at a time ".repeat(30)))
            }
        settle()
        await(hasTestTag("working") and hasText("Checking the report", substring = true))
        compose.onNodeWithTag("working").assertHasNoClickAction()
        val layout = mutableListOf<TextLayoutResult>()
        compose
            .onNodeWithText("Working · Checking", substring = true, useUnmergedTree = true)
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layout)) }
        assertEquals(1, layout.single().lineCount)
        assertTrue(layout.single().isLineEllipsized(0))
        machine.publish("s", command(3, exit = 1))
        machine.change(FakeMachine.session("s"))
        settle()
        await(hasText("1 command failed"))
        text("Show steps").assertIsDisplayed().assertHasClickAction()
        text("1 command failed").assertIsDisplayed()
        compose.onNodeWithTag("item-a2").assertDoesNotExist()
    }

    @Test
    fun updatesGiveWayToAnAnswerAndAllFiveStepsStayAvailable() = runTest {
        reading.mode(ReaderMode.MINIMAL)
        val machine =
            open(1) {
                change(
                    FakeMachine.session("s").sessionData {
                        put("state", "working")
                        put("workingSince", System.currentTimeMillis() - 80_000)
                    }
                )
                publish(
                    "s",
                    command(2),
                    update(3, "Earlier answer"),
                    newTurn(4),
                    command(5),
                    update(6, "Counting rows"),
                )
            }
        settle()
        val activity = compose.onNodeWithTag("working")
        await(hasTestTag("working") and hasText("Counting rows", substring = true))
        activity.assertTextContains("Working", substring = true)
        activity.assertTextContains("1m ", substring = true)
        compose.onNodeWithTag("item-a6").assertDoesNotExist()
        machine.publish("s", command(7), update(8, "Checking columns"))
        settle()
        await(hasTestTag("working") and hasText("Checking columns", substring = true))
        compose.onAllNodesWithTag("working").assertCountEquals(1)
        compose.onNodeWithText("Counting rows", substring = true).assertDoesNotExist()
        activity.performClick()
        await(hasText("2 commands"))
        machine.publish("s", command(9, exit = 2), command(10), command(11))
        settle()
        await(hasText("5 commands"))
        compose.onNodeWithTag("steps-summary").assertContentDescriptionEquals("1 failed")
        machine.publish("s", update(12, "Finished checking"))
        machine.change(FakeMachine.session("s"))
        settle()
        text("5 commands").assertIsDisplayed()
        closeSteps()
        await(hasText("Finished checking"))
        activity.assertDoesNotExist()
        compose.onNodeWithTag("worked", useUnmergedTree = true).assertDoesNotExist()
        text("Checking columns").assertDoesNotExist()
        text("Ran check 9 · Exit 2").assertIsDisplayed()
        text("check 5").assertDoesNotExist()
        text("1 command failed").assertIsDisplayed()
        val controls = compose.onAllNodesWithText("Show steps")
        controls.assertCountEquals(2)
        val before = text("Earlier answer").getUnclippedBoundsInRoot().top
        controls[1].performClick()
        await(hasText("5 commands"))
        val list = compose.onNodeWithTag("steps-list")
        for (step in listOf(5, 7, 9, 10, 11)) {
            list.performScrollToKey("c$step")
            text("check $step").assertIsDisplayed()
        }
        list.performScrollToKey("c9")
        val inSheet = hasAnyAncestor(hasTestTag("steps-list"))
        compose
            .onNode(hasContentDescription("Ran check 9, failed, Exit 2") and inSheet)
            .assertIsDisplayed()
        await(hasText("result 9"))
        list.performScrollToKey("c5")
        text("check 5").performClick()
        await(hasText("result 5"))
        closeSteps()
        assertEquals(before, text("Earlier answer").getUnclippedBoundsInRoot().top)
        assertEquals(ReaderMode.MINIMAL, reading.mode)
        controls[0].performClick()
        await(hasText("1 command"))
        text("check 2").assertIsDisplayed()
        text("check 9").assertDoesNotExist()
        closeSteps()
        controls.assertCountEquals(2)
    }
}

class ConversationTest : ConversationFixture() {
    private fun openingAtQuestion(enabled: Boolean = true): PhoneSettings {
        val phone = PhoneSettings().apply { openAtLastMessage(enabled) }
        around = { content ->
            CompositionLocalProvider(LocalPhoneSettings provides phone) { content() }
        }
        return phone
    }

    private fun answerPart(index: Int) =
        row(index).changed {
            put("id", "a$index")
            put("kind", "agent")
            put("author", "Agent")
            put("model", "part-$index")
            put("streaming", false)
            put("text", "Answer $index")
        }

    private fun longConversation(index: Int) =
        when (index) {
            2,
            7 -> row(index)
            80 -> row(index).changed { put("automatic", "limit-reset") }
            else -> answerPart(index)
        }

    @Test
    fun openingAtTheLastQuestionLoadsSeveralPagesAndKeepsTheAnswerUnreadUntilTheEnd() = runTest {
        openingAtQuestion()
        visible.value = false
        val fake =
            open(124, ::longConversation) {
                change(conversation().sessionData { put("unread", true) })
                setQueue("s", listOf(queued(text = "Follow up")))
            }
        checkNotNull(sessions.composer).draft = Draft("Not sent yet")
        visible.value = true
        repeat(6) { settle() }
        await(hasText("message 7"))
        text("message 7").assertIsDisplayed()
        text("Answer 8").assertIsDisplayed()
        assertEquals(SessionPlace("s", "u7", 7, 0), sessions.reading)
        assertEquals(
            listOf(75, 25),
            fake.params("timeline.fetch").map { it.getValue("before").jsonPrimitive.int },
        )
        assertTrue(fake.params("sessions.markRead").isEmpty())
        compose.onNodeWithTag("message").assertTextContains("Not sent yet")
        assertEquals(1, fake.waiting("s").size)
        jump().assertIsDisplayed().performClick()
        settle()
        await(hasText("Answer 124"))
        settle()
        assertEquals(listOf(markRead("s", 124).params), fake.params("sessions.markRead"))
        jump().assertDoesNotExist()
    }

    @Test
    fun theDefaultShowsTheEndAndChangingItOnlyAffectsTheNextOpen() = runTest {
        val phone = openingAtQuestion(false)
        val fake = open(124, ::longConversation)
        await(hasText("Answer 124"))
        compose.runOnIdle { phone.openAtLastMessage(true) }
        settle()
        text("Answer 124").assertIsDisplayed()
        assertTrue(fake.params("timeline.fetch").isEmpty())
        compose.runOnIdle { owner.value = Any() }
        repeat(6) { settle() }
        await(hasText("message 7"))
        assertEquals(SessionPlace("s", "u7", 7, 0), sessions.reading)
    }

    @Test
    fun reopeningAfterAVoiceMessageShowsMyQuestionUntilISpeakAgain() = runTest {
        openingAtQuestion()
        open(45, ::longConversation)
        repeat(3) { settle() }
        await(hasText("message 7"))
        val controls = checkNotNull(sessions.composer)
        compose.runOnIdle { controls.spokenSent++ }
        settle()
        text("Answer 45").assertIsDisplayed()
        sessions.selected.value = null
        settle()
        sessions.selected.value = "s"
        repeat(3) { settle() }
        await(hasText("message 7"))
        assertEquals(SessionPlace("s", "u7", 7, 0), sessions.reading)
        compose.runOnIdle { controls.spokenSent++ }
        settle()
        text("Answer 45").assertIsDisplayed()
    }

    @Test
    fun noPersonalMessageLeavesTheLatestAnswerInView() = runTest {
        openingAtQuestion()
        val fake = open(72, ::answerPart)
        repeat(5) { settle() }
        await(hasText("Answer 72"))
        text("Answer 72").assertIsDisplayed()
        assertEquals(1, fake.params("timeline.fetch").size)
        jump().assertDoesNotExist()
    }

    @Test
    fun aFailedPageLeavesTheLatestContentAndTheUsualRetry() = runTest {
        openingAtQuestion()
        val fake =
            open(124, ::longConversation) {
                failNext("timeline.fetch", "busy", "Could not read this page.")
            }
        repeat(4) { settle() }
        await(hasText("Could not read this page."))
        text("Answer 124").assertIsDisplayed()
        compose.onNodeWithTag("retry-timeline").assertIsEnabled()
        assertEquals(1, fake.params("timeline.fetch").size)
        jump().assertDoesNotExist()
    }

    @Test
    fun aSearchHitAndARestoredOffsetBothWinOverTheOpeningChoice() = runTest {
        openingAtQuestion()
        visible.value = false
        open(124, ::longConversation)
        sessions.place = SessionPlace("s", "a55", 55)
        visible.value = true
        repeat(6) { settle() }
        await(hasText("Answer 55"))
        assertEquals(SessionPlace("s", "a55", 55, 0), sessions.reading)
        text("message 7").assertDoesNotExist()
        val saved = SessionPlace("s", "a37", 37, 8)
        compose.runOnIdle {
            sessions.place = saved
            owner.value = Any()
        }
        repeat(6) { settle() }
        assertEquals(saved, sessions.reading)
        assertNull(sessions.place)
    }

    @Test
    fun scrollingFocusAndIncomingTextKeepMyPlaceUntilISend() = runTest {
        openingAtQuestion()
        val machine = open(45, ::longConversation)
        repeat(3) { settle() }
        await(hasText("message 7"))
        timeline.performScrollToKey("a20")
        settle()
        val at = text("Answer 20").assertIsDisplayed().getUnclippedBoundsInRoot().top
        compose.onNodeWithTag("message").performClick().performTextInput("Next question")
        machine.publish("s", answerPart(46))
        settle()
        await(hasContentDescription("Jump to latest, 1 new"))
        assertEquals(at, text("Answer 20").getUnclippedBoundsInRoot().top)
        text("message 7").assertIsNotDisplayed()
        compose.onNodeWithTag("send").performClick()
        settle()
        await(hasText("Next question"))
        text("Answer 46").assertIsDisplayed()
        compose.onNodeWithTag("jump-latest").assertDoesNotExist()
    }

    @Test
    fun movingAwayDuringAPageReadCancelsTheOpeningJump() = runTest {
        openingAtQuestion()
        lateinit var gate: CompletableDeferred<Unit>
        val fake = open(85, ::longConversation) { gate = hold("timeline.fetch") }
        repeat(3) { settle() }
        await(hasText("Answer 85"))
        timeline.performScrollToKey("a55")
        settle()
        val at = SessionPlace("s", "a55", 55, 0)
        assertEquals(at, sessions.reading)
        gate.complete(Unit)
        repeat(5) { settle() }
        assertEquals(1, fake.params("timeline.fetch").size)
        assertEquals(at, sessions.reading)
        text("Answer 55").assertIsDisplayed()
        text("message 7").assertIsNotDisplayed()
    }

    @Test
    fun startingToWriteWhileLookingForTheQuestionCancelsTheJump() = runTest {
        openingAtQuestion()
        lateinit var gate: CompletableDeferred<Unit>
        open(85, ::longConversation) { gate = hold("timeline.fetch") }
        repeat(3) { settle() }
        await(hasText("Answer 85"))
        val field = compose.onNodeWithTag("message")
        field.performClick().performTextInput("Another")
        settle()
        gate.complete(Unit)
        repeat(5) { settle() }
        field.assertIsFocused().assertTextContains("Another")
        text("Answer 85").assertIsDisplayed()
        jump().assertDoesNotExist()
    }

    @Test
    fun aNewAnswerDuringThePageReadKeepsTheLatestContentInView() = runTest {
        openingAtQuestion()
        lateinit var gate: CompletableDeferred<Unit>
        val fake = open(124, ::longConversation) { gate = hold("timeline.fetch") }
        repeat(3) { settle() }
        await(hasText("Answer 124"))
        fake.publish("s", answerPart(125))
        settle()
        await(hasText("Answer 125"))
        gate.complete(Unit)
        repeat(5) { settle() }
        assertEquals(1, fake.params("timeline.fetch").size)
        text("Answer 125").assertIsDisplayed()
        jump().assertDoesNotExist()
    }

    private fun show(content: @Composable () -> Unit) {
        val activity = compose.activity
        compose.runOnUiThread {
            activity.setContent {
                WhalesharkTheme { Box(Modifier.safeDrawingPadding()) { content() } }
            }
        }
    }

    private val examples by lazy {
        val rows = exampleItems
        readTimelineChange(
                buildJsonObject {
                    put("session", "s")
                    put("epoch", "e")
                    put("previous", 0)
                    put("seq", 100)
                    put("items", rows)
                }
            )
            .items
    }

    private fun tag(name: String) = compose.onNodeWithTag(name)

    private fun copied() =
        compose.activity
            .getSystemService(ClipboardManager::class.java)
            .primaryClip!!
            .getItemAt(0)
            .text
            .toString()

    private fun render(item: TimelineItem) {
        show { Shown(item) }
    }

    private fun spokenIn(tag: String) =
        compose.onAllNodes(hasAnyAncestor(hasTestTag(tag))).fetchSemanticsNodes().flatMap { node ->
            node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() +
                node.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }
        }

    /** An item where it shows in full: a step in the list of steps, and a request in its sheet. */
    @Composable
    private fun Shown(item: TimelineItem) {
        val content = item.content
        when {
            content.isStep -> StepRecord(item) {}
            content is ItemContent.Request -> RecordSheet(content) {}
            else ->
                ConversationItem(
                    conversationRows(listOf(item)).single(),
                    "fake",
                    remember { MarkdownCache() },
                )
        }
    }

    @Test
    fun waitsForMarkdownBeyondTenSecondsOfVirtualTime() {
        val source = MarkdownSource("reply", listOf("reply" to 1L), "**ready**", false)
        val cache =
            MarkdownCache(
                parse = {
                    delay(11_000)
                    parseMarkdown(it)
                }
            )
        val start = compose.mainClock.currentTime
        show { Markdown(source, cache) {} }
        text("ready").assertDoesNotExist()
        await(hasText("ready"))
        assertTrue(compose.mainClock.currentTime - start >= 11_000)
        text("ready").assertIsDisplayed()
    }

    @Test
    fun plainAndCachedRepliesRenderBeforeTheWorkerRunsAndRevisionsNeverShowRawMarkup() = runTest {
        val cache = MarkdownCache(worker = StandardTestDispatcher(testScheduler))
        val plain = MarkdownSource("plain", listOf("plain" to 1L), "First.\n\nSecond.", false)
        var rich by mutableStateOf(MarkdownSource("rich", listOf("rich" to 1L), "**ready**", false))
        cache.read(rich)
        var callbacks = 0
        show {
            Column {
                Markdown(plain, cache) { callbacks++ }
                Markdown(rich, cache) { callbacks++ }
            }
        }
        text("First.").assertIsDisplayed()
        text("Second.").assertIsDisplayed()
        text("ready").assertIsDisplayed()
        compose.runOnIdle {
            assertEquals(0, callbacks)
            rich = rich.copy(revisions = listOf("rich" to 2L), text = "**updated**")
        }
        text("ready").assertDoesNotExist()
        text("**updated**").assertDoesNotExist()
        text("updated").assertDoesNotExist()
        testScheduler.runCurrent()
        await(hasText("updated"))
        compose.runOnIdle { assertEquals(1, callbacks) }
    }

    @Test
    fun readingAloudIsOfferedOnceTheAnswerHasItsPlace() = runTest {
        val cache = MarkdownCache(worker = StandardTestDispatcher(testScheduler))
        val answer =
            examples.first().copy(content = ItemContent.Agent("A", null, "**Done**", false))
        var read = 0
        show {
            ConversationItem(
                conversationRows(listOf(answer)).single(),
                "fake",
                cache,
                speech = remember { Speech(false) { read++ } },
                lastAnswer = true,
            )
        }
        compose.onNodeWithTag("read-aloud").assertDoesNotExist()
        testScheduler.runCurrent()
        await(hasText("Done"))
        compose.onNodeWithTag("read-aloud").performClick()
        assertEquals(1, read)
        compose.onNodeWithTag("copy-answer").performClick()
        assertEquals("**Done**", copied())
    }

    @Test
    fun aCachedStreamStaysVisibleWhileItsNextRevisionIsPending() = runTest {
        var now = 0L
        val cache = MarkdownCache(now = { now }, worker = StandardTestDispatcher(testScheduler))
        var live by
            mutableStateOf(MarkdownSource("agent", listOf("agent" to 1L), "**first**", true))
        cache.read(live)
        show { Markdown(live, cache) {} }
        text("first").assertIsDisplayed()
        compose.runOnIdle {
            now = 1000L
            live = live.copy(revisions = listOf("agent" to 2L), text = "**second**")
        }
        text("first").assertIsDisplayed()
        testScheduler.runCurrent()
        await(hasText("second"))
        text("first").assertDoesNotExist()
    }

    @Test
    fun missingNodeNamesTheCondition() {
        show {}
        val failure = assertThrows(AssertionError::class.java) { await(hasTestTag("absent")) }
        assertTrue(failure.message.orEmpty().contains("absent"))
    }

    @Test
    fun exportedItemsHaveSpokenNamesAndRecordsShowOutcomes() {
        val index = mutableIntStateOf(0)
        val labels =
            mapOf(
                1 to "You:",
                2 to "Thinking",
                6 to "Ran pnpm test, done",
                7 to "Stopped yes, 1m 01s",
                10 to "Read src/folders.ts lines 10–42",
                13 to "Reading README.md, running",
                14 to "Searched FolderEntry in src, done, 2 results",
                16 to "Searched unused, done, No results",
                18 to "Fetched https://example.com/docs",
                20 to "lookup_issue Look up issue 36, failed",
                22 to "noop, stopped",
                24 to "Edited 5 files",
                26 to "Edited data/large.json",
                28 to "Stopped",
                29 to "Interrupted",
                31 to UNKNOWN_FAILURE,
                32 to "Run a command\nWaiting for you",
                33 to "Run a command\nAllowed: Allow once",
                35 to "Run a command\nDenied: Deny",
                37 to "Edit 2 files\nAllowed: Allow for this session",
                371 to "Install the package zod?\nWaiting for you",
                372 to "Install the package zod?\nDenied: “Use the validator we already have”",
                373 to "Run this command?\nWaiting for you",
                374 to "Read zod.d.ts?\nWaiting for you",
                375 to "Edit 2 files?\nWaiting for you",
                376 to "Install the Android tools on office?\nWaiting for you",
                377 to "Stopped by the pause",
                378 to "Cut off by the restart",
                385 to "Allow messages between this project and “The website”?\nWaiting for you",
                386 to
                    "Allow messages between this project and “The website”?\n" +
                        "You allowed messages with The website for good",
                39 to "Use lookup_issue\nWaiting for you",
                42 to "Use lookup_issue\nCancelled",
                52 to "Declined rm -rf build",
                54 to "Trust /home/ada/code/api?\nWaiting for you",
                55 to "Trust /home/ada/code/api?\nTrusted",
                57 to "Trust /home/ada/code/api?\nNot trusted",
                59 to "Trust /home/ada/code/api?\nCancelled",
                61 to "Message from fake",
                63 to "Compacting the conversation",
                65 to "Compacted the conversation, 152,300 → 18,400 tokens",
                67 to "Compacted the conversation automatically",
                69 to "Compaction failed automatically",
                71 to "Compaction cancelled",
                75 to "Visual: Build results",
                77 to "Build of Pantry",
                78 to "The usage limit that stopped the agent has ended.",
                79 to "Message from fake",
                781 to "Failed\nYou are not signed in to Pi.",
                782 to "Failed\nCodex cannot run in a folder that is not trusted yet.",
                783 to "The agent was stopped, most likely because office ran out of memory.",
                786 to
                    "Pairing a phone. Take it: the phone is found without an address. " +
                        "Video, 21 seconds",
                787 to "The empty list. Take it. Before and after",
                788 to "The settings page. Take the second one. Prototype",
                789 to "The new icon · Not kept any more. Ask the agent to show it again.",
                790 to "Started a thread: Pair a phone",
                791 to "Wrote to a thread: Pair a phone",
                792 to "Started 2 threads: Pair a phone, Check it on Windows",
                793 to "Thread: Check it on Windows",
                794 to "Suggested 2 threads: Check it on Windows, Pair a phone",
                795 to "Moved a session into the project: Pair a phone",
                796 to "Took a thread out: Pair a phone",
                80 to "You: Continue where you stopped.",
                81 to "Subagent: general-purpose, Lamp, Running",
                82 to "Subagent: Check the build",
                83 to "Subagent: Check the build, Failed",
                84 to "Subagent: Check the build, Stopped",
                841 to "Message from fake",
                85 to "Switched from Claude Code to Codex",
                90 to "Package registry token\nWaiting for you",
                91 to "Package registry token\nProvided",
                93 to "Deploy key passphrase\nDeclined",
                95 to "Deploy key passphrase\nCancelled",
            )
        val agents = mapOf(3 to "I will add a test.", 5 to "Running")
        val questions = mapOf(44 to "Waiting for you", 49 to "Cancelled")
        show { key(index.intValue) { Shown(examples[index.intValue]) } }
        for ((i, item) in examples.withIndex()) {
            compose.runOnIdle { index.intValue = i }
            val move = item.content as? ItemContent.SessionMove
            if (move != null) {
                await(hasText(move.moveWords()))
                continue
            }
            val rules = (item.content as? ItemContent.Notice)?.rules
            if (rules != null) {
                await(hasText(if (rules.undone) "Change of the rules undone" else "Rules changed"))
                continue
            }
            val id = item.seq.toInt()
            if (item.content is ItemContent.Agent) {
                await(hasText(agents.getValue(id), substring = true))
                continue
            }
            if (id == 45 || id == 47) {
                val expected = buildList {
                    add("Runner")
                    add("Which test runner should the package use?")
                    if (id == 45) {
                        add("Answer")
                        add("Vitest")
                    }
                    add("Which kinds of test should it add?")
                    if (id == 45) {
                        add("Answer")
                        add("Unit")
                        add("End to end")
                        add("Also the smoke check")
                        add("Answered by an agent")
                    } else add("You dismissed")
                }
                assertEquals(expected, spokenIn("record-sheet"))
                continue
            }
            val question = questions[id]
            val sender = item.content as? ItemContent.User
            val expected =
                when {
                    sender?.forwarded != null -> "You: "
                    sender?.from != null -> "From another session: "
                    question == null -> labels.getValue(id)
                    else -> "The agent asked"
                }
            val node =
                compose
                    .onNodeWithContentDescription(expected, substring = true)
                    .fetchSemanticsNode()
            val name = node.config[SemanticsProperties.ContentDescription].first()
            assertTrue(name, name.startsWith(expected))
            if (question != null) {
                assertTrue(name.contains("Which test runner"))
                assertTrue(name.endsWith(question))
            }
            if (id == 61) await(hasText("The build finished with 2 warnings."))
        }
    }

    @Test
    fun answeredQuestionsShowWhoAnsweredAndOpenOnlyKnownSessions() = runTest {
        checkQuestionRecords(
            45,
            "You answered",
            "Answered by the coordinator",
            "Answered by Design review",
            "Answered by an agent",
        )
    }

    @Test
    fun dismissedQuestionsShowWhoDismissedAndOpenOnlyKnownSessions() = runTest {
        checkQuestionRecords(
            47,
            "You dismissed",
            "Dismissed by the coordinator",
            "Dismissed by Design review",
            "Dismissed by an agent",
        )
    }

    private suspend fun FakeMachine.projectThread() {
        change(missions.add("shop", session = "chat-id"))
        change(ScriptedMissions.thread("cart", "The cart", "idle", "s"))
        change(
            FakeMachine.session("s").sessionData {
                putJsonObject("mission") {
                    put("id", ScriptedMissions.id("shop"))
                    put("part", ScriptedMissions.id("cart"))
                }
            }
        )
        change(FakeMachine.session("chat-id").sessionData { put("title", "Shop planning") })
        change(FakeMachine.session("review-id").sessionData { put("title", "Design review") })
    }

    private suspend fun TestScope.checkQuestionRecords(
        sample: Int,
        person: String,
        coordinator: String,
        named: String,
        unavailable: String,
    ) {
        val cases =
            listOf(
                null to person,
                "chat-id" to coordinator,
                "review-id" to named,
                "missing-id" to unavailable,
            )
        open(cases.size, { questionRecord(sample, it, cases[it - 1].first) }) { projectThread() }
        settle()
        val opened = mutableListOf<String>()
        for ((session, who) in cases) {
            val line = "$who · Which test runner should the package use?"
            await(hasContentDescription(line))
            compose
                .onNodeWithContentDescription(line)
                .assert(hasTestTag("record"))
                .assertTextEquals(line)
                .assertHasClickAction()
                .performClick()
            tag("record-sheet").assertIsDisplayed()
            assertEquals(who, spokenIn("record-sheet").last())
            val attribution = text(who).performScrollTo().assertIsDisplayed()
            if (sample == 47) {
                text("Answer").assertDoesNotExist()
                tag("record-answer-0").assertDoesNotExist()
                tag("record-answer-1").assertDoesNotExist()
            }
            if (session == null || session == "missing-id") {
                attribution.assertHasNoClickAction()
                compose
                    .onNode(hasAnyAncestor(hasTestTag("record-sheet")) and hasClickAction())
                    .assertDoesNotExist()
                compose.dismissSheet()
            } else {
                val config = attribution.fetchSemanticsNode().config
                assertEquals(Role.Button, config[SemanticsProperties.Role])
                assertEquals("Open session", config[SemanticsActions.OnClick].label)
                attribution.assertHeightIsAtLeast(48.dp).performClick()
                opened += session
            }
            tag("record-sheet").assertDoesNotExist()
            assertEquals(opened, openedSessions)
        }
    }

    @Test
    fun theOpenSheetAndItsLineFollowTheDirectoryWithoutANewRequest() = runTest {
        val machine = open(1, { questionRecord(45, it, "later-id") }) { projectThread() }
        settle()
        await(hasTestTag("record"))
        tag("record").performClick()
        fun checkActor(name: String, available: Boolean) {
            val who = "Answered by $name"
            val line = "$who · Which test runner should the package use?"
            tag("record").assertTextEquals(line).assertContentDescriptionEquals(line)
            val actor = text(who).assertIsDisplayed()
            if (available) actor.assertHasClickAction() else actor.assertHasNoClickAction()
            assertEquals(who, spokenIn("record-sheet").last())
            compose.onNodeWithText("later-id", substring = true).assertDoesNotExist()
        }
        checkActor("an agent", false)
        val later = FakeMachine.session("later-id")
        machine.change(later.sessionData { put("title", "later-id") })
        settle()
        checkActor("an agent", true)
        machine.change(later.sessionData { put("title", "Cart layout") })
        settle()
        checkActor("Cart layout", true)
        machine.change(later.sessionData { put("title", "Basket layout") })
        settle()
        checkActor("Basket layout", true)
        machine.change(machine.missions.add("shop", session = "later-id"))
        settle()
        checkActor("the coordinator", true)
        machine.removeSession("later-id")
        settle()
        checkActor("an agent", false)
        assertTrue(openedSessions.isEmpty())
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp", fontScale = 1.5f)
    fun theSheetReadsEachQuestionWithItsOwnChoicesWordsAndFilesThenTheAgent() {
        val days = "Which days?\nChoose all that work."
        val time = "When should we start?"
        val map = "Can you share the map?"
        val options = listOf("Monday", "Tuesday", "Wednesday").map { QuestionOption(it, null) }
        val questions =
            listOf(
                Question(days, null, options, true, true),
                Question(time, null, emptyList(), false, true),
                Question(map, null, emptyList(), false, true),
            )
        val plan = Attachment("plan", AttachmentKind.FILE, "plan.txt", 120, null)
        val notes = Attachment("notes", AttachmentKind.FILE, "notes.txt", 42, null)
        val image = Attachment("map", AttachmentKind.IMAGE, "map.png", 213, "image/png")
        val written = "After lunch\nexcept on Wednesday."
        val answers =
            listOf(
                QuestionAnswer(listOf("Monday", "Wednesday"), written, listOf(plan, notes)),
                QuestionAnswer(emptyList(), "At two."),
                QuestionAnswer(emptyList(), null, listOf(image)),
            )
        val request =
            ItemContent.Request(
                "r",
                RequestDetails.Questions(questions),
                RequestOutcome.ANSWERED,
                null,
                answers,
                null,
                answeredBy = AnsweredBy(null),
            )
        render(examples.first().copy(content = request))
        val groups =
            listOf(
                listOf(
                    days,
                    "Answer",
                    "Monday",
                    "Wednesday",
                    written,
                    "File · plan.txt · 120 bytes",
                    "File · notes.txt · 42 bytes",
                ),
                listOf(time, "Answer", "At two."),
                listOf(map, "Answer", "Image · map.png · 213 bytes"),
            )
        for ((index, group) in groups.withIndex()) {
            val question = "record-question-$index"
            tag(question)
                .assert(SemanticsMatcher.expectValue(SemanticsProperties.IsTraversalGroup, true))
            assertEquals(group, spokenIn(question))
            assertEquals(group.drop(1), spokenIn("record-answer-$index"))
            text(group.first()).assert(isHeading())
        }
        val who = "Answered by an agent"
        assertEquals(groups.flatten() + who, spokenIn("record-sheet"))
        tag("record-sheet").assert(hasScrollAction())
        text(who).assertHasNoClickAction().performScrollTo().assertIsDisplayed()
    }

    @Test
    fun anAgentPageAndTheEndOfAccessAppearAsOrdinaryNotices() {
        val opened = "The agent opened a page on port 5050 in Browser."
        val ended = "The agent stopped using its browser page."
        val item = examples.first()
        var words by mutableStateOf(opened)
        show { key(words) { Shown(item.copy(content = ItemContent.Notice(words))) } }
        for (line in listOf(opened, ended)) {
            compose.runOnIdle { words = line }
            await(hasText(line))
            text(line).assertIsDisplayed()
            compose.onNodeWithContentDescription("Message from fake").assertIsDisplayed()
            text("Show in Browser").assertDoesNotExist()
        }
    }

    @Test
    fun theEndOfAThreadIsOneQuietLine() {
        val item = examples.first()
        val ends =
            listOf(
                "This thread resolved itself.",
                "The coordinator resolved this thread.",
                "This thread was resolved after a week in which nothing happened.",
            )
        var words by mutableStateOf(ends.first())
        show { key(words) { Shown(item.copy(content = ItemContent.Notice(words))) } }
        val card = compose.onNodeWithContentDescription("Message from", substring = true)
        for (end in ends) {
            compose.runOnIdle { words = end }
            compose.onNodeWithContentDescription(end).assertIsDisplayed()
            card.assertDoesNotExist()
            tag("item-${item.id}").assertExists()
        }
        for (more in listOf("${ends.first()} Nothing is left to do.", "Done. ${ends[1]}")) {
            compose.runOnIdle { words = more }
            card.assertIsDisplayed()
        }
    }

    @Test
    fun emptyRowsOnlyOfferADisclosureWhenDetailsArrive() {
        val item = examples.first()
        var body by mutableStateOf<ItemContent>(ItemContent.Thinking("", true))
        show {
            StepRecord(item.copy(content = body)) {}
        }
        fun plain(label: String) {
            compose
                .onNodeWithContentDescription(label, substring = true)
                .assertHasNoClickAction()
                .assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.StateDescription))
            tag("disclosure").assertDoesNotExist()
        }
        plain("Thinking…")
        compose.runOnIdle { body = ItemContent.Thinking("Working it out", true) }
        tag("disclosure").assert(hasStateDescription("Collapsed")).performClick()
        text("Working it out").assertIsDisplayed()
        tag("disclosure").performClick()

        fun tool(cut: Boolean) =
            ItemContent.ToolRun(
                Tool.Other("lookup", null, "", ToolOutput(null, cut)),
                ToolStatus.DONE,
                null,
            )
        compose.runOnIdle { body = tool(false) }
        plain("lookup")
        compose.runOnIdle { body = tool(true) }
        tag("disclosure").performClick()
        text("Output cut by the server").assertIsDisplayed()
    }

    @Test
    fun openingAndClosingCommitLayoutAndSemanticsInOneFrame() {
        val item = examples.first().copy(content = ItemContent.Thinking("Details", false))
        render(item)
        val row = tag("item-${item.id}")
        val trigger = tag("disclosure")
        val before = row.getUnclippedBoundsInRoot()
        compose.mainClock.autoAdvance = false
        try {
            trigger.performClick()
            compose.mainClock.advanceTimeByFrame()
            trigger.assert(hasStateDescription("Expanded"))
            val opened = row.getUnclippedBoundsInRoot()
            assertEquals(before.top, opened.top)
            assertTrue(opened.bottom > before.bottom)
            compose.mainClock.advanceTimeBy(250)
            assertEquals(opened, row.getUnclippedBoundsInRoot())
            trigger.performClick()
            compose.mainClock.advanceTimeByFrame()
            trigger.assert(hasStateDescription("Collapsed"))
            text("Details").assertDoesNotExist()
            assertEquals(before, row.getUnclippedBoundsInRoot())
        } finally {
            compose.mainClock.autoAdvance = true
        }
    }

    @Test
    fun disclosuresUseTheRecordAndToolPayload() {
        val details =
            mapOf(
                2 to "The browser lists folders.",
                6 to "✓ 12 tests passed",
                7 to "Output cut by the server",
                10 to "src/folders.ts lines 10–42",
                14 to "src/folders.ts:30\nsrc/client.ts:12",
                18 to "# Docs",
                20 to "{\"state\":\"open\"}",
                24 to "Binary file",
                26 to "24999 lines not shown",
                32 to "pnpm test",
                37 to "Binary file",
                39 to "36",
                69 to "The agent could not summarise the conversation",
            )
        val current = mutableStateOf(examples.first())
        show {
            key(current.value.id) {
                Shown(current.value)
            }
        }
        fun opened() = (current.value.content as? ItemContent.ToolRun)?.startsOpen == true
        for ((seq, detail) in details) {
            compose.runOnIdle { current.value = examples.first { it.seq == seq.toLong() } }
            val asked = current.value.content is ItemContent.Request
            if (!asked && !opened()) tag("disclosure").performClick()
            await(hasText(detail))
            if (seq == 24) {
                text("+export const answer = 42;").assertExists()
                text("-old();").assertExists()
                text(" function list() {").assertExists()
                for (heading in
                    listOf(
                        "Added src/new.ts",
                        "Modified src/folders.ts",
                        "Deleted src/old.ts",
                        "Renamed src/before.ts → src/after.ts",
                    )) text(heading).assertExists()
                for (name in
                    listOf(
                        "added export const answer = 42;",
                        "removed old();",
                        "unchanged function list() {",
                    )) compose.onNodeWithContentDescription(name).assertExists()
            }
            if (seq == 26) text("2 more files not shown").assertExists()
            if (seq == 20) text("{\"number\":36}").assertExists()
            if (!asked) {
                tag("disclosure").performClick()
                text(detail).assertDoesNotExist()
            }
        }
    }

    @Test
    fun aLongMessageOfThePersonIsCutUntilShowAllAndCopiesOriginalText() {
        val value = (1..13).joinToString("\n") + hiddenCharacters.joinToString("")
        render(examples.first().copy(content = ItemContent.User(value)))
        fun lineCount(): Int {
            val results = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
            text(value).performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                assertTrue(it(results))
            }
            return results.single().lineCount
        }
        assertEquals(8, lineCount())
        assertTrue(
            text(value).fetchSemanticsNode().boundsInRoot.height <=
                with(compose.density) { 220.dp.toPx() }
        )
        text("Show all").performClick()
        text("Show all").assertDoesNotExist()
        assertEquals(13, lineCount())
        text(value).performTouchInput { longClick() }
        text("Copy").performClick()
        assertEquals(value, copied())
    }

    @Test
    fun wordsThatWerePassedOnLookLikeThePersonsAndOpenTheNote() {
        val message = ItemContent.User("Make it blue", from = "chat", forwarded = Forwarded("In a"))
        render(examples.first().copy(content = message))
        compose.onNodeWithContentDescription("You: Make it blue").assertExists()
        text("Passed on from the project chat").assertExists()
        text("In a").assertDoesNotExist()
        tag("coordinator-added")
            .assertHeightIsAtLeast(48.dp)
            .assert(hasStateDescription("Collapsed"))
            .performClick()
        text("In a").assertExists()
        tag("coordinator-added").assert(hasStateDescription("Expanded")).performClick()
        text("In a").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp", fontScale = 2f)
    fun aNoteOfTheCoordinatorFitsBelowThePersonsWordsWithLargeText() {
        val message = ItemContent.User("Make it blue", from = "chat", forwarded = Forwarded("In a"))
        render(examples.first().copy(content = message))
        val words = text("Passed on from the project chat").getUnclippedBoundsInRoot()
        val button = tag("coordinator-added").getUnclippedBoundsInRoot()
        assertTrue("$words $button", button.top >= words.bottom)
        for (bounds in listOf(words, button)) {
            assertTrue("$bounds", bounds.left >= 0.dp && bounds.right <= 360.dp)
        }
        tag("coordinator-added").performClick()
        text("In a").assertIsDisplayed()
    }

    @Test
    fun newsNameAThreadByItsTitleAlone() {
        val link = """[Order \[form\]](thread:766izfh9qBxFkaLASMFc1w)"""
        val said = ItemContent.User("The thread $link ended.", news = MissionNews(1, 0, 0))
        render(examples.first().copy(content = said))
        text("The thread Order [form] ended.").assertExists()
    }

    @Test
    fun wordsOfAnotherSessionNameAThreadByItsTitleAlone() {
        val link = """[Order \[form\]](thread:766izfh9qBxFkaLASMFc1w)"""
        render(examples.first().copy(content = ItemContent.User("As in $link", from = "chat")))
        text("As in Order [form]").assertExists()
    }

    @Test
    fun wordsThatWerePassedOnWithoutANoteHaveNothingToOpen() {
        val message = ItemContent.User("Make it blue", from = "chat", forwarded = Forwarded(null))
        render(examples.first().copy(content = message))
        text("Passed on from the project chat").assertExists()
        tag("coordinator-added").assertDoesNotExist()
    }

    @Test
    fun codeAndLinksUseTheOriginalSourceAndRequireConfirmation() {
        val url = "https://example.org/a" + hiddenCharacters.joinToString("") + "b"
        val source = "Body of the message.\n\n[visit]($url)\n\n```kotlin\n  a  \n\tb\n```"
        render(examples.first().copy(content = ItemContent.Agent("Agent", null, source, false)))
        await(hasText("kotlin"))
        compose.onNodeWithContentDescription("Copy code").performClick()
        assertEquals("  a  \n\tb", copied())
        val activity = shadowOf(compose.activity)
        fun link() {
            text("visit").performTouchInput { click() }
            text(revealHidden(url).text).assertExists()
            assertNull(activity.nextStartedActivity)
        }
        link()
        text("Cancel").performClick()
        link()
        text("Open").performClick()
        val intent = activity.nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals(url, intent.dataString)
    }

    @Test
    fun wholeDiffStartsAfterTwoHundredInlineLinesAcrossFiles() {
        fun file(n: Int) =
            FileChange(
                ChangeKind.ADDED,
                "file$n",
                null,
                false,
                listOf(Hunk(1, 1, (1..101).map { DiffLine(LineKind.ADDED, "$n-$it") })),
                0,
            )
        show {
            androidx.compose.foundation.layout.Column(
                Modifier.verticalScroll(rememberScrollState())
            ) {
                ConversationDiff(Tool.Edit(listOf(file(1), file(2)), 0))
            }
        }
        compose.onNodeWithContentDescription("added 2-99").assertExists()
        compose.onNodeWithContentDescription("added 2-100").assertDoesNotExist()
        text("Show the whole diff").performScrollTo().performClick()
        tag("full-diff").performScrollToNode(hasContentDescription("added 2-101"))
        compose.onNodeWithContentDescription("added 2-101").assertIsDisplayed()
    }

    @Test
    fun hiddenCharactersAreMarkedOnlyInToolAndApprovalFieldsAndCopyKeepsTheOriginal() {
        val hidden = hiddenCharacters.joinToString("")
        val spoken = hiddenCharacters.joinToString("") { "hidden character U+%04X".format(it.code) }
        val output = ToolOutput("output$hidden", false)
        val change =
            FileChange(
                ChangeKind.RENAMED,
                "new$hidden",
                "old$hidden",
                false,
                listOf(Hunk(1, 1, listOf(DiffLine(LineKind.REMOVED, "line$hidden")))),
                0,
            )
        fun run(tool: Tool) = ItemContent.ToolRun(tool, ToolStatus.DONE, 1)
        fun request(details: RequestDetails) =
            ItemContent.Request("r", details, RequestOutcome.OPEN, null, null, null)
        fun approval(subject: ApprovalSubject) =
            request(RequestDetails.Approval("Allow?", null, subject, emptyList()))
        val edit = Tool.Edit(listOf(change), 0)
        val cases =
            listOf(
                run(Tool.Command("cmd$hidden", output, 5)) to "cmd",
                run(Tool.Read("read$hidden", null)) to "read",
                run(Tool.Search("query$hidden", "path$hidden", null, output)) to "query",
                run(Tool.Fetch("url$hidden", output)) to "url",
                run(Tool.Other("name$hidden", null, "input$hidden", output)) to "name",
                run(edit) to "old",
                approval(ApprovalSubject.Command("cmd$hidden")) to "cmd",
                approval(ApprovalSubject.ToolCall("name$hidden", "input$hidden")) to "name",
                approval(edit) to "old",
                request(RequestDetails.Trust("folder$hidden", null)) to "folder",
            )
        val index = mutableIntStateOf(0)
        val base = examples.first()
        show {
            key(index.intValue) {
                Shown(base.copy(content = cases[index.intValue].first))
            }
        }
        for ((i, pair) in cases.withIndex()) {
            compose.runOnIdle { index.intValue = i }
            val (content, field) = pair
            val trust = field == "folder"
            if (content is ItemContent.ToolRun || trust) {
                compose
                    .onNodeWithContentDescription("$field$spoken", substring = true)
                    .assertExists()
            }
            if (content is ItemContent.ToolRun && !content.startsOpen)
                tag("disclosure").performClick()
            assertTrue(
                compose
                    .onAllNodesWithText("$field$spoken", substring = true, useUnmergedTree = true)
                    .fetchSemanticsNodes()
                    .isNotEmpty()
            )
            when (field) {
                "query" ->
                    compose
                        .onNodeWithContentDescription("path$spoken", substring = true)
                        .assertExists()
                "name" -> text("input$spoken").assertExists()
                "old" -> {
                    compose.onNodeWithContentDescription("removed line$spoken").assertExists()
                    compose
                        .onAllNodesWithText("Renamed old$spoken → new$spoken")
                        .assertCountEquals(if (content is ItemContent.ToolRun) 2 else 1)
                }
                "cmd" ->
                    if (content is ItemContent.ToolRun) {
                        await(hasText("output$spoken"))
                        text("Exit 5").assertExists()
                        compose
                            .onNode(SemanticsMatcher.keyIsDefined(SemanticsActions.OnLongClick))
                            .performSemanticsAction(SemanticsActions.OnLongClick)
                        text("Copy").performClick()
                        assertEquals("output$hidden", copied())
                    }
            }
        }
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp-mdpi", fontScale = 1.5f)
    fun aWideFormulaHasItsOwnScrollAndItsOriginalWords() {
        val source = "\\[\n" + "x+".repeat(160) + "\\sqrt{y}\n\\]"
        render(examples.first().copy(content = ItemContent.Agent("A", null, source, false)))
        await(hasText(source))
        val axis =
            compose
                .onNodeWithTag("formula", useUnmergedTree = true)
                .fetchSemanticsNode()
                .config[SemanticsProperties.HorizontalScrollAxisRange]
        assertTrue(axis.maxValue() > 0)
    }

    @Test
    fun inlineFractionsFitBetweenTheSurroundingLines() {
        val source = "Above\nSee \\(\\frac{1}{2}\\) and \\(\\frac{\\frac{a}{b}}{c}\\)\nBelow"
        render(examples.first().copy(content = ItemContent.Agent("A", null, source, false)))
        await(hasText(source))
        val results = mutableListOf<TextLayoutResult>()
        text(source).performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
            assertTrue(it(results))
        }
        val layout = results.single()
        assertEquals(3, layout.lineCount)
        assertEquals(2, layout.placeholderRects.size)
        for (rect in layout.placeholderRects) {
            val bounds = checkNotNull(rect)
            assertTrue(bounds.top >= layout.getLineBottom(0))
            assertTrue(bounds.bottom <= layout.getLineTop(2))
        }
    }

    @Test
    @Config(qualifiers = "w360dp-h900dp-xhdpi", fontScale = 1.5f)
    fun aFractionOnlyEnlargesItsOwnWrappedLine() {
        val source =
            "Above\nNormal line\nSee \\(\\frac{\\frac{a}{b}}{c}\\)" +
                " followed by words that wrap onto several lines.".repeat(3)
        render(examples.first().copy(content = ItemContent.Agent("A", null, source, false)))
        await(hasText(source))
        val results = mutableListOf<TextLayoutResult>()
        text(source).performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
            assertTrue(it(results))
        }
        val layout = results.single()
        val line = layout.getLineForOffset(source.indexOf("\\("))
        assertEquals(2, line)
        assertTrue(line + 2 < layout.lineCount)
        fun height(index: Int) = layout.getLineBottom(index) - layout.getLineTop(index)
        val normal = height(1)
        val fraction = checkNotNull(layout.placeholderRects.single())
        assertTrue(fraction.height > normal)
        assertTrue(fraction.top >= layout.getLineBottom(line - 1))
        assertTrue(fraction.bottom <= layout.getLineTop(line + 1))
        for (i in line + 1 until layout.lineCount - 1) {
            assertEquals("Line $i", normal, height(i), 1f)
        }
    }

    @Test
    fun aFenceColoursTheWordsAndCopiesUnchangedCode() {
        val code = "  const n = 12"
        val source = "```javascript\n$code\n```"
        render(examples.first().copy(content = ItemContent.Agent("A", null, source, false)))
        await(hasText(code))
        text("javascript").assertExists()
        val words = text(code).fetchSemanticsNode().config[SemanticsProperties.Text].single()
        assertTrue(words.spanStyles.any { it.start == 2 && it.end == 7 })
        tag("copy-code").performClick()
        assertEquals(code, copied())
    }

    @Test
    @Config(qualifiers = "w480dp-h900dp-mdpi")
    fun widthsAreSharedAndFitTheWidestCellIncludingTheHeading() {
        val heading = "Long heading ".repeat(6).trim()
        val body = "ID | $heading | Unit\n--- | --- | ---\n1 | 2 | Longer body cell"
        render(examples.first().copy(content = ItemContent.Agent("A", null, body, false)))
        await(hasTestTag("markdown-table"))
        fun left(value: String) = text(value).getUnclippedBoundsInRoot().left
        assertEquals(left(heading), left("2"))
        assertEquals(left("Unit"), left("Longer body cell"))
        assertTrue(left("Unit") - left(heading) > left(heading) - left("ID"))
    }

    @Test
    fun wideTableScrollsWithoutMakingTheMessageScrollSideways() {
        val header = (1..30).joinToString("|") { "col$it" }
        val body = "$header\n" + List(30) { "---" }.joinToString("|") + "\n$header"
        render(examples.first().copy(content = ItemContent.Agent("A", null, body, false)))
        await(hasTestTag("markdown-table"))
        val axis =
            tag("markdown-table")
                .fetchSemanticsNode()
                .config[SemanticsProperties.HorizontalScrollAxisRange]
        assertTrue(axis.maxValue() > 0)
        compose
            .onAllNodesWithText("col30", substring = true)[0]
            .performScrollTo()
            .assertIsDisplayed()
    }

    @Test
    fun oneMegabyteLineStartsAtTheLeftAndScrollsToTheEnd() {
        val output = "begin" + "x".repeat(1024 * 1024 - 256) + "end"
        val tool = Tool.Command("test", ToolOutput(output, false), 0)
        render(examples.first().copy(content = ItemContent.ToolRun(tool, ToolStatus.DONE, 1)))
        tag("disclosure").performClick()
        await(hasTestTag("wide-line"))
        val first = compose.onNodeWithText("begin", substring = true)
        first.assertIsDisplayed()
        assertTrue(
            first.getUnclippedBoundsInRoot().right >
                tag("wide-line").getUnclippedBoundsInRoot().right
        )
        tag("wide-line").performScrollToIndex(lineChunks(output).lastIndex)
        compose.onNodeWithText("end", substring = true).assertIsDisplayed()
    }

    @Test
    fun plainMessagesAndQuestionsKeepTheOriginalCharacters() {
        val value = "before" + hiddenCharacters.joinToString("") + "after"
        val question =
            RequestDetails.Questions(listOf(Question(value, null, emptyList(), false, true)))
        val parts =
            listOf(
                ItemContent.User(value),
                ItemContent.Agent("A", null, value, false),
                ItemContent.Notice(value),
                ItemContent.Request("r", question, RequestOutcome.OPEN, null, null, null),
            )
        val rows = parts.mapIndexed { i, c ->
            conversationRows(listOf(examples.first().copy(id = "$i", content = c))).single()
        }
        show {
            Column {
                val cache = remember { MarkdownCache() }
                for (row in rows) ConversationItem(row, "fake", cache)
            }
        }
        compose.awaitNodes(hasText(value, substring = true), count = 4)
        compose.onNodeWithText("hidden character", substring = true).assertDoesNotExist()
    }

    @Test
    fun drawsANearMegabyteParagraphInBoundedPieces() {
        val length = mutableIntStateOf(8192)
        val item = examples.first()
        show {
            key(length.intValue) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    val body = "start" + "x".repeat(length.intValue) + "end"
                    val agent = ItemContent.Agent("A", null, body, false)
                    val row = conversationRows(listOf(item.copy(content = agent))).single()
                    ConversationItem(row, "fake", remember { MarkdownCache() })
                }
            }
        }
        fun checkPieces() {
            await(hasText("start", substring = true))
            val first = compose.onNodeWithText("start", substring = true)
            val last = compose.onNodeWithText("end", substring = true)
            first.assertIsDisplayed()
            assertTrue(
                first.fetchSemanticsNode().config[SemanticsProperties.Text].single().length <= 2048
            )
            last.performScrollTo().assertIsDisplayed()
        }
        checkPieces()
        compose.runOnIdle { length.intValue = 1024 * 1024 - 256 }
        checkPieces()
    }

    @Test
    fun displaysDeepQuotesAndListsAsTextAfterEightLevels() {
        val source = mutableStateOf("> ".repeat(9) + "end")
        val base = examples.first()
        show {
            key(source.value) {
                val item = base.copy(content = ItemContent.Agent("A", null, source.value, false))
                ConversationItem(
                    conversationRows(listOf(item)).single(),
                    "fake",
                    remember { MarkdownCache() },
                )
            }
        }
        await(hasText("> end"))
        for (depth in listOf(250, 3000)) for (prefix in listOf("> ", "- ")) {
            val body = prefix.repeat(depth) + "end"
            compose.runOnIdle { source.value = body }
            await(hasText(prefix.repeat(16), substring = true) and hasText("end", substring = true))
        }
    }

    @Test
    fun opensUppercaseAndMixedCaseLinksExactlyAsWritten() {
        val url = "HTTPS://example.org/Page"
        val mixed = "HTTPs://example.org/Other"
        render(
            examples
                .first()
                .copy(
                    content =
                        ItemContent.Agent("A", null, "[first]($url)\n\n[second]($mixed)", false)
                )
        )
        await(hasText("first"))
        for ((label, address) in listOf("first" to url, "second" to mixed)) {
            text(label).performTouchInput { click() }
            text(address).assertExists()
            text("Open").performClick()
            assertEquals(address, shadowOf(compose.activity).nextStartedActivity.dataString)
        }
    }

    @Test
    fun showsAndOpensTheOriginalReferenceAddress() {
        val url = "https://example.org/a\u202eb"
        val source = "[visit][r]\n\n[r]: <$url> \"title\""
        render(examples.first().copy(content = ItemContent.Agent("A", null, source, false)))
        await(hasText("visit"))
        text("visit").performTouchInput { click() }
        text(revealHidden(url).text).assertExists()
        text("Open").performClick()
        assertEquals(url, shadowOf(compose.activity).nextStartedActivity.dataString)
    }

    @Test
    fun drawsAndCopiesOnlyCodeInsideQuotesAndLists() {
        val hidden = hiddenCharacters.joinToString("")
        val source =
            "> ~~~\n> x()\n>\n>   y()\n> ~~~\n\n- ~~~\n  f()\n    g()\n  ~~~\n\n~~~\n$hidden\n~~~"
        render(examples.first().copy(content = ItemContent.Agent("A", null, source, false)))
        await(hasContentDescription("Copy code"))
        text(hidden).assertExists()
        for ((index, value) in listOf("x()\n\n  y()", "f()\n  g()", hidden).withIndex()) {
            text(value).assertExists()
            compose.onAllNodesWithContentDescription("Copy code")[index].performClick()
            assertEquals(value, copied())
        }
    }

    @Test
    fun wideDiffLinesStayOnOneRowInlineAndInTheWholeDiff() {
        val body = "begin" + "a".repeat(64000) + "end"
        val lines =
            listOf(DiffLine(LineKind.ADDED, body)) +
                List(200) { DiffLine(LineKind.CONTEXT, "context") }
        val file = FileChange(ChangeKind.ADDED, "path", null, false, listOf(Hunk(1, 1, lines)), 0)
        show {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                ConversationDiff(Tool.Edit(listOf(file), 0))
            }
        }
        fun checkLine(inDialog: Boolean) {
            val scope =
                if (inDialog) hasAnyAncestor(hasTestTag("full-diff"))
                else hasAnyAncestor(hasScrollAction())
            val first =
                compose.onNode(
                    hasText("+begin", substring = true) and scope,
                    useUnmergedTree = true,
                )
            val last =
                compose.onNode(hasText("end", substring = true) and scope, useUnmergedTree = true)
            val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
            first.performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
                assertTrue(it(layouts))
            }
            assertEquals(1, layouts.single().lineCount)
            assertEquals(first.getUnclippedBoundsInRoot().top, last.getUnclippedBoundsInRoot().top)
            assertTrue(
                last.getUnclippedBoundsInRoot().left > first.getUnclippedBoundsInRoot().right
            )
            if (inDialog) {
                val scroll =
                    compose.onNode(
                        hasAnyDescendant(hasTestTag("full-diff")) and
                            SemanticsMatcher.keyIsDefined(
                                SemanticsProperties.HorizontalScrollAxisRange
                            )
                    )
                val range =
                    scroll
                        .fetchSemanticsNode()
                        .config[SemanticsProperties.HorizontalScrollAxisRange]
                scroll.performSemanticsAction(SemanticsActions.ScrollBy) {
                    assertTrue(it(range.maxValue(), 0f))
                }
            } else last.performScrollTo()
            last.assertIsDisplayed()
            compose.onNode(hasContentDescription("added $body") and scope).assertExists()
        }
        checkLine(false)
        text("Show the whole diff").performScrollTo().performClick()
        checkLine(true)
    }

    @Test
    fun showsResultsBesideARunningSearch() {
        val search = Tool.Search("abc", null, 3, ToolOutput(null, false))
        render(
            examples.first().copy(content = ItemContent.ToolRun(search, ToolStatus.RUNNING, null))
        )
        text("3 results").assertIsDisplayed()
        compose.onNodeWithContentDescription("Searching abc, running, 3 results").assertExists()
    }
}
