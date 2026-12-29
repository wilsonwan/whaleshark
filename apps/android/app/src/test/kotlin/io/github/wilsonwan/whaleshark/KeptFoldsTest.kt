package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.ThreadGroup.ARCHIVED
import io.github.wilsonwan.whaleshark.ThreadGroup.IDLE
import io.github.wilsonwan.whaleshark.ThreadGroup.RESOLVED
import io.github.wilsonwan.whaleshark.ThreadGroup.REVIEW
import io.github.wilsonwan.whaleshark.ThreadGroup.WORKING
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class KeptFoldsTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val store
        get() = app.getSharedPreferences("project-folds", 0)

    private var time = 0L

    private fun TestScope.folds() =
        KeptFolds(backgroundScope, app, StandardTestDispatcher(testScheduler)) { ++time }

    private suspend fun TestScope.loaded() = folds().also { it.load() }

    private fun TestScope.stored(): Map<String, *> {
        testScheduler.runCurrent()
        return store.all
    }

    private fun put(vararg entries: Pair<String, String>) {
        store.edit().apply { for ((key, text) in entries) putString(key, text) }.commit()
    }

    private fun KeptFolds.fold(project: String, group: ThreadGroup, machine: String = "m") =
        keep(machine, project, group, open = false)

    private fun KeptFolds.open(project: String, group: ThreadGroup, machine: String = "m") =
        keep(machine, project, group, open = true)

    @Test
    fun whatIsFoldedOutlivesTheAppAndFinishedWorkIsAsAtFirst() = runTest {
        val folds = loaded()
        folds.fold("shop", IDLE)
        folds.fold("shop", REVIEW)
        folds.open("shop", RESOLVED)
        folds.fold("shop", ARCHIVED)
        assertEquals(true, folds.opened("m", "shop", RESOLVED))
        assertEquals(false, folds.opened("m", "shop", ARCHIVED))
        assertEquals(mapOf("m\nshop" to """{"at":2,"folded":["idle","review"]}"""), stored())
        val again = loaded()
        assertEquals(false, again.opened("m", "shop", IDLE))
        assertEquals(false, again.opened("m", "shop", REVIEW))
        for (group in listOf(WORKING, RESOLVED, ARCHIVED)) assertNull(
            again.opened("m", "shop", group)
        )
    }

    @Test
    fun projectsAndConnectionsStayApart() = runTest {
        val folds = loaded()
        folds.fold("shop", IDLE)
        folds.open("shop", RESOLVED)
        folds.fold("shop", REVIEW, machine = "n")
        testScheduler.runCurrent()
        for (one in listOf(folds, loaded())) {
            assertNull(one.opened("m", "garden", IDLE))
            assertNull(one.opened("m", "garden", RESOLVED))
            assertNull(one.opened("m", "shop", REVIEW))
            assertNull(one.opened("n", "shop", IDLE))
            assertNull(one.opened("n", "shop", RESOLVED))
            assertEquals(false, one.opened("n", "shop", REVIEW))
        }
    }

    @Test
    fun openingTheLastFoldedGroupRemovesTheEntry() = runTest {
        val folds = loaded()
        folds.fold("shop", IDLE)
        assertEquals(setOf("m\nshop"), stored().keys)
        folds.open("shop", IDLE)
        assertNull(folds.opened("m", "shop", IDLE))
        assertEquals(emptySet<String>(), stored().keys)
    }

    @Test
    fun anEntryThatCannotBeReadCountsAsMissing() = runTest {
        put(
            "m\nbroken" to "{",
            "m\nlist" to "[]",
            "m\nnames" to """{"at":1,"folded":"idle"}""",
            "m\nage" to """{"folded":["idle"]}""",
            "m\nshop" to """{"at":5,"folded":[7,null,{},"idle"]}""",
        )
        store.edit().putInt("m\nnumber", 3).commit()
        val folds = loaded()
        for (project in listOf("broken", "list", "names", "age", "number")) assertNull(
            project,
            folds.opened("m", project, IDLE),
        )
        assertEquals(false, folds.opened("m", "shop", IDLE))
        assertEquals(setOf("m\nshop"), stored().keys)
    }

    @Test
    fun anUnknownNameIsWrittenBack() = runTest {
        put("m\nshop" to """{"at":1,"folded":["later","idle"]}""")
        val folds = loaded()
        folds.fold("shop", REVIEW)
        folds.open("shop", IDLE)
        assertEquals("""{"at":2,"folded":["later","review"]}""", stored()["m\nshop"])
    }

    @Test
    fun theProjectsChangedLongestAgoGoFirst() = runTest {
        val folds = loaded()
        repeat(200) { folds.fold("p$it", IDLE) }
        folds.fold("p0", REVIEW)
        folds.fold("one more", IDLE)
        assertEquals(200, stored().size)
        assertNull(folds.opened("m", "p1", IDLE))
        val again = loaded()
        assertNull(again.opened("m", "p1", IDLE))
        assertEquals(false, again.opened("m", "p0", IDLE))
        again.fold("another", IDLE)
        assertEquals(200, stored().size)
        assertNull(again.opened("m", "p2", IDLE))
        assertEquals(false, again.opened("m", "p3", IDLE))
    }

    @Test
    fun aRemovedConnectionTakesItsChoicesWithIt() = runTest {
        val folds = loaded()
        for (machine in listOf("m", "m2")) {
            folds.fold("shop", IDLE, machine)
            folds.open("shop", RESOLVED, machine)
        }
        folds.forget("m")
        assertNull(folds.opened("m", "shop", IDLE))
        assertNull(folds.opened("m", "shop", RESOLVED))
        assertEquals(false, folds.opened("m2", "shop", IDLE))
        assertEquals(true, folds.opened("m2", "shop", RESOLVED))
        assertEquals(setOf("m2\nshop"), stored().keys)
    }

    @Test
    fun whatIsDoneBeforeTheStoredChoicesAreReadCounts() = runTest {
        put(
            "m\nshop" to """{"at":1,"folded":["review","working"]}""",
            "m\ngarden" to """{"at":2,"folded":["idle"]}""",
            "gone\nshop" to """{"at":3,"folded":["idle"]}""",
        )
        val folds = folds()
        folds.fold("shop", IDLE)
        folds.fold("shop", WORKING)
        folds.open("shop", WORKING)
        folds.open("shop", RESOLVED)
        folds.forget("gone")
        assertEquals(false, folds.opened("m", "shop", IDLE))
        assertEquals(3, stored().size)
        folds.load()
        assertEquals(false, folds.opened("m", "shop", IDLE))
        assertEquals(false, folds.opened("m", "shop", REVIEW))
        assertNull(folds.opened("m", "shop", WORKING))
        assertEquals(true, folds.opened("m", "shop", RESOLVED))
        assertEquals(false, folds.opened("m", "garden", IDLE))
        assertEquals(setOf("m\nshop", "m\ngarden"), stored().keys)
        assertEquals("""{"at":1,"folded":["review","idle"]}""", store.all["m\nshop"])
    }
}
