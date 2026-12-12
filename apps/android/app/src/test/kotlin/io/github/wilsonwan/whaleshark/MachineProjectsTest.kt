package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

class MachineProjectsTest {
    private lateinit var fake: FakeMachine
    private lateinit var worker: ComposerRulesTest.PausableWorker
    private lateinit var machine: MachineSessions
    private val projects
        get() = machine.projects

    private val connection
        get() = checkNotNull(machine.connection)

    private val directory
        get() = fake.directory.snapshot.value

    private val view
        get() = checkNotNull(projects.browser)

    private suspend fun TestScope.start() {
        fake = FakeMachine(backgroundScope)
        fake.folders[null] = folderResult()
        fake.folders["/home"] = folderResult()
        fake.folders["/next"] = folderResult("/next")
        fake.connect()
        worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        machine = MachineSessions(fake, "test", backgroundScope, MutableStateFlow(null), worker)
        testScheduler.runCurrent()
    }

    private fun TestScope.prepare(method: String): () -> Unit {
        if (method == "projects.add") {
            projects.browse()
            testScheduler.runCurrent()
            return { projects.add(view, connection, "/home") }
        }
        projects.open("p", fake.epoch)
        val sheet = checkNotNull(projects.editor)
        if (method == "projects.rename") {
            sheet.rename = Draft("Changed")
            return { projects.change(sheet, connection) }
        }
        return { projects.change(sheet, connection, ProjectTrust.TRUSTED) }
    }

    private val methods = listOf("projects.add", "projects.rename", "projects.setTrust")

    @Test
    fun everyWriteChecksEligibilityOnTheWorker() = runTest {
        for (method in methods) for (change in
            listOf("disconnect", "replace", "restart", "updated", "back")) {
            start()
            val tap = prepare(method)
            worker.paused = true
            tap()
            testScheduler.runCurrent()
            assertTrue(projects.adding || projects.busy("p"))
            when (change) {
                "disconnect" -> fake.drop()
                "replace" -> {
                    fake.drop()
                    fake.connect()
                }
                "restart" -> fake.restart()
                "updated" ->
                    launch {
                        fake.change(
                            FakeMachine.project(name = "Changed", path = "/home", trust = "trusted")
                        )
                    }
                "back" -> projects.back()
            }
            testScheduler.runCurrent()
            if (change == "restart") assertNull(projects.editor)
            worker.resume()
            testScheduler.runCurrent()
            assertFalse(projects.adding || projects.busy("p"))
            assertTrue("$method $change", fake.params(method).isEmpty())
            machine.cancel()
        }
    }

    @Test
    fun aLostReplyIsNeverRetried() = runTest {
        for (method in methods) {
            start()
            val tap = prepare(method)
            val gate = fake.hold(method)
            repeat(2) { tap() }
            testScheduler.runCurrent()
            fake.drop()
            testScheduler.runCurrent()
            fake.connect()
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(
                "The connection was lost. The outcome is unknown.",
                projects.editor?.error ?: view.addError,
            )
            assertEquals(1, fake.params(method).size)
            machine.cancel()
        }
    }

    @Test
    fun navigationsCancelTheWaitAndPreserveEditsAcrossRepliesAndReconnect() = runTest {
        start()
        val first = fake.hold("folders.list")
        projects.browse()
        testScheduler.runCurrent()
        val second = fake.hold("folders.list")
        view.navigate("/next")
        testScheduler.runCurrent()
        assertEquals(1, fake.cancelledListings)
        view.edit("~/different")
        second.complete(Unit)
        testScheduler.runCurrent()
        first.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("/next", view.listing(connection, directory)?.path)
        assertEquals("~/different", view.field.text)
        assertFalse(view.canAdd(connection, directory, "/next"))
        fake.drop()
        testScheduler.runCurrent()
        val gate = fake.hold("folders.list")
        fake.connect()
        testScheduler.runCurrent()
        assertNull(view.listing(connection, directory))
        assertEquals(3, fake.params("folders.list").size)
        assertEquals(fake.params("folders.list")[1], fake.params("folders.list").last())
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("~/different", view.field.text)
        view.edit("/next")
        assertTrue(view.canAdd(connection, directory, "/next"))
        val late = fake.hold("folders.list")
        view.retry()
        testScheduler.runCurrent()
        val old = view
        projects.back()
        projects.browse()
        testScheduler.runCurrent()
        assertEquals(2, fake.cancelledListings)
        late.complete(Unit)
        testScheduler.runCurrent()
        assertNull(old.listing(connection, directory))
        assertEquals("/home", view.listing(connection, directory)?.path)
    }

