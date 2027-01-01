package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.hub.LinkedPicture
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val HOME = "22222222-2222-4222-8222-222222222222"
private val otherComputer = NamedComputer(HOME, "Home")

class SessionMovingTest {
    @Test
    fun restoredOriginalIgnoresOldCompletion() {
        val done = SessionMove.Done(otherComputer, "new")
        val row = session(SessionState.IDLE).copy(move = done, archivedAt = null)
        assertNull(row.completedMove)
        assertEquals(done, row.copy(archivedAt = 1L).completedMove)
    }

    private val stays = MoveStays(0, 0, 0, 0, 0, 0)
    private val repo = MoveRepository(3, 4, 1, 900_000_000, null, null)

    @Test
    fun onlyCountsTheCodeWhenItGoes() {
        val preview = MovePreview(100_000_000, repo, stays)
        assertEquals(MAX_SESSION_MOVE_BYTES, preview.total(true))
        assertEquals(100_000_000, preview.total(false))
        assertTrue(preview.copy(bytes = preview.bytes + 1).total(true) > MAX_SESSION_MOVE_BYTES)
        assertTrue(preview.summary(true).contains("3 commits not pushed\n5 changed files"))
        assertFalse(preview.summary(false).contains("files"))
        assertTrue(preview.leftBehind().contains("Files Git ignores"))
        assertFalse(preview.leftBehind().contains("terminal"))
        val plain = preview.copy(repository = null)
        assertEquals(plain.total(true), plain.bytes)
        assertFalse(plain.leftBehind().contains("Git"))
        assertTrue(plain.leftBehind().contains("summary"))
        assertTrue(plain.leftBehind().contains("Go back"))
    }

    @Test
    fun namesOnlyThingsThatStayAndNeverNamesIgnoredFiles() {
        val preview = MovePreview(20, repo.copy(ignored = 2), MoveStays(1, 2, 3, 4, 5, 6))
        val words = preview.leftBehind()
        for (item in
            listOf(
                "2 files Git ignores",
                "1 terminal",
                "2 previews",
                "3 background tasks",
                "4 side chats",
                "5 guest links",
                "6 automations",
            )) assertTrue(item, item in words)
        assertFalse("Git" in preview.copy(repository = repo.copy(ignored = 0)).leftBehind())
    }

    @Test
    fun bothSwitchesAndBothEndsOfTheLinkMatter() {
        val link = LinkedTo(HOME, "Home", "key", LinkedTo.OPEN, null)
        val here =
            ComputerLinkState(
                "hub",
                true,
                false,
                null,
                listOf(link),
                emptyList(),
                emptySet(),
                null,
            )
        val there =
            here.copy(
                uses = false,
                takes = true,
                to = emptyList(),
                from = listOf(LinkedFrom("here", "Here", "key", null)),
            )
        fun reason(a: ComputerLinkState = here, b: ComputerLinkState = there) =
            LinkedPicture(mapOf("here" to a, HOME to b)).moveObstacle("here", HOME)
        assertNull(reason())
        assertNotNull(reason(here.copy(uses = false)))
        assertNotNull(reason(b = there.copy(takes = false)))
        assertNotNull(reason(b = there.copy(hub = "elsewhere")))
        assertNotNull(reason(b = there.copy(from = emptyList())))
        assertNotNull(reason(here.copy(out = setOf(HOME))))
        assertNotNull(reason(here.copy(to = listOf(link.copy(state = LinkedTo.OTHER_KEY)))))
        assertNotNull(reason(here.copy(to = listOf(link.copy(state = LinkedTo.UNREACHABLE)))))
        assertEquals("Closed", reason(b = there.copy(closed = "Closed")))
    }

