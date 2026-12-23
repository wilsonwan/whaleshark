package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import io.github.wilsonwan.whaleshark.connection.LetInQuestion
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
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
            assertEquals(emptyList<Boolean>(), answers)
            compose.onNodeWithTag(button).performClick()
            compose.waitForIdle()
            assertEquals(listOf(wanted), answers)
        }
    }
}
