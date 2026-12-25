package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.text.TextLayoutResult
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.HostKeyQuestion
import io.github.wilsonwan.whaleshark.connection.LetInQuestion
import io.github.wilsonwan.whaleshark.connection.SignInQuestion
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class PromptDialogsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val queue = PromptQueue()

    private val answers = mutableListOf<Boolean>()

    private fun ask() {
        CoroutineScope(Dispatchers.Unconfined).launch {
            answers += queue.letIn(LetInQuestion("studio", "sam"))
        }
    }

    @Test
    fun askingToLetThePhoneInSaysWhatItCanThenDo() {
        compose.runOnUiThread { compose.activity.setContent { PromptDialogs(queue) } }
        for ((button, wanted) in listOf("let-phone-in" to true, "not-now" to false)) {
            answers.clear()
            compose.runOnUiThread { ask() }
            compose.onNodeWithText("Let this phone in without a password?").assertIsDisplayed()
            compose
                .onNodeWithText("connect to studio as sam at any time", substring = true)
                .assertTextContains("do everything there that this app can", substring = true)
                .assertTextContains("asked for it each time this phone connects", substring = true)
            assertEquals(emptyList<Boolean>(), answers)
            compose.onNodeWithTag(button).performClick()
            compose.waitForIdle()
            assertEquals(listOf(wanted), answers)
        }
    }

    @Test
    fun theFingerprintComesWithTheCommandThatShowsItOnTheComputer() {
        compose.runOnUiThread { compose.activity.setContent { PromptDialogs(queue) } }
        val files =
            mapOf(
                "ssh-ed25519" to "ssh_host_ed25519_key.pub",
                "ecdsa-sha2-nistp256" to "ssh_host_ecdsa_key.pub",
                "ssh-rsa" to "ssh_host_rsa_key.pub",
                "ssh-other" to null,
            )
        for ((type, file) in files) {
            val question =
                HostKeyQuestion("a", "studio", Address("work.example", 22), type, "SHA256:a")
            compose.runOnUiThread {
                queue.pending.value = listOf(Prompt.Trust(question, CompletableDeferred()))
            }
            compose.onNodeWithText("First connection to studio").assertIsDisplayed()
            compose.onNodeWithText("warns you if it ever changes", substring = true).assertExists()
            compose.onNodeWithText("SHA256:a", substring = true).assertDoesNotExist()
            compose.onNodeWithTag("trust-check").performClick()
            compose.onNodeWithTag("trust-fingerprint").assertTextContains("SHA256:a", true)
            val command = compose.onNodeWithText("ssh-keygen -lf", substring = true)
            if (file == null) command.assertDoesNotExist()
            else command.assertTextContains("/etc/ssh/$file", substring = true)
        }
    }

    private fun drawn(): String {
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithTag("answer").performSemanticsAction(
            SemanticsActions.GetTextLayoutResult
        ) {
            assertTrue(it(layouts))
        }
        return layouts.single().layoutInput.text.text
    }

    @Test
    fun aPasswordCanBeShownWhileItIsTyped() {
        compose.runOnUiThread { compose.activity.setContent { PromptDialogs(queue) } }
        fun ask(echo: Boolean) = compose.runOnUiThread {
            val question = SignInQuestion("studio", "Password:", echo, null)
            queue.pending.value = listOf(Prompt.Answer(question, CompletableDeferred()))
        }
        ask(echo = false)
        compose.onNodeWithTag("answer").performTextInput("whale")
        assertEquals("•••••", drawn())
        compose.onNodeWithTag("answer-show").assertTextEquals("Show").performClick()
        assertEquals("whale", drawn())
        compose.onNodeWithTag("answer-show").assertTextEquals("Hide").performClick()
        assertEquals("•••••", drawn())
        ask(echo = true)
        compose.onNodeWithTag("answer-show").assertDoesNotExist()
    }

    @Test
    fun aQuestionForAPasswordIsCalledThat() {
        compose.runOnUiThread { compose.activity.setContent { PromptDialogs(queue) } }
        val questions =
            listOf(
                SignInQuestion("studio", "Password for sam@studio", false, null) to "Password",
                SignInQuestion("studio", "(sam@studio) password:", false, null) to "Password",
                SignInQuestion("studio", "Verification code:", false, null) to "Answer",
                SignInQuestion("studio", "Keep the old password?", true, null) to "Answer",
            )
        for ((question, label) in questions) {
            compose.runOnUiThread {
                queue.pending.value = listOf(Prompt.Answer(question, CompletableDeferred()))
            }
            compose.onNodeWithTag("answer").assertTextEquals(label, "")
        }
    }
}