    @Test
    fun matchesTheSharedFolderEvenIfRenamedAndDoesNotConfuseDifferentRepositories() {
        val project = EntityData.Project("Demo", "/demo", null, sharedKey = "shared")
        assertTrue(project.matchesMove(project.copy(name = "Here", path = "/here")))
        assertFalse(project.matchesMove(project.copy(sharedKey = "different")))
        assertFalse(project.matchesMove(project.copy(withoutFolder = true)))
        val plain = project.copy(sharedKey = null)
        assertFalse(plain.matchesMove(plain.copy(apart = true)))
        assertFalse(plain.copy(apart = true).matchesMove(plain))
        assertTrue(plain.matchesMove(plain.copy(path = "/home/demo")))
        assertFalse(plain.matchesMove(plain.copy(path = "/home/other")))
        val clone = plain.copy(address = "https://github.com/owner/demo.git")
        assertFalse(clone.matchesMove(plain))
        assertFalse(plain.matchesMove(clone))
        assertTrue(clone.matchesMove(project.copy(sharedKey = "github.com/owner/demo")))
    }

    @Test
    fun changingAgentsUsesItsDefaultsAndNeverGuessesAnUnknownPermission() {
        val row =
            session(SessionState.IDLE)
                .copy(
                    mode = "ask",
                    model = "model",
                    thinkingLevel = "low",
                    fast = true,
                    ultracode = true,
                )
        assertEquals(
            MoveChoice("agent", "model", "low", PermissionMode.ASK, fast = true, ultracode = true),
            row.wantedForMove("agent", true),
        )
        assertEquals(
            MoveChoice("new", null, null, PermissionMode.ASK),
            row.wantedForMove("new", true),
        )
        assertEquals(
            MoveChoice("agent", "model", "low", PermissionMode.ASK),
            row.wantedForMove("agent", false),
        )
        assertNull(row.copy(mode = "later").wantedForMove("agent", true))
    }

    @Test
    fun listUsesShortMoveMessages() {
        val mb = 1024L * 1024
        assertEquals(
            "Moving to Home, 34 MB of 120 MB",
            SessionMove.Progress(otherComputer, MoveStep.SENDING, 34 * mb, 120 * mb).listWords(),
        )
        assertEquals(
            "Move failed",
            SessionMove.Failed(otherComputer, MoveReason.SPACE, "No room", null).listWords(),
        )
        assertEquals("Not sure it arrived", SessionMove.Unknown(otherComputer).listWords())
        assertEquals("Moved to Home", SessionMove.Done(otherComputer, "s").listWords())
    }

    @Test
    fun writingWaitsForArrivalOrReclaim() {
        for (step in MoveStep.entries) {
            val progress = SessionMove.Progress(otherComputer, step, 3, 9)
            assertTrue(progress.blocksWriting)
            val row = SessionRow("s", session(SessionState.IDLE).copy(move = progress), "Demo")
            assertTrue(row.choices(Section.SESSIONS).isEmpty())
            assertTrue(progress.statusWords().contains("3 B of 9 B"))
        }
        val unknown = SessionMove.Unknown(otherComputer)
        assertTrue(unknown.blocksWriting)
        assertTrue("two copies" in unknown.statusWords())
        val expired = SessionMove.Failed(otherComputer, MoveReason.TICKET, "Ticket expired.", null)
        assertEquals(
            "Home can no longer accept this move. The session is still here.",
            expired.statusWords(),
        )
        for (reason in MoveReason.entries - MoveReason.TICKET) {
            val failed = SessionMove.Failed(otherComputer, reason, "Stopped.", 42)
            assertFalse(failed.blocksWriting)
            assertEquals("Stopped. (42 B) The session is still here.", failed.statusWords())
        }
        assertFalse(SessionMove.Done(otherComputer, "new").blocksWriting)
    }

    @Test
    fun quotesGoEvenWithoutTextAndFilesStayWithANote() = runTest {
        val from = DraftKey("old", "s")
        val to = DraftKey("new", "s")
        val quote = Excerpt(ExcerptKind.QUOTE, "Agent", "before", AnswerPlace("a", 2))
        val file = Attachment("photo", AttachmentKind.IMAGE, "sea.png", 10, "image/png")
        for (text in listOf("", "hello")) {
            val drafts = Drafts()
            drafts[from] = Draft(text, attachments = listOf(file), excerpts = listOf(quote))
            drafts.moveText(from, to)
            assertEquals(listOf(quote), drafts[to].excerpts)
            assertTrue(drafts[from].excerpts.isEmpty())
            assertEquals(listOf(file), drafts[from].attachments)
            assertTrue(drafts[to].attachments.isEmpty())
            assertEquals("Uploaded files stayed in the old draft.", drafts.notes[to])
        }
    }

