package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTextInput
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class TextSettingTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun unsavedTextStaysWithItsConnection() {
        var owner by mutableStateOf("a")
        compose.runOnUiThread {
            compose.activity.setContent {
                TextSetting(owner, "Branch name prefix", "prefix", "ws/", "", enabled = true) {}
            }
        }
        compose.onNodeWithTag("prefix").performTextInput("typed-")
        compose.onNodeWithTag("prefix").assertTextContains("typed-ws/")
        owner = "b"
        compose.waitForIdle()
        compose.onNodeWithTag("prefix").assertTextContains("ws/")
        compose.onNodeWithTag("prefix-save").assertDoesNotExist()
    }
}
