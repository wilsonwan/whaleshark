@file:OptIn(InternalComposeTracingApi::class)

package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composer
import androidx.compose.runtime.CompositionTracer
import androidx.compose.runtime.InternalComposeTracingApi
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class ThreadLineMotionTest : ProjectChatFixture() {
    private val composed = mutableMapOf<String, Int>()

    @After
    fun stop() {
        Composer.setTracer(null)
    }

    private fun trace() =
        Composer.setTracer(
            object : CompositionTracer {
                override fun isTraceInProgress() = true

                override fun traceEventStart(key: Int, dirty1: Int, dirty2: Int, info: String) {
                    val name = info.substringBefore(' ').substringAfterLast('.')
                    if (info.startsWith("io.github.wilsonwan")) composed.merge(name, 1, Int::plus)
                }

                override fun traceEventEnd() = Unit
            }
        )

    @Test
    fun aThreadThatChangesDrawsOnlyItsLineAgain() = runTest {
        val threads = (1..200).map { thread("t$it", "Thread $it", "working") }
        val fake =
            open(
                (1..1000).map { seq ->
                    when {
                        seq == 1 -> ask(1, "Begin")
                        seq % 5 == 0 && seq / 5 <= 200 ->
                            line(seq, STARTED, "t${seq / 5}" to "Thread ${seq / 5}")
                        else -> say(seq, "Message $seq")
                    }
                },
                threads,
            )
        openChat()
        awaits { shows("timeline") }
        find("thread-line-${id("t199")}")
        trace()
        composed.clear()
        fake.change(thread("t199", "Thread 199", "waiting"))
        settle()
        assertEquals("Started the thread Thread 199, waiting on you", heard("t199"))
        assertEquals("$composed", 1, composed["ThreadLineRow"])
        for (part in
            listOf("Conversation", "ConversationItem", "AgentText", "UserText")) assertNull(
            "$part in $composed",
            composed[part],
        )
        composed.clear()
        fake.change(thread("t3", "Thread 3", "waiting"))
        settle()
        assertNull("$composed", composed["ThreadLineRow"])
        fake.publish("chat", say(1001, "One", streaming = true))
        settle()
        find("item-a1001")
        val shown = composed.toMap()
        composed.clear()
        fake.publish("chat", say(1001, "One and two", streaming = true, rev = 1002))
        settle()
        val items = composed["ConversationItem"] ?: 0
        assertTrue("$items items in $composed after $shown", items <= 1)
        assertNull("$composed", composed["ThreadLineRow"])
    }
}