    @get:Rule val phone = TemporaryFolder()

    @Test
    fun completedMoveKeepsChangedWordsAndPreviousDraftOnceAcrossRestart() =
        moveAcrossRestart("Changed")

    @Test fun completedMoveKeepsPreviousDraftOnceAfterAnUnchangedEdit() = moveAcrossRestart(null)

    private fun moveAcrossRestart(change: String?) = runTest {
        val expected = if (change == null) "Previous draft" else "$change\n\nPrevious draft"
        val files = DraftFiles { phone.root }
        val from = DraftKey("office", "s")
        val to = DraftKey("home", "destination")
        val drafts = Drafts(files)
        drafts[from] = Draft("Previous draft")
        val original = Draft("Sent")
        assertTrue(drafts.beginEdit(from, "one", original, sent = true, original = original))
        if (change != null) drafts[from] = Draft(change)
        assertTrue(drafts.saveCurrent(from))

        drafts.moveText(from, to)
        assertEquals(expected, drafts[to].text)
        assertTrue(drafts[from].empty)
        assertNull(drafts.replaces(from))

        val restarted = Drafts(files)
        restarted.load()
        restarted.moveText(from, to)
        assertEquals(expected, restarted[to].text)
        assertTrue(restarted[from].empty)
        assertNull(restarted.replaces(from))
    }

    @Test
    fun writingBeforeTheOldComputerReconnectsDoesNotRepeatTheMove() = runTest {
        val files = DraftFiles { phone.root }
        val from = DraftKey("office", "s")
        val to = DraftKey("home", "destination")
        val drafts = Drafts(files)
        val file = Attachment("photo", AttachmentKind.IMAGE, "sea.png", 10, "image/png")
        drafts[from] = Draft("Previous", attachments = listOf(file))
        val original = Draft("Sent")
        assertTrue(drafts.beginEdit(from, "one", original, sent = true, original = original))
        drafts[from] = Draft("Changed")
        drafts.moveText(from, to)

        val restarted = Drafts(files)
        restarted.load()
        assertEquals("", restarted[from].text)
        restarted[to] = Draft(restarted[to].text + " more")
        restarted.moveText(from, to)
        assertEquals("Changed\n\nPrevious more", restarted[to].text)
        assertEquals(listOf(file), restarted[from].attachments)
        assertEquals("", restarted[from].text)
    }

    @Test
    fun completedMoveKeepsOnlyChangesToEarlierMessages() = runTest {
        val from = DraftKey("office", "s")
        val to = DraftKey("home", "destination")
        for (sent in listOf(false, true)) {
            for (changed in listOf(false, true)) {
                val drafts = Drafts()
                drafts[from] = Draft("Previous draft")
                val original = Draft("Earlier")
                assertTrue(drafts.beginEdit(from, "one", original, sent, original))
                if (changed) drafts[from] = Draft("Changed")
                drafts.moveText(from, to)
                assertEquals(
                    if (changed) "Changed\n\nPrevious draft" else "Previous draft",
                    drafts[to].text,
                )
                assertTrue(drafts.canEdit(from))
            }
        }
    }

    private class HeldDisk : CoroutineDispatcher() {
        private val held = ArrayDeque<Runnable>()

        override fun dispatch(context: CoroutineContext, block: Runnable) {
            held.add(block)
        }

        fun release() = held.removeFirst().run()
    }

    @Test
    fun theNewBoxTakesNoWordsWhileTheMovedDraftIsSaved() = runTest {
        val disk = HeldDisk()
        val drafts = Drafts(DraftFiles { phone.root }, storage = disk)
        val from = DraftKey("office", "s")
        val to = DraftKey("home", "destination")
        drafts[from] = Draft("unfinished")
        val move = launch { drafts.moveText(from, to) }
        testScheduler.runCurrent()
        assertTrue(drafts.reserved(to))
        drafts[to] = Draft("typed")
        assertTrue(drafts[to].empty)
        assertEquals("unfinished", drafts[from].text)
        disk.release()
        move.join()
        assertFalse(drafts.reserved(to))
        assertEquals("unfinished", drafts[to].text)
    }

