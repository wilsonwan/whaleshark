package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.ComposeTestRule
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Test
import org.robolectric.annotation.Config

private const val QUIET = 60

/** Sends messages to the session [id] of the [machine], whose frames pass one by one. */
private class Exchange(
    private val compose: ComposeTestRule,
    private val machine: FakeMachine,
    private val id: String,
    private var seq: Int,
    private val session: (state: String) -> JsonObject,
    private val finishWork: () -> Unit,
) {
    val box = compose.onNodeWithTag("message")
    val jump = compose.onNodeWithTag("jump-latest")

    fun row(name: String) = compose.onNodeWithTag("item-$name")

    fun pass(frames: Int = 1) =
        repeat(frames) {
            finishWork()
            compose.mainClock.advanceTimeByFrame()
        }

    suspend fun byFrames(block: suspend () -> Unit) {
        compose.mainClock.autoAdvance = false
        try {
            block()
        } finally {
            compose.mainClock.autoAdvance = true
        }
    }

    private suspend fun publish(name: String, words: JsonObjectBuilder.() -> Unit): String {
        seq++
        machine.publish(
            id,
            buildJsonObject {
                put("id", "$name$seq")
                put("seq", seq)
                put("rev", seq)
                put("time", System.currentTimeMillis())
                words()
            },
        )
        return "$name$seq"
    }

    /** Presses Send, and returns when the server was asked. */
    fun send(text: String) {
        val before = machine.params("sessions.send").size
        box.performTextReplacement(text)
        pass()
        compose.onNodeWithTag("send").performClick()
        compose.waitUntil(10_000) {
            pass()
            machine.params("sessions.send").size > before
        }
    }

    suspend fun arrives(text: String): String {
        val name =
            publish("u") {
                put("kind", "user")
                put("text", text)
            }
        machine.change(session("working"))
        return name
    }

    /** Two answers that follow each other are of two models, so they stay two. */
    suspend fun answer(): String =
        publish("a") {
            put("kind", "agent")
            put("author", "Agent")
            put("model", "model-${seq % 2}")
            put("streaming", false)
            put("text", "Answer $seq")
        }

    suspend fun ends() {
        machine.change(session("done"))
        pass(QUIET)
    }

    /** Sends a message that gets [answers], each a frame after the one before. */
    suspend fun ask(text: String, answers: Int = 1) {
        send(text)
        val names = mutableListOf(arrives(text))
        repeat(answers) {
            pass()
            names += answer()
        }
        pass(QUIET)
        for (name in names) row(name).assertIsDisplayed()
        jump.assertDoesNotExist()
        ends()
        for (name in names) row(name).assertIsDisplayed()
        jump.assertDoesNotExist()
    }

    suspend fun askThreeTimes(answers: Int = 1) = byFrames {
        for (turn in 1..3) ask("Question $turn", answers)
        box.assertIsFocused()
    }

    /** The page is somewhere further up. */
    suspend fun askFromFurtherUp() {
        jump.assertIsDisplayed()
        byFrames {
            send("From further up")
            pass(QUIET)
            jump.assertDoesNotExist()
            val own = arrives("From further up")
            pass()
            val first = answer()
            pass()
            val second = answer()
            pass(QUIET)
            for (name in listOf(own, first, second)) row(name).assertIsDisplayed()
            jump.assertDoesNotExist()
        }
    }

    /** Reads the row [read] further up, where [goUp] leads, while more answers come. */
    suspend fun readWhileItAnswers(read: String, goUp: () -> Unit) {
        byFrames { ask("Question") }
        goUp()
        val top = row(read).fetchSemanticsNode().boundsInRoot.top
        byFrames {
            repeat(3) {
                answer()
                pass()
            }
            pass(QUIET)
        }
        assertEquals(top, row(read).fetchSemanticsNode().boundsInRoot.top)
        jump.assertContentDescriptionEquals("Jump to latest, 3 new")
    }
}

class SentMessageTest : ConversationFixture() {
    private suspend fun TestScope.exchange(): Exchange {
        val machine = open(40)
        machine.sends("sessions.send") { null }
        await(hasText("message 40"))
        return Exchange(
            compose,
            machine,
            "s",
            40,
            { state -> FakeMachine.session("s").sessionData { put("state", state) } },
        ) {
            repeat(2) {
                compose.waitForIdle()
                compose.mainClock.scheduler.runCurrent()
                testScheduler.runCurrent()
            }
            compose.waitForIdle()
            compose.mainClock.scheduler.runCurrent()
        }
    }

    @Test fun eachMessageAndItsAnswerAreShown() = runTest { exchange().askThreeTimes() }

    @Test fun aBurstOfAnswersIsFollowed() = runTest { exchange().askThreeTimes(answers = 4) }

    @Test
    fun sendingFromFurtherUpGoesToTheEndAndFollowsTheAnswer() = runTest {
        val exchange = exchange()
        timeline.performScrollToKey("u5")
        exchange.askFromFurtherUp()
    }

    @Test
    fun aReaderFurtherUpKeepsThePlaceWhileTheAnswerComes() = runTest {
        exchange().readWhileItAnswers("u10") { timeline.performScrollToKey("u10") }
    }

    @Test
    fun aMessageThatWaitsForTheEndMovesNothingAndOneThatDoesNotGoesToTheEnd() = runTest {
        val phone = PhoneSettings().apply { waitForEnd(true) }
        around = { content ->
            CompositionLocalProvider(LocalPhoneSettings provides phone) { content() }
        }
        val machine =
            open(40) {
                drop()
                keepsSettings()
                connect()
                capabilities("steer")
                change(conversation(state = "working"))
                setQueue("s", emptyList())
                sends("sessions.send") { null }
            }
        await(hasText("message 40"))
        val send = compose.onNodeWithTag("send")
        timeline.performScrollToKey("u5")
        val place = text("message 5").getUnclippedBoundsInRoot().top
        compose.onNodeWithTag("message").performTextReplacement("later")
        send.assertContentDescriptionEquals("Send when done").performClick()
        settle()
        assertEquals(place, text("message 5").getUnclippedBoundsInRoot().top)
        compose.runOnIdle { phone.waitForEnd(false) }
        compose.onNodeWithTag("message").performTextReplacement("now")
        send.assertContentDescriptionEquals("Send now").performClick()
        settle()
        text("message 40").assertIsDisplayed()
        compose.onNodeWithTag("jump-latest").assertDoesNotExist()
    }
}

@Config(qualifiers = "w400dp-h900dp")
class SentProjectMessageTest : ProjectChatFixture() {
    private suspend fun TestScope.exchange(): Exchange {
        val machine =
            open((1..30).map { say(it, "Message $it\n\nof many") }) {
                shop()
                sends("sessions.send") { null }
            }
        openChat()
        return Exchange(compose, machine, "chat", 30, { member("chat", state = it) }) { settle() }
    }

    @Test fun eachMessageAndItsAnswerAreShown() = runTest { exchange().askThreeTimes() }

    @Test fun aBurstOfAnswersIsFollowed() = runTest { exchange().askThreeTimes(answers = 4) }

    @Test
    fun sendingFromFurtherUpGoesToTheEndAndFollowsTheAnswer() = runTest {
        val exchange = exchange()
        find("item-a5")
        exchange.askFromFurtherUp()
    }

    @Test
    fun aReaderFurtherUpKeepsThePlaceWhileTheAnswerComes() = runTest {
        exchange().readWhileItAnswers("a10") { find("item-a10") }
    }
}
