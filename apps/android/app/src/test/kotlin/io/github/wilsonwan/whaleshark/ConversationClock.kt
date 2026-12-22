package io.github.wilsonwan.whaleshark

import android.view.MotionEvent
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

@Implements(Dispatchers::class, isInAndroidSdk = false)
internal class ConversationClock {
    companion object {
        @JvmStatic
        @Implementation
        fun getDefault(): CoroutineDispatcher =
            (RuntimeEnvironment.getApplication() as ScriptedApp).conversationWorker

        fun rule() =
            createAndroidComposeRule<MainActivity>(
                ComposeUiTestConfig(effectContext = getDefault())
            )
    }
}

internal fun ComposeTestRule.awaitNodes(matcher: SemanticsMatcher, count: Int? = null) {
    val nodes = onAllNodes(matcher)
    try {
        mainClock.advanceTimeUntil(30_000) {
            val size = nodes.fetchSemanticsNodes().size
            if (count == null) size > 0 else size == count
        }
    } catch (timeout: ComposeTimeoutException) {
        val expected = if (count == null) "at least one node" else "exactly $count nodes"
        throw AssertionError("Expected $expected matching ${matcher.description}", timeout)
    }
}

/** Puts the open request away, so that the message box is there. */
internal fun ComposeTestRule.collapseRequest() {
    onNodeWithTag("request-top").performClick()
    onNodeWithTag("request").assertDoesNotExist()
}

internal fun ComposeTestRule.showRequest() {
    onNodeWithTag("request-line").performClick()
    onNodeWithTag("request").assertExists()
}

/** Closes the open menu the way a tap beside it does. */
internal fun ComposeTestRule.closeMenu() {
    val root = onNode(isPopup()).fetchSemanticsNode().root as ViewRootForTest
    val outside = MotionEvent.obtain(0, 0, MotionEvent.ACTION_OUTSIDE, 0f, 0f, 0)
    runOnUiThread { root.view.rootView.dispatchTouchEvent(outside) }
    onNode(isPopup()).assertDoesNotExist()
}