    @Test
    fun wordsTypedInTheNewBoxBeforeTheMovedDraftIsSavedStay() = runTest {
        val disk = HeldDisk()
        val drafts = Drafts(DraftFiles { phone.root }, storage = disk)
        val from = DraftKey("office", "s")
        val to = DraftKey("home", "destination")
        val original = Draft("Sent")
        assertTrue(drafts.beginEdit(from, "one", original, sent = true, original = original))
        drafts[from] = Draft("Changed")
        val move = launch { drafts.moveText(from, to) }
        testScheduler.runCurrent()
        drafts[to] = Draft("typed")
        disk.release()
        testScheduler.runCurrent()
        disk.release()
        move.join()
        assertEquals("typed\n\nChanged", drafts[to].text)
    }

    @Test
    fun movesOnlyTheDraftWordsAndOnlyOnce() = runTest {
        val drafts = Drafts()
        val from = DraftKey("old", "one")
        val to = DraftKey("other", "two")
        drafts[from] = Draft("waiting")
        drafts[to] = Draft("also here")
        drafts.beginSend(from)
        drafts.moveText(from, to)
        assertEquals("waiting", drafts[from].text)
        drafts.finishSend(from)
        repeat(2) { drafts.moveText(from, to) }
        assertTrue(drafts[from].empty)
        assertEquals("also here\n\nwaiting", drafts[to].text)
    }

    @Test
    fun reuploadedFilesAndCommentsMergeOnceAndOversizedFilesStayNamed() = runTest {
        val drafts = Drafts()
        val from = DraftKey("old", "one")
        val to = DraftKey("new", "two")
        val file = Attachment("local", AttachmentKind.FILE, "notes.txt", 12, null)
        val chip = UploadChip(file)
        val big = UploadChip(file.copy(id = "large", name = "large.txt", size = 30_000_000))
        drafts[from] = Draft("one", chips = listOf(chip, big))
        assertTrue(drafts[from].moveSummary(true)!!.contains("large.txt"))
        drafts[to] = Draft("two")
        val line = Excerpt(ExcerptKind.CITED, "main.kt, line 9", "val a=1", comment = "Change this")
        repeat(2) {
            drafts.moveText(from, to, mapOf(chip to file.copy(id = "remote")), listOf(line))
        }
        assertEquals("two\n\none", drafts[to].text)
        assertEquals(listOf(line), drafts[to].excerpts)
        assertEquals("remote", drafts[to].attachments.single().id)
        assertEquals(listOf(big), drafts[from].chips)
    }