    @Test
    fun lateWritesNeverReplaceAnotherVisitOrMachine() = runTest {
        for (method in methods) {
            start()
            val tap = prepare(method)
            val gate = fake.hold(method)
            tap()
            testScheduler.runCurrent()
            while (projects.back()) {}
            val second = prepare(method)
            second()
            testScheduler.runCurrent()
            val original = machine
            val oldFake = fake
            start()
            prepare(method)
            gate.complete(Unit)
            testScheduler.runCurrent()
            for (owner in listOf(machine, original)) {
                val state = owner.projects
                assertNull(state.highlight)
                when (method) {
                    "projects.add" -> assertNotNull(state.browser)
                    "projects.rename" -> assertNotNull(state.editor?.rename)
                    else -> assertNotNull(state.editor)
                }
                owner.cancel()
            }
            assertEquals(1, oldFake.params(method).size)
            assertTrue(fake.params(method).isEmpty())
        }
    }

    @Test
    fun addWaitsForNoEventAndOnlyHighlightsTheReturnedId() = runTest {
        start()
        fake.publishProjects = false
        prepare("projects.add")()
        testScheduler.runCurrent()
        assertNull(projects.browser)
        assertEquals("added-3", projects.highlight)
        assertNull(directory.project("added-3"))
        fake.change(FakeMachine.project("added-3", "home", "/home"))
        testScheduler.runCurrent()
        assertEquals(1, directory.projects().count { it.id == projects.highlight })
        projects.browse()
        assertNull(projects.highlight)
        testScheduler.runCurrent()
        assertFalse(view.canAdd(connection, directory, "/home"))
    }

    @Test
    fun onlyTheDuplicateCodeTriggersAReadAndMessagesAreBounded() = runTest {
        start()
        val tap = prepare("projects.add")
        for (code in
            listOf(
                "too_many_projects",
                "not_a_folder",
                "permission_denied",
                "not_allowed",
                "not_found",
                "timed_out",
                "too_large",
                "unsupported",
                "new_error",
                "already_added",
            )) {
            fake.failNext("projects.add", code, "already_added\n\u0000" + "a".repeat(1100))
            tap()
            testScheduler.runCurrent()
            assertEquals("already_added ?" + "a".repeat(285), view.addError)
            assertEquals(if (code == "already_added") 2 else 1, fake.params("folders.list").size)
            assertEquals(code != "already_added", view.canAdd(connection, directory, "/home"))
        }
    }

    @Test
    fun pendingWritesAreScopedToAProjectAndTheBrowserValidatesTheListedPath() = runTest {
        start()
        fake.change(FakeMachine.project("q", "Other", "/q"))
        val tap = prepare("projects.rename")
        val gate = fake.hold("projects.rename")
        tap()
        testScheduler.runCurrent()
        projects.back()
        projects.change(checkNotNull(projects.editor), connection, ProjectTrust.TRUSTED)
        projects.open("q", fake.epoch)
        projects.change(checkNotNull(projects.editor), connection, ProjectTrust.TRUSTED)
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("q"), fake.params("projects.setTrust").single()["project"])
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("q", projects.editor?.id)
        projects.back()
        projects.browse()
        testScheduler.runCurrent()
        view.edit("/other")
        projects.add(view, connection, "/other")
        projects.add(view, connection, "/home")
        view.edit("/home")
        view.edit("/" + "x".repeat(4096))
        projects.add(view, connection, "/home")
        view.go()
        view.navigate("/" + "x".repeat(4096))
        testScheduler.runCurrent()
        assertEquals(1, fake.params("folders.list").size)
        assertTrue(fake.params("projects.add").isEmpty())
    }
}
