package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextRange
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class PredictionTest : ConversationFixture() {
    private val suggested = "Run the tests again"

    private val message
        get() = compose.onNodeWithTag("message")

    private val use
        get() = compose.onNodeWithTag("use-suggestion")

    private fun suggesting(lastActivity: Int = 1, block: JsonObjectBuilder.() -> Unit = {}) =
        FakeMachine.session("s").sessionData {
            put("suggestion", suggested)
            put("lastActivity", lastActivity)
            block()
        }

    private fun draft() = message.fetchSemanticsNode().config[SemanticsProperties.EditableText].text

    private fun assertDraft(text: String) {
        assertEquals(text, draft())
        message.assert(
            SemanticsMatcher.expectValue(
                SemanticsProperties.TextSelectionRange,
                TextRange(text.length),
            )
        )
    }

    @Test
    fun anIdleEmptyComposerShowsTheSuggestionAndATapPutsItInTheDraftUnsent() = runTest {
        val machine = open(0) { change(suggesting()) }
        settle()
        text(suggested).assertExists()
        use.assertContentDescriptionEquals("Use the suggestion").performClick()
        settle()
        assertDraft(suggested)
        use.assertDoesNotExist()
        assertTrue(machine.params("sessions.send").isEmpty())
    }

    @Test
    fun typingAndATurnHideTheSuggestion() = runTest {
        val machine = open(0) { change(suggesting()) }
        settle()
        message.performTextReplacement("my own words")
        use.assertDoesNotExist()
        message.performTextReplacement("")
        use.assertExists()
        machine.change(suggesting { put("state", "working") })
        settle()
        use.assertDoesNotExist()
        machine.change(suggesting(2))
        settle()
        use.assertExists()
        machine.change(
            suggesting(3) {
                putJsonObject("request") {
                    put("id", "r")
                    put("kind", "approval")
                    put("at", 3)
                    put("seq", 1)
                }
            }
        )
        settle()
        use.assertDoesNotExist()
    }

    @Test
    fun aSwipeRightAcceptsAndASwipeLeftHidesItForTheTurn() = runTest {
        val machine = open(0) { change(suggesting()) }
        settle()
        message.performTouchInput { swipeLeft(startX = right * 0.8f, endX = left + width * 0.1f) }
        settle()
        use.assertDoesNotExist()
        assertEquals("", draft())
        machine.change(suggesting(2))
        settle()
        use.assertExists()
        message.performTouchInput { swipeRight(startX = left + width * 0.1f, endX = right * 0.8f) }
        settle()
        assertDraft(suggested)
        assertTrue(machine.params("sessions.send").isEmpty())
    }

    @Test
    fun dictationHidesTheSuggestionAndEachSessionKeepsItsOwn() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    suggesting(),
                    FakeMachine.session("other").sessionData { put("suggestion", "Ship it") },
                ),
            )
        val machine =
            MachineSessions(
                fake,
                "desk",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        fake.features = listOf("dictation")
        fake.connect()
        machine.selected.value = "s"
        testScheduler.runCurrent()
        val owner = checkNotNull(machine.composer)
        val epoch = owner.epoch
        val other = machine.composerFor("other", epoch)
        val session = checkNotNull(owner.session())
        assertEquals(suggested, owner.prediction(session))
        owner.dismissPrediction(session)
        assertNull(owner.prediction(session))
        assertEquals("Ship it", other.prediction(checkNotNull(other.session())))
        machine.dismissedPredictions.clear()
        machine.dictation.toggle(owner, checkNotNull(machine.connection), TestMicrophone()) {
            true
        }
        testScheduler.runCurrent()
        assertTrue(owner.dictating)
        assertNull(owner.prediction(session))
        machine.dictation.cancel(owner)
    }
}