    @Test
    fun missingFolderFollowsTheReturnedProjectAndCancellationIgnoresALateClone() = runTest {
        val url = "https://example.org/team/demo.git"
        val sender = FakeMachine(backgroundScope)
        val receiver = FakeMachine(backgroundScope)
        val dispatcher = StandardTestDispatcher(testScheduler)
        val here =
            MachineSessions(sender, "office", backgroundScope, MutableStateFlow(null), dispatcher)
        val there =
            MachineSessions(receiver, "home", backgroundScope, MutableStateFlow(null), dispatcher)
        sender.features += SESSION_MOVE
        receiver.features += listOf(SESSION_MOVE, SHARED_PROJECTS)
        receiver.answers("clones.subscribe") { clonesOf() }
        receiver.answers("projects.bring") { buildJsonObject { put("clone", cloneId(1)) } }
        sender.answers("sessions.inspectMove") {
            buildJsonObject {
                put("state", "ready")
                put("bytes", 10)
                put("repository", JsonNull)
                putJsonObject("stays") {
                    for (field in
                        listOf(
                            "terminals",
                            "previews",
                            "background",
                            "sideChats",
                            "guestLinks",
                            "automations",
                        )) put(field, 0)
                }
            }
        }
        sender.answers("sessions.startMove") { buildJsonObject {} }
        receiver.answers("sessions.expectMove") { request ->
            buildJsonObject {
                put("state", "ready")
                put("ticket", "a".repeat(64))
                put("expires", System.currentTimeMillis() + 600000)
                put("chosen", request.getValue("wanted"))
            }
        }
        sender.connect()
        receiver.connect()
        testScheduler.runCurrent()
        val snapshot = sender.directory.snapshot.value
        val row = SessionRow("s", snapshot.session("s")!!.data as EntityData.Session, "Demo")
        val target =
            RowTarget(here, here.connection!!, snapshot.cursor!!.epoch, row, Section.SESSIONS)
        val plan =
            MovePreparation(
                target,
                there,
                there.connection!!,
                "11111111-1111-4111-8111-111111111111",
                MoveSelection(HOME, "", "fake", false),
                row.session.wantedForMove("fake", false)!!,
                emptyList(),
                address = url,
            )
        here.moving.prepare(plan)
        testScheduler.runCurrent()
        assertEquals(JsonPrimitive(url), receiver.params("projects.bring").single()["address"])
        here.moving.cancel("s")
        receiver.emit(Event(CLONES_CHANGED, clonesOf(cloneOf(url, cloneId(1), "done", "added"))))
        testScheduler.runCurrent()
        assertTrue(sender.params("sessions.startMove").isEmpty())
        receiver.failNext("projects.bring", "not_found", "No access")
        here.moving.prepare(plan)
        testScheduler.runCurrent()
        assertTrue(here.moving.failure("s")!!.message.contains("No access"))
        receiver.answers("projects.bring") { buildJsonObject { put("project", "added") } }
        here.moving.prepare(plan)
        testScheduler.runCurrent()
        assertEquals(
            JsonPrimitive("added"),
            receiver.params("sessions.expectMove").single()["project"],
        )
        assertEquals(1, sender.params("sessions.startMove").size)
    }

    @Test
    fun treatsUnknownMethodAsAnOlderServerForThisConnection() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.features += SESSION_MOVE
        fake.connect()
        val machine =
            MachineSessions(
                fake,
                "Old",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
            )
        val connection = checkNotNull(machine.connection)
        assertTrue(machine.moving.supports(connection))
        fake.failNext("sessions.inspectMove", ErrorCodes.UNKNOWN_METHOD, "Unknown method")
        val reply = machine.moving.ask(connection, SessionMoves.inspect("s"))
        assertTrue(reply is SessionResult.Failure)
        assertFalse(machine.moving.supports(connection))
        assertFalse(machine.moving.supports(connected))
    }
}

class SessionMoveScreenTest : ComputersFixture() {
    private fun row(step: String) =
        FakeMachine.session("s").sessionData {
            if (step == "done") put("archivedAt", 10)
            putJsonObject("move") {
                put("computer", HOME)
                put("name", "Home")
                put("step", step)
                when (step) {
                    "done" -> put("session", "destination")
                    "sending" -> {
                        put("bytes", 1)
                        put("total", 8)
                    }
                    "failed" -> {
                        put("reason", "stopped")
                        put("message", "You stopped the move.")
                    }
                }
            }
        }

    @Test
    fun movingWhileEditingShowsTheAttachmentNoticeOnlyOnce() = runTest {
        val machine =
            MachineSessions(
                FakeMachine(backgroundScope),
                "office",
                backgroundScope,
                MutableStateFlow(null),
            )
        val drafts = machine.drafts
        val from = DraftKey("office", "s")
        val to = DraftKey("home", "destination")
        val file = Attachment("photo", AttachmentKind.IMAGE, "sea.png", 10, "image/png")
        drafts[from] = Draft("Previous", attachments = listOf(file))
        val original = Draft("Sent")
        assertTrue(drafts.beginEdit(from, "one", original, sent = true, original = original))
        drafts[from] = Draft("Changed")
        val done =
            session(SessionState.IDLE)
                .copy(archivedAt = 1L, move = SessionMove.Done(otherComputer, "destination"))
        val office =
            HomeSource("office", "Office", MachineIcon.SERVER, null, snapshot("s" to done), machine)
        val home = HomeSource("home", "Home", MachineIcon.SERVER, null, snapshot(), computer = HOME)
        val activity = compose.activity
        compose.runOnUiThread { activity.setContent { MovedDrafts(listOf(office, home)) } }
        settle()
        assertEquals("Changed\n\nPrevious", drafts[to].text)
        assertNotNull(drafts.notes[to])
        drafts[to] = Draft("More words")
        assertNull(drafts.notes[to])
        assertTrue(drafts.beginEdit(to, "one", Draft("Sent"), sent = true))
        settle()
        drafts.dropEdit(to)
        settle()
        assertNull(drafts.notes[to])
    }

