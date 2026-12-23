package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class EndButtonTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val pressed = mutableListOf<String>()
    private val voice =
        EndAction(EndLook.VOICE, "Voice conversation", "talk") { pressed += "voice" }
    private val send =
        EndAction(EndLook.SEND, "Send", "send", effect = "end dictation and send") {
            pressed += "send"
        }
    private val shown = mutableStateOf(send)

    private fun show() {
        compose.runOnUiThread {
            compose.activity.setContent { WhalesharkTheme { EndButton(shown.value) } }
        }
        compose.waitForIdle()
    }

    private fun become(action: EndAction) {
        compose.runOnIdle { shown.value = action }
        compose.waitForIdle()
    }

    @Test
    fun aPressCountsForWhatWasShownWhenItBegan() {
        show()
        compose.onNodeWithTag("send").performTouchInput { down(center) }
        become(voice)
        compose.onNodeWithTag("send").performTouchInput { up() }
        compose.waitForIdle()
        assertEquals(listOf("send"), pressed)
        compose.onNodeWithTag("talk").assertExists()
    }

    @Test
    fun theSecondOfTwoQuickTapsDoesNotPressWhatCameInBetween() {
        show()
        compose.onNodeWithTag("send").performTouchInput { click() }
        become(voice)
        val talk = compose.onNodeWithTag("talk")
        talk.performTouchInput { click() }
        compose.waitForIdle()
        assertEquals(listOf("send", "send"), pressed)
        talk.performTouchInput {
            advanceEventTime(1000)
            click()
        }
        compose.waitForIdle()
        assertEquals(listOf("send", "send", "voice"), pressed)
    }

    @Test
    fun aScreenReaderHearsWhatAPressDoesAndWhyItCannot() {
        show()
        val click =
            compose.onNodeWithTag("send").fetchSemanticsNode().config[SemanticsActions.OnClick]
        assertEquals("end dictation and send", click.label)
        become(EndAction(EndLook.SEND, "Send", "send", disabled = "Enter a message.") {})
        compose
            .onNodeWithTag("send")
            .assertIsNotEnabled()
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    "Enter a message.",
                )
            )
    }
}
