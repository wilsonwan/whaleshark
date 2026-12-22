package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composer
import androidx.compose.runtime.CompositionTracer
import androidx.compose.runtime.InternalComposeTracingApi
import androidx.compose.ui.test.*
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class StreamingTest : ConversationFixture() {
    private fun reply(revision: Int, text: String) = buildJsonObject {
        put("id", "reply")
        put("kind", "agent")
        put("seq", 7)
        put("rev", revision)
        put("author", "Agent")
        put("time", 1)
        put("model", JsonNull)
        put("streaming", true)
        put("text", text)
    }

    /** Counts each run of a composable of the app, by its name. */
    @OptIn(InternalComposeTracingApi::class)
    private suspend fun compositions(act: suspend () -> Unit): Map<String, Int> {
        val counts = mutableMapOf<String, Int>()
        val tracer =
            object : CompositionTracer {
                override fun traceEventStart(key: Int, dirty1: Int, dirty2: Int, info: String) {
                    counts.merge(info.substringBefore(' ').substringAfterLast('.'), 1, Int::plus)
                }

                override fun traceEventEnd() {}

                override fun isTraceInProgress() = true
            }
        compose.runOnIdle { Composer.setTracer(tracer) }
        try {
            act()
        } finally {
            compose.runOnIdle { Composer.setTracer(null) }
        }
        return counts
    }

    @Test
    fun aNewWordDrawsOnlyTheMessageItBelongsToAnew() = runTest {
        val machine = open(6)
        val words = List(20) { "word$it" }
        machine.publish("s", reply(8, words.first()))
        settle()
        await(hasText(words.first()))
        text("message 6").assertIsDisplayed()
        val counts = compositions {
            for (count in 2..words.size) {
                val body = words.take(count).joinToString(" ")
                machine.publish("s", reply(8 + count, body))
                settle()
                await(hasText(body))
            }
        }
        val changes = words.size - 1
        assertNull(counts["UserText"])
        assertTrue("$counts", counts.getValue("Markdown") >= changes)
        assertTrue("$counts", counts.getValue("ConversationItem") <= changes)
        assertNull(counts["Composer"])
        assertNull(counts["Header"])
    }
}
