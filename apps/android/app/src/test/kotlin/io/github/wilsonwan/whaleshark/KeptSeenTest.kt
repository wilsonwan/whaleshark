package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class KeptSeenTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val store
        get() = app.getSharedPreferences("seen-changes", 0)

    private fun wait(done: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5000
        while (!done() && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertTrue(done())
    }

    @Test
    fun marksOutliveTheAppUntilTheyAreTakenBack() = runTest {
        val seen = KeptSeen(backgroundScope, app)
        seen.keep("m", "s", "a.ts", "1")
        seen.keep("m", "s", "b.ts", "2")
        seen.keep("n", "s", "a.ts", "3")
        wait { store.all.size == 2 && "b.ts" in store.all["m\ns"].toString() }
        val again = KeptSeen(backgroundScope, app).also { it.load() }
        assertEquals(mapOf("a.ts" to "1", "b.ts" to "2"), again.on("m", "s"))
        again.keep("m", "s", "a.ts", null)
        assertEquals(mapOf("b.ts" to "2"), again.on("m", "s"))
        again.keep("m", "s", "b.ts", null)
        again.forget("n")
        wait { store.all.isEmpty() }
        assertEquals(emptyMap<String, String>(), again.on("n", "s"))
    }

    @Test
    fun theSessionsMarkedLongestAgoGoFirst() = runTest {
        var time = 0L
        store.edit().putString("m\nbroken", "{").commit()
        val seen = KeptSeen(backgroundScope, app) { time++ }
        repeat(60) { seen.keep("m", "s$it", "a.ts", "$it") }
        wait { store.all.size == 61 }
        val again = KeptSeen(backgroundScope, app).also { it.load() }
        assertEquals(emptyMap<String, String>(), again.on("m", "s9"))
        assertEquals(mapOf("a.ts" to "10"), again.on("m", "s10"))
        wait { store.all.size == 50 }
    }
}
