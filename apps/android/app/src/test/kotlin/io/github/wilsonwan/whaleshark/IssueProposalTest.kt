package io.github.wilsonwan.whaleshark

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
        fake.directory.snapshot.value.let { form.choices(it, it.sessionList("p")) }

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
        val slots = List(32) { DraftKey("other", "s$it") }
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
        store.prepare { fail() }
        testScheduler.runCurrent()
        fake.removeProject("p")
        testScheduler.runCurrent()
        worker.resume()
        testScheduler.runCurrent()
        assertTrue(fake.params("forge.startText").isEmpty())
        assertTrue(store.state.value.retired)
    }
}
