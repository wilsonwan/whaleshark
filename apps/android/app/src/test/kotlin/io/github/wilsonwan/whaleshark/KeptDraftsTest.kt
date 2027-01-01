package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.snapshots.Snapshot
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class KeptDraftsTest {
    @get:Rule val phone = TemporaryFolder()

    private val folder
        get() = phone.root.resolve("drafts")

    private val inSession = DraftKey("office", "s")
    private val inNew = DraftKey("office", null)

    private fun kept() =
        folder.listFiles { file -> file.extension == "json" }.orEmpty().map(File::readText)

    private fun load() = Drafts(DraftFiles { phone.root }).also { runBlocking { it.load() } }

    private fun saveUntil(drafts: Drafts, done: () -> Boolean) = runBlocking {
        val saving = launch { drafts.keep() }
        withTimeout(5000) { while (!done()) delay(5) }
        saving.cancelAndJoin()
    }

    private fun file(id: String) =
        Attachment(id, AttachmentKind.FILE, "$id.txt", 12, "text/plain", null)

    private fun TestScope.owner(link: MachineLink, drafts: Drafts, name: String = "office") =
        MachineSessions(
                link,
                name,
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                drafts = drafts,
            )
            .also { testScheduler.runCurrent() }

    @Test
    fun interruptedComparisonIsKeptSeparatelyFromTheNextTask() = runBlocking {
        val drafts = load()
        drafts[inNew] = Draft("Compare")
        val row = checkNotNull(drafts.keepComparison(inNew, drafts[inNew]))
        drafts[inNew] = Draft("New task")
        assertTrue(drafts.saveCurrent(inNew))
        val again = load()
        again.finishComparison(inNew, row, restore = true)
        assertEquals("New task", again[inNew].text)
        assertEquals("Compare", again.kept(inNew).single().body.text)
        again[inNew] = Draft()
        again.finishComparison(inNew, row, restore = true)
        assertEquals("Compare", again[inNew].text)
        assertTrue(again.kept(inNew).isEmpty())
    }

    @Test
    fun anAcceptedSideQuestionLeavesNoWaitingSessionAfterRestart() = runBlocking {
        val drafts = load()
        val side = DraftKey("office", SIDE_CHAT_PREFIX + "s")
        drafts.beginQuestion(side, Draft("Why?"), java.util.UUID.randomUUID().toString())
        assertTrue(drafts.saveCurrent(side))
        val reopened = load()
        assertEquals(listOf("s"), reopened.waitingSessions("office"))
        reopened.finishQuestion(side, accepted = true)
        assertTrue(reopened.waitingSessions("office").isEmpty())
    }

    @Test
    fun aPendingSideQuestionStaysSeparateAfterRestart() = runBlocking {
        val drafts = load()
        val side = DraftKey("office", SIDE_CHAT_PREFIX + "s")
        val id = java.util.UUID.randomUUID().toString()
        drafts.beginQuestion(side, Draft("Why?"), id)
        drafts[side] = Draft("Next?")
        assertTrue(drafts.saveCurrent(side))
        val reopened = load()
        assertEquals(id, reopened.questionId(side))
        assertEquals("Next?", reopened[side].text)
        reopened.finishQuestion(side, accepted = false)
        assertEquals("Why?\nNext?", reopened[side].text)
    }

    @Test
    fun switchingOfflineCannotReviveASavedIssueOnReconnect() = runTest {
        val drafts = load()
        val home = DraftKey("home", null)
        drafts[home] = Draft("Fix #12")
        drafts.belongsTo(home, Origin("q", StartedFrom(false, 12)))
        assertTrue(drafts.saveCurrent(home))
        val again = load()
        val first = owner(FakeMachine(backgroundScope), again).newSession
        first.edit("Other work")
        val second = owner(FakeMachine(backgroundScope), again, "home").newSession
        second.takeOver(first, "office", null)
        assertTrue(again.saveCurrent(home))
        assertNull(load().origin(home)?.from)
    }

    @Test
    fun anImmediateSaveDuringAnExchangeKeepsBothMessages() = runTest {
        val drafts = load()
        val home = DraftKey("home", null)
        val first = owner(FakeMachine(backgroundScope), drafts).newSession
        val second = owner(FakeMachine(backgroundScope), drafts, "home").newSession
        first.edit("office words")
        second.edit("home words")
        saveUntil(drafts) { kept().size == 2 }
        second.exchangeText(first, "office")
        drafts.giveBack(inNew, Draft("offline"))
        assertTrue(drafts.saveCurrent(inNew))
        val reopened = load()
        assertEquals("home words\n\noffline", reopened[inNew].text)
        assertEquals("office words", reopened[home].text)
    }

    @Test
    fun undoAfterRestartTakesOnlyTheReturnedWordsAndFiles() = runBlocking {
        val drafts = load()
        val mine = file("mine")
        val added = file("returned")
        drafts[inSession] = Draft("prefix", attachments = listOf(mine))
        drafts.giveBack(inSession, Draft("question", attachments = listOf(added)), item = "u3")
        assertTrue(drafts.saveCurrent(inSession))
        val again = load()
        assertEquals("u3", again.returnedMessage(inSession)?.item)
        again[inSession] = again[inSession].edit("changed\n\nquestion", 100)
        again.takeBack(inSession)
        assertEquals("changed", again[inSession].text)
        assertEquals(listOf(mine), again[inSession].attachments)
    }

    @Test
    fun exchangedWordsLoseBothIssueLinksEvenWithoutAMatchingProject() = runTest {
        val drafts = load()
        val a = FakeMachine(backgroundScope, listOf(projectEntry("p", "First")))
        val b = FakeMachine(backgroundScope, listOf(projectEntry("q", "Second")))
        a.connect()
        b.connect()
        val first = owner(a, drafts).newSession
        val second = owner(b, drafts, "home")
        assertTrue(first.propose("p", "First words", StartedFrom(false, 11)))
        b.bases["q"] = PlaceSheetTest.bases(byDefault = false)
        val pull = StartedFrom(true, 12, PullSource("acme", "widget", "team", "topic", "release"))
        assertTrue(second.newSession.propose("q", "Second words", pull))
        testScheduler.runCurrent()
        assertEquals(Base.Remote("team", "topic"), second.newSession.worktree.base)
        second.newSession.takeOver(first, "office", null)
        testScheduler.runCurrent()
        assertNotEquals(Base.Remote("team", "topic"), second.newSession.worktree.base)
        assertEquals("First words", second.newSession.draft.text)
        assertEquals("Second words", first.draft.text)
        saveUntil(drafts) { kept().size == 2 }
        val reopened = load()
        assertEquals(Origin("p"), reopened.origin(inNew))
        assertEquals(Origin("q"), reopened.origin(DraftKey("home", null)))
        val snapshot = b.directory.snapshot.value
        val choices = second.newSession.choices(snapshot, snapshot.projectList(null))
        assertTrue(second.newSession.start(checkNotNull(second.connection), choices))
        testScheduler.runCurrent()
        assertFalse("from" in b.params("sessions.start").single())
    }

    @Test
    fun switchingToAnEmptyComputerKeepsTheSourceWhenSavingFails() = runTest {
        interruptedSwitch("")
    }

    @Test
    fun switchingBetweenTwoMessagesKeepsBothWhenTheSecondWriteFails() = runTest {
        interruptedSwitch("home words")
    }

    private suspend fun TestScope.interruptedSwitch(other: String) {
        val to = DraftKey("home", null)
        val drafts = load()
        val first = owner(FakeMachine(backgroundScope), drafts).newSession
        val second = owner(FakeMachine(backgroundScope), drafts, "home").newSession
        first.edit("office words")
        second.edit(other)
        assertTrue(drafts.saveCurrent(inNew))
        val blocked = folder.resolve(draftFileName(to))
        val before = phone.root.resolve("before")
        if (other.isNotEmpty()) {
            assertTrue(drafts.saveCurrent(to))
            assertTrue(blocked.renameTo(before))
        }
        assertTrue(blocked.mkdir())
        second.exchangeText(first, "office")
        saveUntil(drafts) { drafts.background.failed }
        assertTrue(blocked.delete())
        if (other.isNotEmpty()) assertTrue(before.renameTo(blocked))
        val reopened = load()
        assertEquals(setOf("office words", other), setOf(reopened[inNew].text, reopened[to].text))
    }

    @Test
    fun movingToFullStorageKeepsTheSavedSource() = runBlocking {
        val to = DraftKey("home", "other")
        val drafts = load()
        drafts[inSession] = Draft("keep these words")
        saveUntil(drafts) { kept().size == 1 }
        val blocked = folder.resolve(draftFileName(to))
        assertTrue(blocked.mkdir())
        drafts.moveText(inSession, to)
        assertTrue(to in drafts.notes)
        saveUntil(drafts) { drafts.background.failed || drafts[inSession].text.isNotEmpty() }
        assertEquals("keep these words", load()[inSession].text)
        assertTrue(blocked.delete())
        drafts.moveText(inSession, to)
        assertFalse(to in drafts.notes)
        saveUntil(drafts) { !folder.resolve(draftFileName(inSession)).exists() }
        assertEquals("keep these words", load()[to].text)
    }

    @Test
    fun restartingBetweenCopyAndRemovalDoesNotAppendTheWordsTwice() = runBlocking {
        val to = DraftKey("home", "other")
        val drafts = load()
        drafts[inSession] = Draft("from office")
        drafts[to] = Draft("already here")
        saveUntil(drafts) { kept().size == 2 }
        val source = folder.resolve(draftFileName(inSession))
        val original = source.readBytes()
        drafts.moveText(inSession, to)
        saveUntil(drafts) { !source.exists() }
        source.writeBytes(original)
        val reopened = load()
        reopened.moveText(inSession, to)
        assertEquals("already here\n\nfrom office", reopened[to].text)
        assertTrue(reopened[inSession].empty)
    }

    @Test
    fun aRecoveredMessageKeepsItsQueueWarningAfterReload() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s")))
        fake.connect()
        fake.setQueue("s", listOf(queued(text = "Follow")))
        val drafts = load()
        val machine = owner(fake, drafts)
        machine.selected.value = "s"
        testScheduler.runCurrent()
        val controls = checkNotNull(machine.composer)
        val connection = checkNotNull(machine.connection)
        val queue = machine.queue.current(controls, connection) as SessionResult.Success
        val held = fake.hold("sessions.unqueue")
        controls.unqueue(connection, "fake", queue.value.single(), QueueAction.EDIT)
        testScheduler.runCurrent()
        fake.drop()
        held.complete(Unit)
        testScheduler.runCurrent()
        val warning = checkNotNull(drafts.warnings[inSession])
        assertTrue(warning.contains("Check the queue"))
        saveUntil(drafts) { kept().isNotEmpty() }
        val again = load()
        assertEquals("Follow", again[inSession].text)
        assertEquals(warning, again.warnings[inSession])
    }

    private fun recovered() =
        load().also {
            it[inSession] = Draft("Follow", uncertainRemoval = true)
            it.warnings[inSession] = UNCERTAIN_REMOVAL
        }

    private fun assertRecovered(drafts: Drafts) {
        assertEquals("Follow", drafts[inSession].text)
        assertEquals(UNCERTAIN_REMOVAL, drafts.warnings[inSession])
        assertTrue(drafts[inSession].uncertainRemoval)
    }

    @Test
    fun recoveredMessageKeptForLaterStillWarnsAfterReload() = runBlocking {
        val drafts = recovered()
        assertNull(drafts.exchange(inSession))
        assertNull(drafts.warnings[inSession])
        val again = load()
        assertNull(again.exchange(inSession, again.kept(inSession).single()))
        assertRecovered(again)
        assertRecovered(load())
    }

    @Test
    fun recoveredMessageStillWarnsAfterCancellingASentEdit() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s")))
        fake.connect()
        val drafts = recovered()
        val machine = owner(fake, drafts)
        machine.selected.value = "s"
        testScheduler.runCurrent()
        val controls = checkNotNull(machine.composer)
        controls.editSent("one", ItemContent.User("Earlier"))
        assertNull(controls.failure)
        assertEquals("Earlier", controls.draft.text)
        controls.stopEditing()
        assertRecovered(drafts)
    }

    @Test
    fun recoveredMessageSetAsideSurvivesReload() {
        val drafts = recovered()
        assertTrue(drafts.beginEdit(inSession, "one", Draft("Earlier"), sent = true))
        saveUntil(drafts) { kept().isNotEmpty() }
        val again = load()
        assertNull(again.warnings[inSession])
        again.dropEdit(inSession)
        assertRecovered(again)
    }

    @Test
    fun recoveredMessageStillWarnsAfterUndoingGoBack() {
        val drafts = recovered()
        drafts.giveBack(inSession, Draft("Returned"), item = "u3")
        drafts.takeBack(inSession)
        assertRecovered(drafts)
    }

    @Test
    fun oversizedRangesStayWithTheReviewerAndLeaveTheDraftAlone() = runTest {
        val drafts = load()
        val comments = ReviewComments(owner(FakeMachine(backgroundScope), drafts), "s", null)
        val draft = Draft("Mine", attachments = listOf(file("a")))
        drafts[inSession] = draft
        comments.start("fee.ts", LinePlace(false, 6, "fee\nrate", "6", 5, "file"))
        comments.open!!.text = "x".repeat(ProtocolLimits.MAX_MESSAGE_LENGTH)
        comments.save()
        val waiting = comments.waiting.single()
        assertNull(comments.addToMessage { fail("The comments do not fit") })
        assertTrue(comments.failure!!.contains("too long"))
        assertEquals(listOf(waiting), comments.waiting)
        assertSame(draft, drafts[inSession])
        comments.edit(waiting)
        comments.open!!.text = "Round"
        comments.save()
        checkNotNull(comments.addToMessage {}).join()
        assertTrue(comments.waiting.isEmpty())
        assertEquals(draft.attachments, drafts[inSession].attachments)
        assertEquals("fee.ts, lines 5–6\n> fee\n> rate\n\nRound\n\nMine", drafts[inSession].message)
    }

    @Test
    fun commentsWaitUntilTheMessageIsSaved() = runTest {
        val drafts = load()
        val machine = owner(FakeMachine(backgroundScope), drafts)
        val comments = ReviewComments(machine, "s", null)
        comments.start("a.ts", LinePlace(false, 1, "let a", "row"))
        comments.open!!.text = "Name it"
        comments.save()
        val waiting = comments.waiting.single()
        assertTrue(folder.createNewFile())
        checkNotNull(comments.addToMessage { fail("The message was not saved") }).join()
        assertEquals(listOf(waiting), comments.waiting)
        assertTrue(comments.failure!!.contains("save"))
        assertTrue(drafts[inSession].empty)
        assertTrue(folder.delete())
        checkNotNull(comments.addToMessage { assertTrue(comments.waiting.isEmpty()) }).join()
        assertTrue(comments.waiting.isEmpty())
        assertNull(comments.failure)
        assertEquals(commentsMessage(listOf(waiting)), load()[inSession].excerpts.single().text)
    }

    @Test
    fun anAnswerConfirmedAfterTheActivityWasSavedStaysOutOfTheBox() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val drafts = load()
        val before = owner(fake, drafts)
        before.selected.value = "s"
        fake.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        val request = checkNotNull(before.composer?.request)
        val response = Response().write("submitted", false)
        request.update(0) { response }
        request.answer(checkNotNull(before.connection), Answer.Questions(listOf(response.answer())))
        assertTrue(request.busy)
        val bundle = drafts.answers.save()
        testScheduler.runCurrent()
        assertEquals(1, fake.params("sessions.answer").size)
        assertEquals("[]", drafts.answers.save())
        assertTrue(drafts[inSession].empty)
        drafts[inNew] = Draft("other")
        saveUntil(drafts) { kept().any { "other" in it } }
        before.cancel()

        val restored = load()
        restored.answers.restore(bundle)
        owner(fake, restored)
        assertEquals("", restored[inSession].text)
        assertNull(restored.notes[inSession])
        assertEquals("[]", restored.answers.save())
    }

    @Test
    fun aServerRestartReturnsTheSavedAnswerToTheDraft() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val drafts = load()
        val before = owner(fake, drafts)
        before.selected.value = "s"
        fake.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        checkNotNull(before.composer?.request).update(0) { Response().write("half", false) }
        val bundle = drafts.answers.save()
        before.cancel()
        fake.restart()

        val restored = load()
        restored[inSession] = Draft("ordinary")
        restored.answers.restore(bundle)
        owner(fake, restored)
        assertEquals("ordinary\n\nhalf", restored[inSession].text)
        assertEquals("[]", restored.answers.save())
    }

    @Test
    fun aSavedAnswerAlreadyReturnedToTheDraftIsNotAddedAgain() = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val drafts = load()
        drafts[inSession] = Draft("ordinary")
        val before = owner(fake, drafts)
        before.selected.value = "s"
        fake.play("s", Turn.QUESTION)
        testScheduler.runCurrent()
        checkNotNull(before.composer?.request).update(0) { Response().write("half", false) }
        val bundle = drafts.answers.save()
        fake.change(FakeMachine.session("s"))
        testScheduler.runCurrent()
        assertEquals("ordinary\n\nhalf", drafts[inSession].text)
        saveUntil(drafts) { kept().singleOrNull()?.contains("half") == true }
        before.cancel()

        val restored = load()
        restored.answers.restore(bundle)
        owner(fake, restored)
        assertEquals("ordinary\n\nhalf", restored[inSession].text)
        assertEquals("[]", restored.answers.save())
    }

    @Test
    fun retriesAfterStorageRecoversWithoutAnotherEdit() = runBlocking {
        val drafts = load()
        drafts[inSession] = Draft("Unsent")
        assertTrue(folder.createNewFile())
        val saving = launch { drafts.keep() }
        withTimeout(5000) { while (!drafts.background.failed) delay(5) }
        assertTrue(folder.delete())
        withTimeout(5000) { while (drafts.background.failed) delay(5) }
        saving.cancelAndJoin()
        assertEquals("Unsent", load()[inSession].text)
    }

    @Test
    fun discardingWhileStorageIsUnavailableRemovesTheEarlierVersion() = runBlocking {
        DraftFiles { phone.root }.write(SavedDraft(inSession, "Earlier"))
        val drafts = load()
        val away = phone.root.resolve("away")
        assertTrue(folder.renameTo(away))
        assertTrue(folder.createNewFile())
        drafts[inSession] = Draft("Unsent")
        val saving = launch { drafts.keep() }
        withTimeout(5000) { while (!drafts.background.failed) delay(5) }
        drafts[inSession] = Draft()
        assertTrue(folder.delete())
        assertTrue(away.renameTo(folder))
        withTimeout(5000) { while (drafts.background.failed) delay(5) }
        saving.cancelAndJoin()
        assertTrue(load()[inSession].empty)
    }

    @Test
    fun aCompleteTemporaryDraftIsDiscarded() {
        DraftFiles { phone.root }.write(SavedDraft(inSession, "unfinished"))
        val temporary = folder.resolve("draft1.tmp")
        assertTrue(folder.resolve(draftFileName(inSession)).renameTo(temporary))
        assertTrue(load()[inSession].empty)
        assertFalse(temporary.exists())
    }

    @Test
    fun removalAndUndoOnlyChangeTheListAfterSaving() = runBlocking {
        val drafts = load()
        for (text in listOf("first", "second")) {
            drafts[inSession] = Draft(text)
            assertNull(drafts.exchange(inSession))
        }
        val rows = drafts.kept(inSession)
        val row = rows.first()
        val backup = phone.root.resolve("backup")
        fun blockWrites() {
            assertTrue(folder.renameTo(backup))
            assertTrue(folder.createNewFile())
        }
        fun allowWrites() {
            assertTrue(folder.delete())
            assertTrue(backup.renameTo(folder))
        }
        blockWrites()
        assertTrue(drafts.removeKept(inSession, row)!!.contains("save"))
        assertEquals(rows, drafts.kept(inSession))
        allowWrites()
        assertNull(drafts.removeKept(inSession, row))
        assertEquals(rows.drop(1), load().kept(inSession))
        blockWrites()
        assertTrue(drafts.undoRemoval(inSession, row)!!.contains("save"))
        assertEquals(rows.drop(1), drafts.kept(inSession))
        allowWrites()
        assertEquals(rows.drop(1), load().kept(inSession))
        assertNull(drafts.undoRemoval(inSession, row))
        assertEquals(rows, load().kept(inSession))
    }

    @Test
    fun pickingAtCapacityNeedsOneUnprotectedDraft() = runTest {
        val drafts = Drafts()
        drafts[inSession] = Draft("restore")
        drafts.exchange(inSession)
        val row = drafts.kept(inSession).single()
        val keys = List(MOST_DRAFTS) { DraftKey("office", "other-$it") }
        for (key in keys) {
            drafts[key] = Draft("busy")
            drafts.beginSend(key)
        }
        assertNotNull(drafts.exchange(inSession, row))
        assertTrue(drafts[inSession].empty)
        assertEquals(listOf(row), drafts.kept(inSession))
        drafts.finishSend(keys[1])
        drafts.finishSend(keys[2])
        assertNull(drafts.exchange(inSession, row))
        assertEquals("restore", drafts[inSession].text)
        assertTrue(drafts.kept(inSession).isEmpty())
        assertTrue(drafts[keys[1]].empty)
        assertEquals("busy", drafts[keys[0]].text)
        assertEquals("busy", drafts[keys[2]].text)
    }

    @Test
    fun failedKeepLeavesTheWordsAndFilesInTheBox() = runBlocking {
        val drafts = load()
        val current = Draft("keep me", attachments = listOf(file("a")))
        drafts[inSession] = current
        assertTrue(folder.createNewFile())
        assertTrue(drafts.exchange(inSession)!!.contains("save"))
        assertSame(current, drafts[inSession])
        assertTrue(drafts.kept(inSession).isEmpty())
        assertTrue(folder.delete())
        assertNull(drafts.exchange(inSession))
        assertTrue(drafts[inSession].empty)
        assertEquals(current.saved(), load().kept(inSession).single().body)
    }

    @Test
    fun keptMessagesSwapWithFilesAndSurviveRestart() = runBlocking {
        val drafts = load()
        assertFalse(drafts.offersLater(inNew))
        assertFalse(drafts.offersLater(inSession.copy(request = "r")))
        drafts.exchange(inSession)
        assertTrue(drafts.kept(inSession).isEmpty())
        val secret = "ghp_" + "a1B2".repeat(9)
        drafts[inSession] = Draft("first\n$secret", attachments = listOf(file("a")))
        assertNull(drafts.exchange(inSession))
        assertTrue(drafts[inSession].empty)
        assertFalse(secret in kept().single())
        val again = load()
        assertTrue(again.kept(DraftKey("home", "s")).isEmpty())
        again[inSession] = Draft(attachments = listOf(file("b")))
        assertNull(again.exchange(inSession, again.kept(inSession).single()))
        assertEquals(HIDDEN_IN_DRAFT, again.warnings[inSession])
        assertEquals(listOf(file("a")), again[inSession].attachments)
        assertEquals(file("b"), again.kept(inSession).single().body.files.single().attachment)
        again.removeMachine("office")
        assertTrue(again.kept(inSession).isEmpty())
    }

    @Test
    fun fullListAllowsExchangeAndRemovalWithUndo() = runTest {
        val drafts = Drafts()
        repeat(20) {
            drafts[inSession] = Draft("$it")
            assertNull(drafts.exchange(inSession))
        }
        drafts[inSession] = Draft("extra")
        assertTrue(drafts.exchange(inSession)!!.contains("20"))
        assertEquals("extra", drafts[inSession].text)
        val rows = drafts.kept(inSession)
        assertEquals((19 downTo 0).map { "$it" }, rows.map { it.body.text })
        drafts.removeKept(inSession, rows[2])
        assertEquals(19, drafts.kept(inSession).size)
        assertNull(drafts.undoRemoval(inSession, rows[2]))
        assertEquals(rows, drafts.kept(inSession))
        assertNull(drafts.exchange(inSession, rows.last()))
        assertEquals("0", drafts[inSession].text)
        assertEquals("extra", drafts.kept(inSession).first().body.text)
        assertEquals(20, drafts.kept(inSession).size)
    }

    @Test
    fun theTextAndFilesOfEachPlaceComeBackAndGoWhenCleared() {
        val drafts = load()
        val other = DraftKey("home", "s")
        drafts[inSession] = Draft("> quoted\n\n@src/a.kt", attachments = listOf(file("a")))
        drafts[inNew] = Draft("new")
        drafts[other] = Draft("elsewhere")
        saveUntil(drafts) { kept().size == 3 }
        val again = load()
        assertEquals("> quoted\n\n@src/a.kt", again[inSession].text)
        assertEquals(listOf(file("a")), again[inSession].attachments)
        assertEquals("new", again[inNew].text)
        assertEquals("elsewhere", again[other].text)
        again[inSession] = Draft()
        again.removeMachine("home")
        saveUntil(again) { kept().size == 1 }
        assertEquals("", load()[inSession].text)
        assertEquals("", load()[other].text)
        assertEquals("new", load()[inNew].text)
    }

    @Test
    fun onlyChangesToADepartedQueuedMessageReturnAfterRestart() = runTest {
        for (changed in listOf(true, false)) {
            val drafts = Drafts(DraftFiles { phone.root })
            drafts[inSession] = Draft("earlier")
            val box = ComposerState(owner(FakeMachine(backgroundScope), drafts), "s", null)
            box.edit("one", Draft("queued", attachments = listOf(file("a"))))
            if (changed) box.input.edit("mine")
            assertTrue(drafts.saveCurrent(inSession))

            val reopened = ComposerState(owner(FakeMachine(backgroundScope), load()), "s", null)
            reopened.followQueue(emptyList())
            assertNull(reopened.editing)
            assertEquals(if (changed) "mine\n\nearlier" else "earlier", reopened.draft.text)
            assertEquals(
                if (changed) listOf(file("a")) else emptyList(),
                reopened.draft.attachments,
            )
        }
    }

    @Test
    fun switchingSentMessagesAfterRestartLeavesAnUnchangedMessageBehind() = runTest {
        val drafts = load()
        drafts[inSession] = Draft("earlier")
        val original = Draft("sent")
        assertTrue(drafts.beginEdit(inSession, "one", original, sent = true, original = original))
        assertTrue(drafts.saveCurrent(inSession))
        val reopened = load()
        reopened.finishReplacement(inSession)
        assertEquals("earlier", reopened[inSession].text)
    }

    @Test
    fun aChangeToAQueuedMessageIsStillOneAfterTheAppWasClosed() {
        val drafts = load()
        val changed = Draft("changed", attachments = listOf(file("a")))
        assertTrue(drafts.beginEdit(inSession, "one", changed, revision = 3))
        saveUntil(drafts) { kept().size == 1 }
        val again = load()
        assertEquals("one", again.edits(inSession))
        assertEquals(3L, again.editRevision(inSession))
        assertEquals("changed", again[inSession].text)
        again.endEdit(inSession)
        saveUntil(again) { kept().none { "\"one\"" in it } }
        assertNull(load().edits(inSession))
        assertEquals("changed", load()[inSession].text)
    }

    @Test
    fun aQueuedEditKeepsItsPasteWhenReopenedAfterTheUploadWouldExpire() {
        val text = "one\n".repeat(80)
        val paste = SavedFile(file("paste"), 0, pasted = text)
        DraftFiles { phone.root }
            .write(SavedDraft(inSession, "", files = listOf(paste), edits = "one"))
        val chip = load()[inSession].chips.single()
        assertEquals(paste.attachment, chip.ready)
        assertEquals(text, chip.pasted)
    }

    @Test
    fun whatStoodInTheBoxBeforeAnEditComesBackAlsoAfterTheAppWasClosed() {
        val drafts = load()
        val quote = Excerpt(ExcerptKind.QUOTE, "Agent", "before", AnswerPlace("a", 2))
        drafts[inSession] = Draft("mine", attachments = listOf(file("a")), excerpts = listOf(quote))
        assertTrue(drafts.beginEdit(inSession, "one", Draft("queued")))
        assertFalse(drafts.canEdit(inSession))
        drafts[inSession] = Draft()
        saveUntil(drafts) { kept().any { "mine" in it } }
        val again = load()
        again.giveBack(inSession, Draft("returned"))
        assertTrue(again[inSession].empty)
        again.endEdit(inSession)
        assertEquals("mine\n\nreturned", again[inSession].text)
        assertEquals(listOf(file("a")), again[inSession].attachments)
        assertEquals(listOf(quote), again[inSession].excerpts)
    }

    @Test
    fun aMessageThatReplacesASentOneIsStillOneAfterTheAppWasClosed() {
        val drafts = load()
        val again = UploadChip(file("a"), again = true)
        val changed = Draft("changed", chips = listOf(again))
        assertTrue(drafts.beginEdit(inSession, "item-3", changed, sent = true))
        assertNull(drafts.edits(inSession))
        saveUntil(drafts) { kept().size == 1 }
        val back = load()
        assertEquals("item-3", back.replaces(inSession))
        assertTrue(back[inSession].chips.single().again)
        back.dropEdit(inSession)
        assertNull(back.replaces(inSession))
        assertTrue(back[inSession].empty)
    }

    @Test
    fun aFileOfAnEarlierMessageStaysOnTheServer() {
        val sent = SavedFile(file("old"), System.currentTimeMillis() - 61 * 60_000, again = true)
        assertFalse(UploadChip(sent).gone)
    }

    @Test
    fun eachChangeIsSavedWhileTheAppRuns() {
        val drafts = load()
        drafts[inSession] = Draft("one")
        runBlocking {
            val saving = launch { drafts.keep() }
            withTimeout(5000) { while (kept().none { "one" in it }) delay(5) }
            drafts[inSession] = Draft("two")
            Snapshot.sendApplyNotifications()
            withTimeout(5000) { while (kept().none { "two" in it }) delay(5) }
            saving.cancelAndJoin()
        }
        assertEquals(1, kept().size)
    }

    @Test
    fun excerptsAreKeptAndAKeyInThemIsNotWritten() {
        val key = "ghp_" + "a1B2".repeat(9)
        val quote = Excerpt(ExcerptKind.QUOTE, "Agent", "before", AnswerPlace("a", 2))
        val drafts = load()
        drafts[inSession] = Draft().withExcerpts(listOf(quote, quote.copy(text = key)))
        saveUntil(drafts) { kept().isNotEmpty() }
        assertFalse(key in kept().single())
        val again = load()
        assertEquals(quote, again[inSession].excerpts.first())
        assertEquals(
            listOf("before", "ghp_••••••••a1B2"),
            again[inSession].excerpts.map { it.text },
        )
        assertTrue(again.warnings.getValue(inSession).contains("was not kept"))
    }

    @Test
    fun aCommentIsKeptWithItsWordsAndAKeyInItIsNotWritten() {
        val key = "ghp_" + "a1B2".repeat(9)
        val quote = Excerpt(ExcerptKind.QUOTE, "Agent", "before", AnswerPlace("a", 2), "Why?")
        val secret = quote.copy(text = "after", comment = "Is it $key?")
        val drafts = load()
        drafts[inSession] = Draft().withExcerpts(listOf(quote, secret))
        saveUntil(drafts) { kept().isNotEmpty() }
        assertFalse(key in kept().single())
        val again = load()
        assertEquals(
            listOf(quote, secret.copy(comment = "Is it ghp_••••••••a1B2?")),
            again[inSession].excerpts,
        )
        assertTrue(again[inSession].sendable)
        assertTrue(again.warnings.getValue(inSession).contains("was not kept"))
    }

    @Test
    fun wordsThatWereSavedWithoutACommentStillRead() {
        val quote = Excerpt(ExcerptKind.QUOTE, "Agent", "before", AnswerPlace("a", 2), "Why?")
        DraftFiles { phone.root }.write(SavedDraft(inSession, "mine", excerpts = listOf(quote)))
        val saved = folder.listFiles().orEmpty().single { "before" in it.readText() }
        val older = saved.readText().replace(",\"comment\":\"Why?\"", "")
        assertFalse("Why?" in older)
        saved.writeText(older)
        assertEquals(listOf(quote.copy(comment = null)), load()[inSession].excerpts)
    }

    @Test
    fun aWaitingImageSurvivesOnItsOwnAndWhenSetAsideForAnEdit() = runTest {
        val drafts = load()
        val image = PickedFile("sample.png", 12, true) { error("not opened") }
        drafts[inSession] = Draft(chips = listOf(UploadChip(image)))
        assertTrue(drafts.saveCurrent(inSession))
        val again = load()
        assertFalse(again[inSession].empty)
        assertTrue(again.beginEdit(inSession, "one", Draft("edit")))
        assertTrue(again.saveCurrent(inSession))
        val back = load()
        back.dropEdit(inSession)
        val chip = back[inSession].chips.single()
        assertEquals("sample.png", chip.name)
        assertEquals(AttachmentKind.IMAGE, chip.kind)
        assertEquals(12L, chip.size)
        assertTrue(chip.state is ChipState.Failed)
    }

    @Test
    fun unfinishedPasteReturnsReadyToRetry() {
        val drafts = load()
        val key = "ghp_" + "a1B2".repeat(9)
        val text = "x".repeat(5001)
        drafts[inSession] = Draft("Explain", chips = listOf(UploadChip(pastedFile("$text $key"))))
        saveUntil(drafts) { kept().isNotEmpty() }
        assertFalse(key in kept().single())
        val back = load()[inSession]
        assertEquals("Explain", back.text)
        assertFalse(back.sendable)
        assertEquals("$text ghp_••••••••a1B2", back.chips.single().pasted)
        assertTrue(back.chips.single().state is ChipState.Failed)
    }

    @Test
    fun pastedKeysAreMaskedInTheDraftAndTheTextSetAside() {
        val key = "ghp_" + "a1B2".repeat(9)
        val files = DraftFiles { phone.root }
        val paste = SavedFile(file("paste"), 0, pasted = key)
        val aside = SavedText("", listOf(paste))
        files.write(SavedDraft(inSession, "", files = listOf(paste), aside = aside))
        assertFalse(key in kept().single())
        val saved = files.read().single()
        assertTrue(saved.hidden)
        assertEquals("ghp_••••••••a1B2", saved.files.single().pasted)
        assertEquals(saved.files, saved.aside?.files)
    }

    @Test
    fun aKeyInAPasteIsMaskedWhenTheDraftIsReopened() {
        val key = "ghp_" + "a1B2".repeat(9)
        val chip = UploadChip(SavedFile(file("paste"), System.currentTimeMillis(), pasted = key))
        val drafts = load()
        drafts[inSession] = Draft("", chips = listOf(chip))
        saveUntil(drafts) { kept().isNotEmpty() }
        assertFalse(key in kept().single())
        val again = load()
        assertEquals("ghp_••••••••a1B2", again[inSession].chips.single().pasted)
        assertTrue(again.warnings.getValue(inSession).contains("was not kept"))
    }

    @Test
    fun aKeyIsNeverWrittenAndThePersonIsTold() {
        val key = "ghp_" + "a1B2".repeat(9)
        val drafts = load()
        drafts[inSession] = Draft("Use $key here")
        saveUntil(drafts) { kept().isNotEmpty() }
        assertFalse(key in kept().single())
        assertEquals("Use $key here", drafts[inSession].text)
        val again = load()
        assertEquals("Use ghp_••••••••a1B2 here", again[inSession].text)
        assertTrue(again.warnings.getValue(inSession).contains("was not kept"))
        again[inSession] = Draft()
        assertTrue(again.warnings.isEmpty())
    }

    @Test
    fun aDamagedFileIsRemovedAndTheOthersAreRead() {
        val drafts = load()
        drafts[inSession] = Draft("fine")
        saveUntil(drafts) { kept().size == 1 }
        for ((name, text) in listOf("a.json" to "{", "b.json" to "{}", "c.json" to "[]")) folder
            .resolve(name)
            .writeText(text)
        folder.resolve("draft1.tmp").writeText("half")
        assertEquals("fine", load()[inSession].text)
        assertEquals(1, folder.listFiles()!!.size)
    }

    @Test
    fun whatWasTypedBeforeTheReadStays() {
        val drafts = load()
        drafts[inSession] = Draft("old")
        saveUntil(drafts) { kept().size == 1 }
        val early = Drafts(DraftFiles { phone.root })
        early[inSession] = Draft("new")
        runBlocking { early.load() }
        assertEquals("new", early[inSession].text)
        saveUntil(early) { kept().single().contains("new") }
    }

    @Test
    fun missingFilesBlockSendingUntilRemoved() {
        val old = SavedFile(file("old"), System.currentTimeMillis() - 61 * 60_000)
        val fresh = SavedFile(file("fresh"), System.currentTimeMillis() - 30 * 60_000)
        val draft = Draft("text", chips = listOf(old, fresh).map(::UploadChip))
        assertEquals(listOf(true, false), draft.chips.map { it.gone })
        assertEquals(listOf(file("fresh")), draft.attachments)
        assertEquals("old.txt", draft.chips.first().name)
        assertFalse(draft.sendable)
        assertFalse(Draft("", chips = listOf(UploadChip(old))).sendable)
    }

    @Test
    fun aRefusalMarksOnlyTheFileTheServerNames() {
        val draft = Draft("text", attachments = listOf(file("a"), file("b")))
        SessionResult.Failure("No session has the id \"s\"", ErrorCodes.NOT_FOUND).markLost(draft)
        assertTrue(draft.chips.none { it.gone })
        SessionResult.Failure("No attachment has the id \"b\"", ErrorCodes.NOT_FOUND)
            .markLost(draft)
        assertEquals(listOf(false, true), draft.chips.map { it.gone })
    }

    @Test
    fun aDraftGoesWithTheProjectOfItsSessionAndStaysForAnArchivedOne() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s")))
        fake.connect()
        val drafts = Drafts()
        owner(fake, drafts).selected.value = "s"
        testScheduler.runCurrent()
        val project = checkNotNull(drafts.origin(inSession)).project
        val archived = DraftKey("office", "archived")
        val deleted = DraftKey("office", "deleted")
        val unknown = DraftKey("office", "unknown")
        val elsewhere = DraftKey("home", "deleted")
        for (key in listOf(inSession, archived, deleted, unknown, elsewhere)) drafts[key] =
            Draft("keep")
        drafts.belongsTo(archived, Origin(project))
        drafts.belongsTo(deleted, Origin("gone"))
        drafts.exchange(deleted)
        drafts[deleted] = Draft("keep")
        drafts.exchange(archived)
        drafts[archived] = Draft("keep")
        drafts.belongsTo(elsewhere, Origin("gone"))
        drafts.dropDeleted("office", DirectorySnapshot(null, emptyMap()))
        assertEquals("keep", drafts[deleted].text)
        drafts.dropDeleted("office", fake.directory.snapshot.value)
        assertEquals("", drafts[deleted].text)
        assertTrue(drafts.kept(deleted).isEmpty())
        assertEquals(1, drafts.kept(archived).size)
        for (key in listOf(inSession, archived, unknown, elsewhere)) assertEquals(
            "keep",
            drafts[key].text,
        )
        val snapshot = fake.directory.snapshot.value
        val machine =
            Entity("machine", 1, EntityData.Machine("office", deletedSession = archived.session))
        val side = DraftKey("office", SIDE_CHAT_PREFIX + archived.session)
        drafts.beginQuestion(side, Draft("Waiting"))
        drafts.dropDeleted(
            "office",
            snapshot.copy(entities = snapshot.entities + (machine.key to machine)),
        )
        drafts.finishQuestion(side, accepted = false)
        assertTrue(drafts[side].empty)
        assertTrue(drafts[archived].empty)
        assertTrue(drafts.kept(archived).isEmpty())
        assertEquals("keep", drafts[inSession].text)
    }

    @Test
    fun aRestoredDraftWaitsForItsMissingFolder() = runTest {
        val drafts = load()
        drafts[inNew] = Draft("Work")
        drafts.belongsTo(inNew, Origin("gone"))
        assertTrue(drafts.saveCurrent(inNew))

        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val after = owner(fake, load())
        after.newSession.open(null)
        testScheduler.runCurrent()
        val snapshot = fake.directory.snapshot.value
        val choices = after.newSession.choices(snapshot, snapshot.projectList(null))
        assertNull(choices.project)
        assertEquals("Work", choices.draft.text)
        assertEquals(Origin("gone"), after.drafts.origin(inNew))
    }

    @Test
    fun clearingARestoredDraftOfflineLeavesItsFolderBehind() = runTest {
        val drafts = load()
        drafts[inNew] = Draft("Work")
        drafts.belongsTo(inNew, Origin("gone"))
        assertTrue(drafts.saveCurrent(inNew))

        val fake = FakeMachine(backgroundScope)
        val after = owner(fake, load())
        val form = after.newSession
        form.open(null)
        testScheduler.runCurrent()
        assertEquals("Work", form.draft.text)
        form.edit("")
        form.edit("New message")
        assertTrue(after.drafts.saveCurrent(inNew))
        val saved = load()
        fake.connect()
        testScheduler.runCurrent()
        val snapshot = fake.directory.snapshot.value
        val choices = form.choices(snapshot, snapshot.projectList(null))
        assertEquals("p", choices.project?.id)
        assertEquals("New message", choices.draft.text)
        assertNull(saved.origin(inNew))
    }

    @Test
    fun aNamedComputerStaysWithTheDraftUntilAutomaticIsChosenAgain() = runTest {
        val rows = listOf(projectEntry("p", "First"), projectEntry("q", "Second"))
        suspend fun reopen(): MachineSessions {
            val fake = FakeMachine(backgroundScope, rows)
            val machine = owner(fake, load())
            machine.newSession.open(null)
            fake.connect()
            testScheduler.runCurrent()
            return machine
        }
        val before = reopen()
        before.newSession.chooseProject("q")
        before.newSession.edit("Keep this here")
        before.newSession.nameComputer(true)
        assertTrue(before.drafts.saveCurrent(inNew))

        val after = reopen()
        assertEquals("Keep this here", after.newSession.draft.text)
        assertEquals("q", after.drafts.origin(inNew)?.project)
        assertTrue(after.newSession.named)
        after.newSession.nameComputer(false)
        assertTrue(after.drafts.saveCurrent(inNew))

        val automatic = reopen()
        assertEquals("Keep this here", automatic.newSession.draft.text)
        assertFalse(automatic.newSession.named)
    }

    @Test
    fun aNewSessionGoesOnWithItsProjectAndIssueAfterARestart() = runTest {
        restart(StartedFrom(false, 12))
    }

    @Test
    fun aRestoredPullRequestKeepsItsRemoteWhenThePhoneConnects() = runTest {
        restart(StartedFrom(true, 12, PullSource("acme", "widget", "team", "topic", "release")))
    }

    private suspend fun TestScope.restart(from: StartedFrom) {
        val rows = listOf(projectEntry("p", "First"), projectEntry("q", "Second"))
        val fake = FakeMachine(backgroundScope, rows)
        fake.connect()
        val drafts = load()
        val before = owner(fake, drafts)
        assertTrue(before.newSession.propose("q", "Fix #12", from))
        testScheduler.runCurrent()
        saveUntil(drafts) { kept().singleOrNull()?.contains("12") == true }

        val later = FakeMachine(backgroundScope, rows)
        if (from.pull) later.bases["q"] = PlaceSheetTest.bases(byDefault = false)
        val after = owner(later, load())
        after.newSession.open(null)
        testScheduler.runCurrent()
        assertEquals("office", after.drafts.newestStart())
        later.connect()
        testScheduler.runCurrent()
        val snapshot = later.directory.snapshot.value
        val choices = after.newSession.choices(snapshot, snapshot.projectList(null))
        assertEquals("q", choices.project?.id)
        assertEquals("Fix #12", choices.draft.text)
        if (from.pull) assertEquals(Base.Remote("team", "topic"), choices.base)
        assertTrue(after.newSession.start(checkNotNull(after.connection), choices))
        testScheduler.runCurrent()
        val sent = later.params("sessions.start").single().toString()
        assertTrue(sent, "12" in sent)
    }
}
