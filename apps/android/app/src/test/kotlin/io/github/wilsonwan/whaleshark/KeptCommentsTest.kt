package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class KeptCommentsTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val store
        get() = app.getSharedPreferences("line-comments", 0)

    private fun comment(text: String) =
        LineComment(1, "a.ts", LinePlace(true, 3, "let a", "UNSTAGED 0 2"), text)

    private fun wait(done: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5000
        while (!done() && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertTrue(done())
    }

    @Test
    fun theyStayUntilSentWithEveryKeyMasked() = runTest {
        val key = "ghp_" + "a1B2".repeat(9)
        val comments = KeptComments(backgroundScope, app)
        comments.keep("m", "s", listOf(comment("Not $key")))
        comments.keep("m", "t", listOf(comment("Other")))
        comments.keep("n", "s", listOf(comment("Third")))
        assertEquals("Not $key", comments.on("m", "s").single().text)
        wait { store.all.size == 3 }
        assertFalse(store.all.values.any { key in it.toString() })
        val again = KeptComments(backgroundScope, app).also { it.load() }
        assertEquals(comment("Third"), again.on("n", "s").single())
        assertTrue(again.on("m", "s").single().text.startsWith("Not ghp_••••"))
        again.keep("m", "s", emptyList())
        again.forget("n")
        wait { store.all.keys == setOf("m\nt") }
        assertEquals(emptyList<LineComment>(), again.on("n", "s"))
    }

    @Test
    fun thoseWrittenLongestAgoGoFirst() = runTest {
        var time = 0L
        val comments = KeptComments(backgroundScope, app) { time++ }
        repeat(60) { comments.keep("m", "s$it", listOf(comment("$it"))) }
        wait { store.all.size == 60 }
        val again = KeptComments(backgroundScope, app).also { it.load() }
        assertEquals(emptyList<LineComment>(), again.on("m", "s9"))
        assertEquals("10", again.on("m", "s10").single().text)
        wait { store.all.size == 50 }
    }
}
