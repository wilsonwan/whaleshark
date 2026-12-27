package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.sessions.SessionResult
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
        get() = checkNotNull(projects.adder).folders

    private suspend fun TestScope.start(link: (FakeMachine) -> MachineLink = { it }) {
        fake = FakeMachine(backgroundScope)
        fake.folders[null] = folderResult()
        fake.folders["/home"] = folderResult()
        fake.folders["/next"] = folderResult("/next")
        fake.connect()
        worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        machine =
            MachineSessions(link(fake), "test", backgroundScope, MutableStateFlow(null), worker)
        testScheduler.runCurrent()
    }

    private fun TestScope.prepare(method: String): () -> Unit {
        if (method == "projects.add") {
            projects.add()
            testScheduler.runCurrent()
            return { projects.addShown(connection, "/home", emptyList()) }
        }
        projects.open("p", fake.epoch)
        val sheet = checkNotNull(projects.editor)
        if (method == "projects.rename") {
            sheet.rename = Draft("Changed")
            return { projects.rename(sheet, connection) }
        }
        return { projects.setTrust("p", ProjectTrust.TRUSTED) { sheet.error = it } }
    }

    private val methods = listOf("projects.add", "projects.rename", "projects.setTrust")

    @Test
    fun everyWriteChecksEligibilityOnTheWorker() = runTest {
        for (method in methods) for (change in
            listOf("disconnect", "replace", "restart", "updated", "back")) {
            if (method == "projects.setTrust" && change == "back") continue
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
        projects.add()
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
        projects.add()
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
                when (method) {
                    "projects.add" -> assertNotNull(state.adder)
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
    fun addingForAMoveLeavesAnUnfinishedDraftInItsFolder() = runTest {
        start()
        val form = machine.newSession
        form.open(null)
        form.edit("Work")
        form.close()
        projects.add(opensSession = false)
        testScheduler.runCurrent()
        projects.addShown(connection, "/home", emptyList())
        testScheduler.runCurrent()
        assertNull(projects.adder)
        assertFalse(projects.startsSession)
        form.open(null)
        assertEquals("p", form.choices(directory, directory.projectList(null)).project?.id)
        assertEquals(Origin("p"), machine.drafts.origin(DraftKey("test", null)))
    }

    @Test
    fun addingWaitsForTheProjectToBeListedBeforeItGoesThere() = runTest {
        start()
        fake.publishProjects = false
        prepare("projects.add")()
        testScheduler.runCurrent()
        assertTrue(projects.adding)
        assertFalse(projects.startsSession)
        fake.change(FakeMachine.project("added-3", "home", "/home"))
        testScheduler.runCurrent()
        assertNull(projects.adder)
        assertTrue(projects.startsSession)
        projects.add()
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
        projects.setTrust("p", ProjectTrust.TRUSTED) { fail(it) }
        projects.open("q", fake.epoch)
        projects.setTrust("q", ProjectTrust.TRUSTED) { fail(it) }
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("q"), fake.params("projects.setTrust").single()["project"])
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("q", projects.editor?.id)
        projects.back()
        projects.add()
        testScheduler.runCurrent()
        view.edit("/other")
        projects.addShown(connection, "/other", emptyList())
        projects.addShown(connection, "/home", emptyList())
        view.edit("/home")
        view.edit("/" + "x".repeat(4096))
        projects.addShown(connection, "/home", emptyList())
        view.go()
        view.navigate("/" + "x".repeat(4096))
        testScheduler.runCurrent()
        assertEquals(1, fake.params("folders.list").size)
        assertTrue(fake.params("projects.add").isEmpty())
    }

    @Test
    fun anUnconfirmedAddSurvivesServerRestart() = runTest {
        start()
        fake.publishProjects = false
        val gate = fake.hold("projects.add")
        prepare("projects.add")()
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        val warning = "The connection was lost. The outcome is unknown."
        assertEquals(warning, view.addError)
        fake.restart()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("/home", view.listing(connection, directory)?.path)
        assertEquals(warning, view.addError)
        view.navigate("/next")
        testScheduler.runCurrent()
        assertEquals(warning, view.addError)
        fake.change(FakeMachine.project("other", "home", "/elsewhere"))
        testScheduler.runCurrent()
        assertEquals(warning, view.addError)
        fake.change(FakeMachine.project("right", "Other name", "/home"))
        testScheduler.runCurrent()
        assertNull(view.addError)
        assertEquals(1, fake.params("projects.add").size)
    }

    @Test
    fun backingOutOfRenameKeepsTheLostReplyOnTheSameSheet() = runTest {
        start()
        fake.publishProjects = false
        val gate = fake.hold("projects.rename")
        prepare("projects.rename")()
        testScheduler.runCurrent()
        val sheet = checkNotNull(projects.editor)
        assertTrue(projects.back())
        fake.drop()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertSame(sheet, projects.editor)
        assertNull(sheet.rename)
        assertEquals("The connection was lost. The outcome is unknown.", sheet.error)
    }

    @Test
    fun aLostAddReplyCannotChangeAClosedBrowser() = runTest {
        start()
        val gate = fake.hold("projects.add")
        prepare("projects.add")()
        testScheduler.runCurrent()
        val closed = view
        projects.back()
        projects.add()
        testScheduler.runCurrent()
        fake.drop()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNotSame(closed, view)
        assertNull(closed.addError)
        assertNull(view.addError)
    }

    private class DirectoryLink(machine: FakeMachine) : MachineLink by machine {
        override var directory = machine.directory
    }

    @Test
    fun theEditorRejectsANewEpochEvenBeforeTheObserverRuns() = runTest {
        lateinit var link: DirectoryLink
        start { DirectoryLink(it).also { value -> link = value } }
        val replacement = FakeMachine(backgroundScope)
        replacement.restart()
        val tap = prepare("projects.rename")
        worker.paused = true
        tap()
        testScheduler.runCurrent()
        link.directory = replacement.directory
        assertNotNull(projects.editor)
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(fake.params("projects.rename").isEmpty())
        projects.observe()
        assertNull(projects.editor)
        projects.open("p", fake.epoch)
        assertNull(projects.editor)
    }

    @Test
    fun aPreviousLookupCannotFinishTheCurrentListing() = checkLateListing { _, previous ->
        view.receive(previous, connection, SessionResult.Failure("Out of date"))
    }

    @Test
    fun aListingFromAnotherConnectionIsIgnored() = checkLateListing { _, _ ->
        view.receive(view.lookup, connection.copy(), SessionResult.Failure("Out of date"))
    }

    @Test
    fun aListingFromAnEarlierEpochIsIgnored() = checkLateListing { link, _ ->
        val replacement = FakeMachine(backgroundScope)
        replacement.restart()
        link.directory = replacement.directory
        view.receive(view.lookup, connection, SessionResult.Failure("Out of date"))
        link.directory = fake.directory
    }

    private fun checkLateListing(deliver: suspend TestScope.(DirectoryLink, Int) -> Unit) =
        runTest {
            lateinit var link: DirectoryLink
            start { DirectoryLink(it).also { value -> link = value } }
            projects.add()
            testScheduler.runCurrent()
            val previous = view.lookup
            val gate = fake.hold("folders.list")
            view.navigate("/next")
            testScheduler.runCurrent()
            deliver(link, previous)
            assertTrue(view.loading)
            assertNull(view.error)
            assertEquals("/home", view.field.text)
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertFalse(view.loading)
            assertEquals("/next", view.field.text)
        }
}
