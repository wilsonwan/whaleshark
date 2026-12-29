package io.github.wilsonwan.whaleshark

import androidx.compose.ui.unit.dp
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class KeptOverviewsTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val store
        get() = app.getSharedPreferences("project-overviews", 0)

    private var time = 0L

    private fun TestScope.overviews() =
        KeptOverviews(backgroundScope, app, StandardTestDispatcher(testScheduler)) { ++time }

    private suspend fun TestScope.loaded() = overviews().also { it.load() }

    private fun TestScope.stored(): Map<String, *> {
        testScheduler.runCurrent()
        return store.all
    }

    private fun put(vararg entries: Pair<String, String>) {
        store.edit().apply { for ((key, text) in entries) putString(key, text) }.commit()
    }

    @Test
    fun aChoiceOutlivesTheApp() = runTest {
        val overviews = loaded()
        assertNull(overviews.open("m", "shop"))
        overviews.keep("m", "shop", open = true)
        overviews.keep("m", "garden", open = false)
        assertEquals(
            mapOf(
                "m\nshop" to """{"at":1,"open":true}""",
                "m\ngarden" to """{"at":2,"open":false}""",
            ),
            stored(),
        )
        val again = loaded()
        assertEquals(true, again.open("m", "shop"))
        assertEquals(false, again.open("m", "garden"))
        assertNull(again.open("n", "shop"))
        assertNull(again.open("m", "school"))
    }

    @Test
    fun withoutAChoiceTheWidthDecidesOnceTheFileWasRead() = runTest {
        val overviews = overviews()
        assertFalse(overviews.shows("m", "shop", 1280.dp))
        overviews.load()
        assertTrue(overviews.shows("m", "shop", 1000.dp))
        assertFalse(overviews.shows("m", "shop", 999.dp))
        overviews.keep("m", "shop", open = true)
        assertTrue(overviews.shows("m", "shop", 720.dp))
        overviews.keep("m", "shop", open = false)
        assertFalse(overviews.shows("m", "shop", 1920.dp))
    }

    @Test
    fun theProjectsChangedLongestAgoGoFirst() = runTest {
        val overviews = loaded()
        repeat(200) { overviews.keep("m", "p$it", open = false) }
        overviews.keep("m", "p0", open = true)
        overviews.keep("m", "one more", open = true)
        assertEquals(200, stored().size)
        assertNull(overviews.open("m", "p1"))
        val again = loaded()
        assertNull(again.open("m", "p1"))
        assertEquals(true, again.open("m", "p0"))
        again.keep("m", "another", open = true)
        assertEquals(200, stored().size)
        assertNull(again.open("m", "p2"))
        assertEquals(false, again.open("m", "p3"))
    }

    @Test
    fun aValueThatCannotBeReadCountsAsNeverChosen() = runTest {
        put(
            "m\nbroken" to "{",
            "m\nlist" to "[]",
            "m\nword" to """{"at":1,"open":"wide"}""",
            "m\nage" to """{"open":true}""",
            "m\nshop" to """{"at":5,"open":false,"later":1}""",
        )
        store.edit().putInt("m\nnumber", 3).commit()
        val overviews = loaded()
        for (project in listOf("broken", "list", "word", "age", "number")) assertNull(
            project,
            overviews.open("m", project),
        )
        assertEquals(false, overviews.open("m", "shop"))
        assertEquals(setOf("m\nshop"), stored().keys)
    }

    @Test
    fun aRemovedConnectionTakesItsChoicesWithIt() = runTest {
        val overviews = loaded()
        for (machine in listOf("m", "m2")) overviews.keep(machine, "shop", open = true)
        overviews.forget("m")
        assertNull(overviews.open("m", "shop"))
        assertEquals(true, overviews.open("m2", "shop"))
        assertEquals(setOf("m2\nshop"), stored().keys)
    }

    @Test
    fun aChoiceMadeBeforeTheFileWasReadCounts() = runTest {
        put(
            "m\nshop" to """{"at":1,"open":true}""",
            "m\ngarden" to """{"at":2,"open":true}""",
            "gone\nshop" to """{"at":3,"open":true}""",
        )
        val overviews = overviews()
        overviews.keep("m", "shop", open = false)
        overviews.forget("gone")
        assertEquals(3, stored().size)
        overviews.load()
        assertEquals(false, overviews.open("m", "shop"))
        assertEquals(true, overviews.open("m", "garden"))
        assertEquals(setOf("m\nshop", "m\ngarden"), stored().keys)
        assertEquals("""{"at":1,"open":false}""", store.all["m\nshop"])
    }
}