    @Test
    fun reviewDoesNotAcceptAndDeclineUsesTheOfferedId() = runTest {
        val offered =
            FakeMachine.session("s").sessionData {
                putJsonObject("moveProposal") {
                    put("id", HOME)
                    put("state", "offered")
                    put("reason", "Run a longer build")
                }
            }
        val fake =
            computers("Here" to listOf(FakeMachine.project(), offered)) {
                    features += listOf(SESSION_MOVE, SESSION_MOVE_PROPOSALS)
                    answers("sessions.decideMove") { buildJsonObject {} }
                }
                .getValue("Here")
        press("session-s")
        loaded("message")
        press("move-review")
        tag("move-settings").assertExists()
        tag("confirm-move").assertIsNotEnabled()
        dismissSheet()
        assertTrue(fake.params("sessions.decideMove").isEmpty())
        press("move-decline")
        val decision = fake.params("sessions.decideMove").single()
        assertEquals(JsonPrimitive(HOME), decision["id"])
        assertEquals(JsonPrimitive("decline"), decision["decision"])
    }

    @Test
    fun theArchivedOriginalCannotTakeMoreWordsAfterMoving() = runTest {
        val fake =
            computers("Here" to listOf(FakeMachine.project(), FakeMachine.session("s"))) {
                    features += SESSION_MOVE
                }
                .getValue("Here")
        press("session-s")
        loaded("message")
        fake.change(row("done"))
        settle()
        tag("unarchive").assertIsDisplayed()
        tag("message").assertDoesNotExist()
        fake.change(FakeMachine.session("s"))
        settle()
        tag("message").assertExists()
    }

    @Test
    fun aFailureCanBeClosedOrClearedBySending() = runTest {
        val fake =
            computers("Here" to listOf(FakeMachine.project(), row("failed"))) {
                    features += SESSION_MOVE
                }
                .getValue("Here")
        press("session-s")
        loaded("message")
        press("move-dismiss")
        tag("move-retry").assertDoesNotExist()
        fake.change(row("sending"))
        settle()
        fake.change(row("failed"))
        settle()
        tag("move-retry").assertExists()
        tag("message").performTextInput("stay")
        press("send")
        tag("move-retry").assertDoesNotExist()
    }

    @Test
    fun oneComputerOffersSettingsAndExistingMovesCanStillBeStoppedOrReclaimed() = runTest {
        val fake =
            computers("Here" to listOf(FakeMachine.project(), FakeMachine.session("s"))) {
                    features += SESSION_MOVE
                    answers("sessions.stopMove") { buildJsonObject {} }
                    answers("sessions.reclaimMove") { buildJsonObject {} }
                }
                .getValue("Here")
        more("s")
        press("menu-move")
        tag("move-settings").assertExists()
        tag("confirm-move").assertIsNotEnabled()
        dismissSheet()
        press("session-s")
        loaded("message")
        tag("message").performTextInput("draft")
        fake.change(row("sending"))
        settle()
        tag("message").assertDoesNotExist()
        press("move-stop")
        assertEquals(JsonPrimitive("s"), fake.params("sessions.stopMove").single()["session"])
        fake.change(row("unknown"))
        settle()
        tag("message").assertDoesNotExist()
        tag("move-stop").assertDoesNotExist()
        press("move-reclaim")
        assertEquals(JsonPrimitive("s"), fake.params("sessions.reclaimMove").single()["session"])
        fake.change(row("failed"))
        settle()
        tag("move-retry").assertExists()
        tag("message").assertTextContains("draft")
    }
}
