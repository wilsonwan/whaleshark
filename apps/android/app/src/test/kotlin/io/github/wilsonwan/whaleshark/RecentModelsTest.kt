package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class RecentModelsTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val store
        get() = app.getSharedPreferences("recent-models", 0)

    private fun used(model: String, agent: String = "fake") =
        UsedModel(agent, model, "Name $model")

    private fun wait(done: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5000
        while (!done() && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertTrue(done())
    }

    private fun load(models: RecentModels) = runBlocking { models.load() }

    @Test
    fun theNewestComesFirstOnceAndTheOldestLeave() {
        val models = RecentModels()
        for (index in 0..12) models.use("m", used("$index"))
        models.use("m", used("5"))
        models.use("m", used("5", agent = "other"))
        val kept = models.on("m")
        assertEquals(listOf(used("5", "other"), used("5"), used("12")), kept.take(3))
        assertEquals(12, kept.size)
        assertFalse(used("0") in kept)
        assertTrue(models.on("other").isEmpty())
    }

    @Test
    fun eachConnectionKeepsItsOwnOnThePhoneUntilItIsRemoved() = runTest {
        val models = RecentModels(backgroundScope, app)
        load(models)
        models.use("m", used("a"))
        models.use("n", used("b"))
        wait { store.contains("m") && store.contains("n") }
        val again = RecentModels(backgroundScope, app).also(::load)
        assertEquals(listOf(used("a")), again.on("m"))
        assertEquals(listOf(used("b")), again.on("n"))
        again.forget("m")
        assertTrue(again.on("m").isEmpty())
        wait { !store.contains("m") }
        assertTrue(store.contains("n"))
    }

    @Test
    fun aModelUsedBeforeTheListIsReadJoinsIt() = runTest {
        val first = RecentModels(backgroundScope, app).also(::load)
        first.use("m", used("a"))
        wait { store.contains("m") }
        val early = RecentModels(backgroundScope, app)
        early.use("m", used("b"))
        load(early)
        assertEquals(listOf(used("b"), used("a")), early.on("m"))
        wait { "\"b\"" in store.getString("m", "")!! }
    }

    @Test
    fun aDamagedListIsEmpty() {
        for (text in listOf("{", "{}", "[1]", """[{"agent":"a"}]""")) {
            store.edit().putString("m", text).commit()
            assertTrue(RecentModels(null, app).also(::load).on("m").isEmpty())
        }
    }
}
