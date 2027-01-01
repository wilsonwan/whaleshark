package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.forge.PullTab
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class IssueProposalTest {
    private val key = DraftKey("office", null)
    private lateinit var machine: MachineSessions
    private lateinit var fake: FakeMachine
    private var active = true
    private var opened = 0
    private val drafts
        get() = machine.drafts

    private val form
        get() = machine.newSession

    private fun choices() =
        fake.directory.snapshot.value.let { form.choices(it, it.projectList("p")) }

    private suspend fun TestScope.issue(): IssueProposal {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.project("a/b", "Other"),
                    FakeMachine.session("s"),
                ),
            )
        fake.connect()
        machine =
            MachineSessions(
                fake,
                "office",
                backgroundScope,
                MutableStateFlow("p"),
                StandardTestDispatcher(testScheduler),
            )
        testScheduler.runCurrent()
        machine.forge.open("a/b", ForgeTab.ISSUES, "41")
        testScheduler.runCurrent()
        return IssueProposal(machine, machine.forge.store!!, { active }) { opened++ }
    }

    @Test
    fun anIssueCanReplaceTheCloneMessageOnlyAfterEdit() = runTest {
        val proposal = issue()
        form.open("p")
        testScheduler.runCurrent()
        machine.clones.write("clone", "Tables")
        form.edit("Check tides")
        val incoming = checkNotNull(machine.clones.incoming)
        assertTrue(incoming.send(choices()))
        form.close()
        proposal.prepare()
        testScheduler.runCurrent()
        assertTrue(checkNotNull(proposal.warning).contains("Edit"))
        assertNull(proposal.replace)
        assertTrue(fake.params("forge.startText").isEmpty())
        assertSame(incoming.waiting?.draft, form.draft)
        assertEquals("Check tides", form.draft.text)

        incoming.edit()
        assertNull(blocked(machine))
        proposal.prepare()
        testScheduler.runCurrent()
        checkNotNull(proposal.replace)()
        testScheduler.runCurrent()
        assertNull(machine.clones.incoming)
        assertTrue(form.start(machine.connection!!, choices()))
        testScheduler.runCurrent()
        val sent = fake.params("sessions.start").single()
        assertEquals(JsonPrimitive("a/b"), sent["project"])
        assertEquals(
            buildJsonObject {
                put("kind", "issue")
                put("number", 41)
            },
            sent["from"],
        )
    }

    @Test
    fun aPullReplacesAnEmptyCloneDraftWithItsBranchAndLink() = runTest {
        issue()
        machine.clones.write("clone", "Tables")
        fake.bases["a/b"] = PlaceSheetTest.bases(byDefault = false)
        val source = PullSource("acme", "widget", "team", "topic", "release")
        assertTrue(form.propose("a/b", "Review", StartedFrom(true, 42, source)))
        testScheduler.runCurrent()
        assertNull(machine.clones.incoming)
        assertEquals(Base.Remote("team", "topic"), choices().base)
        assertTrue(form.start(machine.connection!!, choices()))
        testScheduler.runCurrent()
        val sent = fake.params("sessions.start").single()
        assertEquals(JsonPrimitive("a/b"), sent["project"])
        assertEquals(source.json(), sent.getValue("from").jsonObject["source"])
    }

    @Test
    fun pullProposalKeepsAnUnfetchedBranchAndItsRepository() = runTest {
        issue()
        fake.bases["a/b"] = PlaceSheetTest.bases(byDefault = false)
        val source = PullSource("acme", "widget", "team", "topic", "release")
        assertTrue(form.propose("a/b", "Review", StartedFrom(true, 42, source)))
        testScheduler.runCurrent()
        assertEquals(Base.Remote("team", "topic"), form.worktree.base)
        form.worktree.choose(Base.Current)
        form.start(machine.connection!!, choices())
        testScheduler.runCurrent()
        val sent = fake.params("sessions.start").single()
        assertEquals(source.json(), sent.getValue("from").jsonObject["source"])
    }

    @Test
    fun clearingAPullRestoresTheFolderUnlessAWorktreeWasChosen() = runTest {
        for (chosen in listOf(false, true)) {
            issue()
            fake.bases["a/b"] = PlaceSheetTest.bases(byDefault = false)
            val source = PullSource("acme", "widget", "team", "topic", "release")
            assertTrue(form.propose("a/b", "Review", StartedFrom(true, 42, source)))
            testScheduler.runCurrent()
            assertTrue(form.worktree.worktree)
            if (chosen) form.worktree.choose(true)
            form.edit("")
            form.edit("New message")
            assertTrue(form.start(machine.connection!!, choices()))
            testScheduler.runCurrent()
            assertEquals(chosen, "worktree" in fake.params("sessions.start").single())
        }
    }

    @Test
    fun clearingAPullKeepsTheBranchChosenForTheWorktree() = runTest {
        for (suggested in listOf("main", "release")) {
            issue()
            fake.bases["a/b"] = PlaceSheetTest.bases(byDefault = false)
            val source = PullSource("acme", "widget", "origin", suggested, "trunk")
            assertTrue(form.propose("a/b", "Review", StartedFrom(true, 42, source)))
            testScheduler.runCurrent()
            form.worktree.choose(Base.Remote("origin", "release"))
            form.edit("")
            form.edit("New message")
            assertTrue(form.start(machine.connection!!, choices()))
            testScheduler.runCurrent()
            val sent = fake.params("sessions.start").single()
            assertEquals(
                PlaceSheetTest.remote("release"),
                sent["worktree"]?.jsonObject?.get("base"),
            )
        }
    }

    @Test
    fun clearingAProposalAfterRemovalStartsAFreshMessageInTheRemainingFolder() = runTest {
        issue().prepare()
        testScheduler.runCurrent()
        fake.removeProject("a/b")
        testScheduler.runCurrent()
        assertNull(choices().project)
        form.edit("")
        form.edit("New message")
        testScheduler.runCurrent()
        assertEquals("p", choices().project?.id)
        assertTrue(form.start(machine.connection!!, choices()))
        testScheduler.runCurrent()
        assertNull(fake.params("sessions.start").single()["from"])
    }

    @Test
    fun completeProposalAndFailedFirstSend() = runTest {
        val proposal = issue()
        val text = "🐋".repeat(16384)
        fake.forge.enqueue("startText", buildJsonObject { put("text", text) })
        repeat(2) { proposal.prepare() }
        testScheduler.runCurrent()
        assertEquals(1, opened)
        assertEquals(1, fake.params("forge.startText").size)
        assertEquals(text, choices().draft.text)
        assertEquals("a/b", choices().project!!.id)
        form.close()
        form.open("p")
        testScheduler.runCurrent()
        assertEquals("a/b", choices().project!!.id)
        assertTrue(fake.params("sessions.start").isEmpty())
        fake.failNext("sessions.send", "internal", "failed")
        form.start(machine.connection!!, choices())
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive("a/b"), fake.params("sessions.start").single()["project"])
        assertEquals(
            buildJsonObject {
                put("kind", "issue")
                put("number", 41)
            },
            fake.params("sessions.start").single()["from"],
        )
        assertEquals(text, drafts[DraftKey("office", checkNotNull(form.destination))].text)
        assertTrue(drafts[key].empty)
    }

    @Test
    fun warningsAndInterveningEdits() = runTest {
        val proposal = issue()
        drafts[key] = Draft(attempted = 100001)
        proposal.prepare()
        testScheduler.runCurrent()
        val replace = checkNotNull(proposal.replace)
        form.edit("later")
        replace()
        assertEquals("later", drafts[key].text)
        proposal.prepare()
        testScheduler.runCurrent()
        proposal.cancel()
        assertNull(proposal.replace)
        assertEquals("later", drafts[key].text)
        form.edit("")
        val gate = fake.hold("forge.startText")
        proposal.prepare()
        testScheduler.runCurrent()
        form.edit("changed")
        form.edit("")
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(drafts[key].empty)
        assertEquals(0, opened)
        assertNotNull(proposal.warning)
    }

    @Test
    fun noSlotAttachmentsAndPendingStart() = runTest {
        val proposal = issue()
        val slots = List(MOST_DRAFTS) { DraftKey("other", "s$it") }
        for (slot in slots) assertTrue(drafts.reserve(slot))
        proposal.prepare()
        testScheduler.runCurrent()
        assertTrue(drafts[key].empty)
        assertNotNull(proposal.warning)
        drafts.release(slots.first(), null)
        val original =
            Draft(
                "mine",
                attachments = listOf(Attachment("id", AttachmentKind.FILE, "file", 1, null)),
            )
        drafts[key] = original
        proposal.prepare()
        testScheduler.runCurrent()
        assertSame(original, drafts[key])
        assertTrue(proposal.warning!!.contains("attachments"))
        drafts[key] = Draft("starting")
        form.open("p")
        testScheduler.runCurrent()
        val gate = fake.hold("sessions.start")
        form.start(machine.connection!!, choices())
        testScheduler.runCurrent()
        proposal.prepare()
        assertNotNull(form.pending)
        assertEquals("starting", drafts[key].text)
        assertEquals(1, fake.params("forge.startText").size)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(0, opened)
    }

    @Test
    fun removalBetweenStartAndSendKeepsFirstMessage() = runTest {
        issue().prepare()
        testScheduler.runCurrent()
        val text = drafts[key].text
        val gate = fake.hold("sessions.start")
        form.start(machine.connection!!, choices())
        testScheduler.runCurrent()
        fake.removeProject("a/b")
        testScheduler.runCurrent()
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.send").isEmpty())
        assertEquals(text, drafts[DraftKey("office", checkNotNull(form.destination))].text)
    }

    @Test
    fun replacementRouteAndRemovedProject() = runTest {
        val proposal = issue()
        proposal.prepare()
        active = false
        testScheduler.runCurrent()
        assertEquals(0, opened)
        active = true
        proposal.prepare()
        testScheduler.runCurrent()
        val sent = choices()
        fake.removeProject("a/b")
        testScheduler.runCurrent()
        assertNull(choices().project)
        form.start(machine.connection!!, sent)
        testScheduler.runCurrent()
        assertTrue(fake.params("sessions.start").isEmpty())
        assertFalse(drafts[key].empty)
    }

    @Test
    fun links() {
        val start = "https://example.invalid/"
        val max = start + "🐋".repeat(2000 - start.length)
        assertEquals(max, githubLink(max))
        for (url in
            listOf(
                max + "a",
                "http://example.invalid",
                "https:///a",
                "https://me@example.invalid",
                "https://@example.invalid",
                "https://example.invalid:65536",
                start + " ",
                start + "\u0000",
                start + "\u0085",
                start + "\u00a0",
                start + "\u202e",
                start + "\uDB40\uDC01",
                start + "\\",
            )) assertNull(url, githubLink(url))
    }

    @Test
    fun workerRechecksProjectAndConnectionBeforeDispatch() = runTest {
        val worker = ComposerRulesTest.PausableWorker(StandardTestDispatcher(testScheduler))
        fake = FakeMachine(backgroundScope)
        fake.connect()
        machine = MachineSessions(fake, "office", backgroundScope, MutableStateFlow(null), worker)
        testScheduler.runCurrent()
        machine.forge.open("p", ForgeTab.ISSUES)
        testScheduler.runCurrent()
        val store = machine.forge.store!!
        worker.paused = true
        store.open("41")
        testScheduler.runCurrent()
        fake.drop()
        fake.connect()
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(fake.params("forge.issue").isEmpty())
        store.refresh()
        testScheduler.runCurrent()
        worker.paused = true
        store.prepare { _, _ -> fail() }
        testScheduler.runCurrent()
        fake.removeProject("p")
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(fake.params("forge.startText").isEmpty())
        assertTrue(store.state.value.retired)
    }

    @Test
    fun nestedNavigationRetiresReplacementEvenAfterBack() = runTest {
        issue()
        machine.forge.open("a/b", ForgeTab.PULLS, "42")
        testScheduler.runCurrent()
        val store = machine.forge.store!!
        form.edit("keep")
        for (file in listOf(true, false)) {
            store.section(if (file) PullTab.Files else PullTab.Activity)
            testScheduler.runCurrent()
            val proposal = IssueProposal(machine, store, { true }) { opened++ }
            proposal.prepare()
            testScheduler.runCurrent()
            val replace = checkNotNull(proposal.replace)
            if (file) store.openFile("lib/a")
            else store.check(store.state.value.selection.pull!!.checks.single())
            testScheduler.runCurrent()
            store.back()
            replace()
            assertEquals("keep", drafts[key].text)
            assertEquals(0, opened)
        }
    }

    @Test
    fun replacementRequiresOriginalViewAndConnection() = runTest {
        for (change in listOf("refresh", "closed", "connection", "inactive")) {
            val proposal = issue()
            form.edit("keep")
            proposal.prepare()
            testScheduler.runCurrent()
            val replace = checkNotNull(proposal.replace)
            proposal.prepare()
            testScheduler.runCurrent()
            assertEquals(1, fake.params("forge.startText").size)
            val store = machine.forge.store!!
            when (change) {
                "refresh" -> store.refresh()
                "closed" -> store.close()
                "connection" -> fake.disconnect(machine.connection!!.copy(connectionNumber = 99))
                "inactive" -> active = false
            }
            replace()
            assertEquals(change, "keep", drafts[key].text)
            assertEquals(change, 0, opened)
            machine.forge.close()
            testScheduler.runCurrent()
        }
    }

    @Test
    fun inactiveProposalNeverAsksToReplace() = runTest {
        val proposal = issue()
        form.edit("keep")
        val gate = fake.hold("forge.startText")
        proposal.prepare()
        testScheduler.runCurrent()
        active = false
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertNull(proposal.replace)
        assertEquals("keep", drafts[key].text)
        assertEquals(0, opened)
    }
}
