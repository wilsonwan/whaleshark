package io.github.wilsonwan.whaleshark

import android.content.ContextWrapper
import android.content.SharedPreferences
import kotlinx.coroutines.test.StandardTestDispatcher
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
    fun fileRangesAndOlderDiffCommentsReopenTogetherWithTheRetryKey() = runTest {
        val place = LinePlace(false, 6, "  fee\n  rate", "6", 5, "file")
        val both = listOf(comment("Keep"), LineComment(2, "fee.ts", place, "Round it"))
        val comments = KeptComments(backgroundScope, app, StandardTestDispatcher(testScheduler))
        comments.keep("m", "s", both, "key")
        testScheduler.runCurrent()
        val again = KeptComments(backgroundScope, app).also { it.load() }
        assertEquals(both, again.on("m", "s"))
        assertEquals(commentsMessage(both) to "key", again.pending("m", "s"))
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
    fun aFailedWriteCanBeRetriedBeforeReopening() = runTest {
        val phone = CommentStorage(app)
        val comments = KeptComments(backgroundScope, phone, StandardTestDispatcher(testScheduler))
        val first = comment("First")
        comments.keep("m", "s", listOf(first))
        testScheduler.runCurrent()
        phone.full = true
        val both = listOf(first, comment("Second").copy(id = 2))
        comments.keep("m", "s", both)
        testScheduler.runCurrent()
        assertTrue(comments.unsaved("m", "s"))
        phone.full = false
        comments.keep("m", "s", comments.on("m", "s"))
        testScheduler.runCurrent()
        assertFalse(comments.unsaved("m", "s"))
        assertEquals(both, KeptComments(backgroundScope, app).also { it.load() }.on("m", "s"))
    }

    @Test
    fun noneMakesRoomForAnother() = runTest {
        val comments = KeptComments(backgroundScope, app)
        repeat(60) { comments.keep("m", "s$it", listOf(comment("$it"))) }
        wait { store.all.size == 60 }
        val again = KeptComments(backgroundScope, app).also { it.load() }
        repeat(60) { assertEquals("$it", again.on("m", "s$it").single().text) }
        assertEquals(60, store.all.size)
    }
}

internal class CommentStorage(app: ScriptedApp) : ContextWrapper(app) {
    var full = false

    override fun getSharedPreferences(name: String, mode: Int): SharedPreferences {
        val file = super.getSharedPreferences(name, mode)
        return object : SharedPreferences by file {
            override fun edit(): SharedPreferences.Editor {
                val editor = file.edit()
                return object : SharedPreferences.Editor by editor {
                    override fun apply() {
                        if (!full) editor.apply()
                    }

                    override fun commit() = !full && editor.commit()
                }
            }
        }
    }
}
