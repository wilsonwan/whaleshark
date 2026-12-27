package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.BringWay
import io.github.wilsonwan.whaleshark.protocol.GITHUB_REPOSITORIES
import io.github.wilsonwan.whaleshark.protocol.SHARED_PROJECTS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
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
class ProjectsToBringTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val store
        get() = app.getSharedPreferences("projects-to-bring", 0)

    private val atlas = BringWay.Address("ssh://git@git.example:2222/acme/atlas.git")

    private fun wait(done: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5000
        while (!done() && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertTrue(done())
    }

    @Test
    fun aCloneOnAnotherComputerThatFailedWhileAwayWaitsForRetry() = runTest {
        val worker = StandardTestDispatcher(testScheduler)
        val fake = FakeMachine(backgroundScope, emptyList())
        fake.features = listOf(SHARED_PROJECTS, GITHUB_REPOSITORIES)
        fake.answers("clones.subscribe") { clonesOf() }
        var requests = 0
        fake.answers("projects.bring") { buildJsonObject { put("clone", cloneId(++requests)) } }
        fake.connect()
        suspend fun reopen(): MachineSessions {
            val list = ProjectsToBring(backgroundScope, app, worker).also { it.load() }
            return MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow(null),
                worker,
                toBring = list,
            )
        }
        val first = reopen()
        first.bringing.list.bring(listOf("office"), "Atlas", atlas)
        testScheduler.runCurrent()
        assertEquals(1, requests)
        first.cancel()
        val failure = BringFailure("Sign in first.", "authentication_failed")
        fake.answers("clones.subscribe") {
            clonesOf(
                cloneOf(
                    atlas.url,
                    cloneId(1),
                    "failed",
                    code = failure.code,
                    message = failure.message,
                )
            )
        }
        val again = reopen()
        testScheduler.runCurrent()
        assertEquals(1, requests)
        val entry = again.bringing.list.on("office").single()
        assertEquals(failure, entry.failure)
        again.bringing.again(entry)
        testScheduler.runCurrent()
        assertEquals(2, requests)
    }

    @Test
    fun whatWaitsAndTheTicksStayThroughARestart() = runTest {
        val first = ProjectsToBring(backgroundScope, app).also { it.load() }
        first.bring(listOf("office", "shelf"), "Atlas", atlas)
        first.bring(listOf("office"), "notes", BringWay.Folder("notes"))
        first.failed(first.on("shelf").single(), BringFailure("No room", "failed"))
        first.alsoOn("shelf", false)
        wait { store.all.size == 4 }
        val again = ProjectsToBring(backgroundScope, app).also { it.load() }
        assertEquals(first.all.value.toSet(), again.all.value.toSet())
        assertEquals("git.example/acme/atlas", again.on("shelf").single().key)
        assertEquals(BringFailure("No room", "failed"), again.on("shelf").single().failure)
        assertFalse(again.isAlsoOn("shelf", connected = true))
        assertTrue(again.isAlsoOn("office", connected = true))
        assertFalse(again.isAlsoOn("office", connected = false))
        again.forget("shelf")
        wait { store.all.size == 2 }
        assertTrue(again.on("shelf").isEmpty())
        assertTrue(again.isAlsoOn("shelf", connected = true))
    }

    @Test
    fun oneProjectWaitsOnceForEachComputer() = runTest {
        val list = ProjectsToBring()
        list.bring(listOf("office"), "Atlas", atlas)
        list.failed(list.all.value.single(), BringFailure("No room"))
        list.bring(listOf("office"), "Atlas", atlas)
        assertEquals(null, list.all.value.single().failure)
        list.stop(list.all.value.single())
        list.failed(Bringing("office", "git.example/acme/atlas", "Atlas", atlas), BringFailure("x"))
        assertTrue(list.all.value.isEmpty())
    }

    @Test
    fun whatIsNoAddressOrFolderNameIsNotKept() = runTest {
        val list = ProjectsToBring(backgroundScope, app).also { it.load() }
        for (bad in listOf("ext::sh -c x", "/srv/atlas", "-uevil", "file:///srv/a")) list.bring(
            listOf("office"),
            "Atlas",
            BringWay.Address(bad),
        )
        assertTrue(list.all.value.isEmpty())
        store
            .edit()
            .putString("waits office a", """{"machine":"office","name":"A","address":"ext::a"}""")
            .putString("waits office b", """{"machine":"office","name":"A","folder":"../b"}""")
            .putString("waits office c", "[1")
            .putString("waits office d", """{"machine":{},"name":"A","folder":"b"}""")
            .commit()
        assertTrue(ProjectsToBring(backgroundScope, app).also { it.load() }.all.value.isEmpty())
    }
}
