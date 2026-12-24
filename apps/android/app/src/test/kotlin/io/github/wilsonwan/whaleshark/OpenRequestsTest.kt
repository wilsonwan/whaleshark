package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.TimelineSnapshot
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Test

class OpenRequestsTest : ConversationFixture() {
    private fun waiting(vararg names: String) =
        TimelineSnapshot(
            items =
                names.mapIndexed { index, name ->
                    val seq = index + 1L
                    val details = RequestDetails.Secret("A key", null)
                    TimelineItem(
                        name,
                        seq,
                        seq,
                        1,
                        ItemContent.Request(name, details, RequestOutcome.OPEN, null, null, null),
                        1,
                    )
                }
        )

    @Test
    fun theFirstDrawingOfASessionAlreadyHasItsRequests() {
        val first = MutableStateFlow(waiting("a", "b"))
        val second = MutableStateFlow(waiting("c"))
        val shown = mutableStateOf(first)
        val drawn = mutableListOf<List<String>>()
        compose.runOnUiThread {
            compose.activity.setContent { drawn += openRequests(shown.value).map { it.id } }
        }
        compose.waitForIdle()
        assertEquals(listOf(listOf("a", "b")), drawn.distinct())

        compose.runOnUiThread { shown.value = second }
        compose.waitForIdle()
        assertEquals(listOf(listOf("a", "b"), listOf("c")), drawn.distinct())

        second.value = waiting("c", "d")
        compose.waitForIdle()
        assertEquals(listOf("c", "d"), drawn.last())
    }
}
