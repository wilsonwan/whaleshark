package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.PermissionMode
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
class KeptChoicesTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val store
        get() = app.getSharedPreferences("new-session", 0)

    private val model = KeptModel("fake", ModelChoice("big", "high", true), "preset", "start")
    private val mode = KeptMode(PermissionMode.ACCEPT_EDITS, "full-access", "start")

    private fun wait(done: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5000
        while (!done() && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertTrue(done())
    }

    @Test
    fun eachConnectionKeepsItsOwnOnThePhoneUntilItIsRemoved() = runTest {
        val choices = KeptChoices(backgroundScope, app).also { it.load() }
        choices.keep("m", Kept(model, mode))
        choices.keep("n", Kept(model = KeptModel("other", ModelChoice(), "")))
        wait { store.contains("m") && store.contains("n") }
        val again = KeptChoices(backgroundScope, app).also { it.load() }
        assertEquals(Kept(model, mode), again.on("m"))
        assertEquals(Kept(KeptModel("other", ModelChoice(), "")), again.on("n"))
        again.forget("m")
        assertEquals(Kept(), again.on("m"))
        wait { !store.contains("m") }
        assertTrue(store.contains("n"))
    }

    @Test
    fun aChoiceMadeBeforeLoadingWinsAndUnreadableOnesAreLeftOut() = runTest {
        KeptChoices(backgroundScope, app).also { it.load() }.keep("m", Kept(model, mode))
        wait { store.contains("m") }
        store
            .edit()
            .putString("broken", "[1")
            .putString("odd", """{"mode":{"mode":"x"}}""")
            .commit()
        val early = KeptChoices(backgroundScope, app)
        val other = KeptMode(PermissionMode.ASK, "full-access")
        early.keep("m", Kept(mode = other))
        early.load()
        assertEquals(Kept(model, other), early.on("m"))
        assertEquals(Kept(), early.on("broken"))
        assertEquals(Kept(), early.on("odd"))
    }
}
