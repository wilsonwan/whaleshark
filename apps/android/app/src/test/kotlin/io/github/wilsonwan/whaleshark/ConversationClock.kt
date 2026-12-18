package io.github.wilsonwan.whaleshark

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
