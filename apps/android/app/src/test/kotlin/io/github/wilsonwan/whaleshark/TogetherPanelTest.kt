package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class TogetherPanelTest : ConversationFixture() {
    private fun tag(name: String) = compose.onNodeWithTag(name)

    private fun FakeMachine.answers() =
        params("sessions.answer").associate {
            val answer = it.getValue("answer").jsonObject
            it.getValue("request").jsonPrimitive.content to
                (answer["instead"] ?: answer.getValue("choice")).jsonPrimitive.content
        }

    private suspend fun FakeMachine.ask(
        seq: Int,
        from: Int = 374,
        change: JsonObjectBuilder.() -> Unit = {
            if (from == 374) put("reads", "/home/ada/types/file-$seq.ts")
        },
    ) {
        val item = example(from)
        publish(
            "s",
            item.changed {
                put("id", "ask-$seq")
                put("request", "r$seq")
                put("seq", seq)
                put("rev", seq)
                put("details", item.getValue("details").jsonObject.changed(change))
            },
        )
    }

    private suspend fun FakeMachine.needs(seq: Int) =
        change(
            FakeMachine.session("s").sessionData {
                put("state", "needs-you")
                putJsonObject("request") {
                    put("id", "r$seq")
                    put("kind", "approval")
                    put("at", 1)
                    put("seq", seq)
                }
            }
        )

    private suspend fun TestScope.reads(count: Int): FakeMachine {
        val machine =
            open(0) {
                drop()
                features = listOf(SAY_INSTEAD)
                connect()
            }
        for (seq in 1..count) machine.ask(seq)
        machine.needs(1)
        settle()
        return machine
    }

    @Test
    fun filesAskedAfterAJumpAppearTogether() = runTest {
        val machine = open(240)
        await(hasText("message 240"))
        sessions.place = SessionPlace("s", "u12", 12)
        repeat(12) { settle() }
        assertTrue(sessions.timeline.value!!.snapshot.value.detached)
        text("message 12").assertIsDisplayed()
        machine.ask(241)
        machine.ask(242)
        machine.needs(241)
        repeat(4) { settle() }
        tag("allow-files").assertTextContains("Allow 2")
    }

    @Test
    fun pendingFilesStayTogetherWhileReadingAnOldResult() = runTest {
        val machine = open(240)
        await(hasText("message 240"))
        machine.ask(241)
        machine.ask(242)
        machine.needs(241)
        settle()
        tag("allow-files").assertTextContains("Allow 2")
        sessions.place = SessionPlace("s", "u12", 12)
        repeat(12) { settle() }
        text("message 12").assertIsDisplayed()
        assertTrue(sessions.timeline.value!!.snapshot.value.detached)
        tag("allow-files").assertTextContains("Allow 2")
        machine.ask(243)
        settle()
        compose.mainClock.advanceTimeBy(ANSWER_DELAY + 100)
        tag("allow-files").assertTextContains("Allow 3").performClick()
        settle()
        assertEquals(setOf("r241", "r242", "r243"), machine.answers().keys)
        assertTrue(sessions.timeline.value!!.snapshot.value.openRequests.isEmpty())
        tag("allow-files").assertDoesNotExist()
    }

    @Test
    fun eachFileHasATickAndTheButtonCountsThem() = runTest {
        val machine = reads(3)
        text("Read 3 files outside the folder?").assertExists()
        tag("file-0")
            .assertIsOn()
            .assertTextContains("file-1.ts")
            .assertTextContains("/home/ada/types")
        tag("allow-files").assertTextContains("Allow 3")
        tag("file-1").performClick()
        settle()
        tag("file-1").assertIsOff()
        assertTrue(machine.answers().isEmpty())
        tag("allow-files").assertTextContains("Allow 2").performClick()
        settle()
        assertEquals(
            mapOf("r1" to "allow-once", "r2" to "deny", "r3" to "allow-once"),
            machine.answers(),
        )
        tag("request").assertDoesNotExist()
        await(hasContentDescription("You allowed reading 2 files and denied 1"))
        tag("record").performClick()
        settle()
        tag("files-sheet").assertExists()
        for (name in listOf("file-1.ts", "file-2.ts", "file-3.ts")) compose
            .onNode(hasText(name) and hasAnyAncestor(hasTestTag("files-sheet")))
            .assertExists()
    }

    @Test
    fun groupedReadsShowTheRequestedLinesAndPagesWithTheSharedRule() = runTest {
        val machine = open(0)
        val inputs =
            listOf(
                "/notes/a.txt" to """{"file_path":"/notes/a.txt","offset":12,"limit":7}""",
                "/notes/b.pdf" to """{"file_path":"/notes/b.pdf","pages":"4-6"}""",
            )
        val rule = "Read(/notes/" + "nested/".repeat(16) + "**)"
        val choices = example(371).getValue("details").jsonObject.getValue("choices").jsonArray
        for ((index, entry) in inputs.withIndex()) machine.ask(index + 1) {
            put("reads", entry.first)
            putJsonObject("subject") {
                put("kind", "tool")
                put("name", "Read")
                put("input", entry.second)
            }
            put("reason", "Session rules: $rule")
            putJsonArray("choices") {
                add(choices.first())
                add(choices[2].jsonObject.changed { put("words", "The rules shown on this card") })
                add(choices.last())
            }
        }
        machine.needs(1)
        settle()
        for ((_, input) in inputs) text(input).assertExists()
        tag("reach").performClick()
        settle()
        val scope = "For the rest of this session: $rule"
        tag("reach-1").assertTextContains(scope).performClick()
        settle()
        tag("reach").assert(hasStateDescription(scope))
        tag("allow-files").assertTextContains("Allow 2 for now")
        assertTrue(machine.answers().isEmpty())
    }

    @Test
    fun groupedReadsLeaveOutAnInputThatOnlyNamesTheFile() = runTest {
        val machine = open(0)
        val inputs =
            listOf(
                """{"action":"read","resources":["/notes/1.txt"]}""",
                """{"action":"read","resources":["/notes/2.txt"],"metadata":{}}""",
                """{"file_path":"/notes/3.txt"}""",
                """{"file_path":"/notes/4.txt","limit":7}""",
            )
        for ((index, input) in inputs.withIndex()) machine.ask(index + 1) {
            put("reads", "/notes/${index + 1}.txt")
            putJsonObject("subject") {
                put("kind", "tool")
                put("name", "read")
                put("input", input)
            }
        }
        machine.needs(1)
        settle()
        tag("allow-files").assertTextContains("Allow 4")
        for (input in inputs.dropLast(1)) text(input).assertDoesNotExist()
        text(inputs.last()).assertExists()
    }

    @Test
    fun denyRefusesAllAndNoTickLeavesNothingToAllow() = runTest {
        val machine = reads(2)
        for (row in 0..1) tag("file-$row").performClick()
        settle()
        tag("allow-files").assertIsNotEnabled()
        tag("deny-files").performClick()
        settle()
        assertEquals(mapOf("r1" to "deny", "r2" to "deny"), machine.answers())
    }

    @Test
    fun wordsRefuseAllAndGoWithTheLast() = runTest {
        val machine = reads(3)
        tag("instead").performTextInput("Use zod")
        tag("allow-files").assertDoesNotExist()
        tag("send-instead").performClick()
        settle()
        assertEquals(mapOf("r1" to "deny", "r2" to "deny", "r3" to "Use zod"), machine.answers())
        await(hasContentDescription("You denied reading 3 files: “Use zod”"))
        assertEquals("", checkNotNull(sessions.composer).draft.text)
    }

    @Test
    fun withdrawingTheLastFileReturnsTheWordsOnce() = runTest {
        val machine = reads(2)
        val first = machine.hold("sessions.answer")
        tag("instead").performTextInput("Use zod")
        tag("send-instead").performClick()
        settle()
        assertEquals(mapOf("r1" to "deny"), machine.answers())
        machine.change(FakeMachine.session("s"))
        machine.failNext("sessions.answer", "request_closed", "Closed.")
        settle()
        first.complete(Unit)
        settle()
        assertEquals(mapOf("r1" to "deny", "r2" to "Use zod"), machine.answers())
        assertEquals("Use zod", checkNotNull(sessions.composer).draft.text)
    }

    private suspend fun TestScope.switchBeforeTheFirstRefusal(): FakeMachine {
        val machine = reads(2)
        val first = machine.stall("sessions.answer")
        tag("instead").performTextInput("Use zod")
        tag("send-instead").performClick()
        settle()
        machine.change(FakeMachine.session("o"))
        sessions.selected.value = "o"
        settle()
        first.complete(Unit)
        settle()
        assertEquals(mapOf("r1" to "deny"), machine.answers())
        return machine
    }

    @Test
    fun unsentWordsReturnWhenBothFilesCloseWhileAway() = runTest {
        val machine = reads(2)
        tag("instead").performTextInput("Use zod")
        machine.change(FakeMachine.session("o"))
        sessions.selected.value = "o"
        settle()
        machine.needs(2)
        settle()
        machine.change(FakeMachine.session("s"))
        settle()
        sessions.selected.value = "s"
        settle()
        assertEquals("Use zod", checkNotNull(sessions.composer).draft.text)
    }

    @Test
    fun withdrawingTheLastFileWhileAwayReturnsTheWordsOnce() = runTest {
        val machine = switchBeforeTheFirstRefusal()
        machine.change(FakeMachine.session("s"))
        settle()
        sessions.selected.value = "s"
        settle()
        assertEquals("Use zod", checkNotNull(sessions.composer).draft.text)
    }

    @Test
    fun theLastFileKeepsTheWordsWhileAnotherConversationIsOpen() = runTest {
        switchBeforeTheFirstRefusal()
        sessions.selected.value = "s"
        settle()
        tag("instead").assertTextContains("Use zod")
        assertEquals("", checkNotNull(sessions.composer).draft.text)
    }

    @Test
    fun aCommandAndAWiderYesKeepTheirOwnCards() = runTest {
        val machine = reads(2)
        machine.ask(3, 373)
        machine.ask(4) {
            put("reads", "/etc/hosts")
            put("more", "Runs outside the sandbox")
        }
        settle()
        tag("file-2").assertDoesNotExist()
        tag("allow-files").assertTextContains("Allow 2").performClick()
        settle()
        assertEquals(setOf("r1", "r2"), machine.answers().keys)
        text("Run this command?").assertExists()
        tag("choice-0").assertExists()
    }

    @Test
    fun editsShowWhatWouldChange() = runTest {
        val machine = open(0)
        for (seq in 1..2) machine.ask(seq, 375)
        machine.needs(1)
        settle()
        tag("file-0-changes").assertExists()
        tag("file-1-changes").assertExists()
        tag("allow-files").assertTextContains("Allow 2")
    }

    @Test
    fun aRowThatJoinsWaitsUntilItCouldBeSeen() = runTest {
        val machine = reads(2)
        compose.mainClock.autoAdvance = false
        try {
            tag("allow-files").performTouchInput { down(center) }
            machine.ask(3)
            repeat(3) {
                testScheduler.runCurrent()
                compose.mainClock.advanceTimeByFrame()
            }
            tag("allow-files").assertTextContains("Allow 3").performTouchInput { up() }
            compose.mainClock.advanceTimeBy(ANSWER_DELAY - 300)
            tag("allow-files").performClick()
            compose.mainClock.advanceTimeBy(100)
            testScheduler.runCurrent()
            assertTrue(machine.answers().isEmpty())
            compose.mainClock.advanceTimeBy(ANSWER_DELAY)
            tag("allow-files").performClick()
            compose.mainClock.advanceTimeBy(100)
        } finally {
            compose.mainClock.autoAdvance = true
        }
        settle()
        assertEquals(setOf("r1", "r2", "r3"), machine.answers().keys)
    }

    @Test
    fun anAnswerThatFailedStaysToBeGivenAgain() = runTest {
        val machine = reads(2)
        machine.failNext("sessions.answer", "queue_full", "The queue is full.")
        tag("allow-files").performClick()
        settle()
        tag("request").assertExists()
        text("Read file-1.ts?").assertDoesNotExist()
        tag("choice-0").assertIsEnabled().performClick()
        settle()
        tag("request").assertDoesNotExist()
        assertEquals(3, machine.params("sessions.answer").size)
    }

    @Test
    @Config(qualifiers = "w320dp-h480dp-mdpi", fontScale = 2f)
    fun aSmallScreenWithLargeTextReachesEverything() = runTest {
        reads(3)
        for (part in listOf("file-0", "file-2", "instead", "deny-files", "allow-files")) tag(part)
            .performScrollTo()
            .assertIsDisplayed()
    }
}
