package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class KeptShownOnlyTest {
    private val store
        get() = RuntimeEnvironment.getApplication().getSharedPreferences("shown-only", 0)

    private val atlas =
        ProjectFilter("shared:atlas", "Atlas", mapOf("laptop" to "a", "office" to "b"))
    private val both = HomeFilter("laptop", atlas)

    private fun TestScope.kept() =
        KeptShownOnly(
            backgroundScope,
            RuntimeEnvironment.getApplication(),
            StandardTestDispatcher(testScheduler),
        )

    private suspend fun TestScope.loaded() = kept().also { it.load() }

    private fun TestScope.stored(): Map<String, *> {
        testScheduler.runCurrent()
        return store.all
    }

    @Test
    fun theFilterOutlivesTheAppUntilNothingIsLimited() = runTest {
        val first = loaded()
        assertEquals(HomeFilter(), first.filter)
        first.choose(both)
        testScheduler.runCurrent()
        val second = loaded()
        assertEquals(both, second.filter)
        second.choose(HomeFilter(project = atlas))
        testScheduler.runCurrent()
        val third = loaded()
        assertEquals(HomeFilter(project = atlas), third.filter)
        third.choose(HomeFilter())
        assertEquals(emptyMap<String, Any>(), stored())
        assertEquals(HomeFilter(), loaded().filter)
    }

    @Test
    fun aChoiceMadeBeforeLoadingHasEndedWins() = runTest {
        loaded().choose(both)
        testScheduler.runCurrent()
        val kept = kept()
        kept.choose(HomeFilter("office"))
        assertEquals(HomeFilter("office"), kept.filter)
        kept.load()
        assertEquals(HomeFilter("office"), kept.filter)
        testScheduler.runCurrent()
        assertEquals(HomeFilter("office"), loaded().filter)
    }

    @Test
    fun whatItMeansBeforeLoadingHasEndedChangesNothing() = runTest {
        loaded().choose(both)
        testScheduler.runCurrent()
        val kept = kept()
        kept.follow(HomeFilter())
        kept.load()
        assertEquals(both, kept.filter)
    }

    @Test
    fun limitedToOneComputerItStillKnowsTheFolderOnTheOthers() = runTest {
        val kept = loaded()
        kept.choose(HomeFilter(project = atlas))
        val renamed = atlas.copy(name = "Atlas maps", places = mapOf("office" to "b"))
        kept.choose(HomeFilter("office", renamed.copy(name = "Atlas")))
        assertEquals(HomeFilter("office", atlas), kept.filter)
        kept.follow(HomeFilter("office", renamed))
        assertEquals(HomeFilter("office", atlas.copy(name = "Atlas maps")), kept.filter)
        kept.choose(HomeFilter(project = renamed))
        assertEquals(HomeFilter(project = atlas.copy(name = "Atlas maps")), kept.filter)
        kept.follow(HomeFilter(project = renamed))
        assertEquals(HomeFilter(project = renamed), kept.filter)
        val notes = ProjectFilter("shelf/n", "Notes", mapOf("shelf" to "n"))
        kept.choose(HomeFilter(project = notes))
        assertEquals(HomeFilter(project = notes), kept.filter)
    }

    @Test
    fun aRemovedConnectionGoesOutOfTheFilter() = runTest {
        val kept = loaded()
        kept.choose(both)
        kept.forget("shelf")
        assertEquals(both, kept.filter)
        kept.forget("laptop")
        val left = HomeFilter(project = atlas.copy(places = mapOf("office" to "b")))
        assertEquals(left, kept.filter)
        testScheduler.runCurrent()
        val early = kept()
        early.forget("office")
        early.load()
        assertEquals(HomeFilter(), early.filter)
        assertEquals(emptyMap<String, Any>(), stored())
    }

    @Test
    fun aValueThatCannotBeReadCountsAsNone() = runTest {
        for (text in
            listOf(
                "{",
                "[]",
                """{"connection":7}""",
                """{"connection":"laptop","folder":"atlas"}""",
                """{"connection":"laptop","folder":{"id":"a","name":"Atlas"}}""",
                """{"connection":"laptop","folder":{"id":"a","name":"Atlas","places":{"laptop":1}}}""",
            )) {
            store.edit().putString("filter", text).commit()
            assertEquals(text, HomeFilter(), loaded().filter)
            assertEquals(text, emptyMap<String, Any>(), stored())
        }
        store.edit().putInt("filter", 3).commit()
        assertEquals(HomeFilter(), loaded().filter)
    }

    @Test
    fun withoutStorageItHoldsWhileTheAppRuns() = runTest {
        val kept = KeptShownOnly()
        kept.load()
        kept.choose(both)
        assertEquals(both, kept.filter)
    }
}
