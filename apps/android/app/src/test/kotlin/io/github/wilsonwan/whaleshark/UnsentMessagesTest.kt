package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.util.concurrent.Executor
import java.util.zip.CRC32
import java.util.zip.DeflaterOutputStream
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class UnsentMessagesTest {
    private fun pixel(red: Int): ByteArray {
        val bytes = ByteArrayOutputStream()
        val png = DataOutputStream(bytes)
        fun chunk(name: String, data: ByteArray) {
            val body = name.encodeToByteArray() + data
            png.writeInt(data.size)
            png.write(body)
            png.writeInt(CRC32().apply { update(body) }.value.toInt())
        }
        png.write(byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10))
        chunk("IHDR", byteArrayOf(0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0))
        val scanline = ByteArrayOutputStream()
        DeflaterOutputStream(scanline).use {
            it.write(byteArrayOf(0, red.toByte(), 90, 128.toByte()))
        }
        chunk("IDAT", scanline.toByteArray())
        chunk("IEND", byteArrayOf())
        return bytes.toByteArray()
    }

    private fun checkPhotos(order: List<Int>) {
        assertEquals(order.size, machine.uploaded.size)
        order.forEachIndexed { index, red ->
            assertArrayEquals(pixel(red), machine.uploaded[index])
        }
    }

    private suspend fun TestScope.photos(count: Int): DraftFiles {
        open(MESSAGE_KEYS, LARGE_ATTACHMENTS)
        machine.capabilities("images", "files")
        machine.uploadMediaType = "image/png"
        val files = DraftFiles { phone.root }
        follow(files = files)
        away()
        val pictures =
            List(count) { i ->
                val bytes = pixel(i)
                PickedFile("$i.png", bytes.size.toLong(), true) { bytes.inputStream() }
            }
        assertTrue(controls.input.add(*pictures.toTypedArray()))
        rest()
        assertTrue(controls.send(null, controls.draft, "fake", SendAction.SEND))
        rest()
        assertTrue(controls.draft.empty)
        return files
    }

    @Test
    fun thirtyPhotosSurviveUndoAndRestartAndArriveOnceInOrder() = runTest {
        val files = photos(30)
        val original = held.single()
        controls.held.remove(original, 6000)
        rest()
        assertTrue(held.isEmpty())
        controls.held.undo(original)
        rest()
        assertEquals(original.key, load()[place].single().key)
        follow(files = files)
        assertTrue(sends.isEmpty())
        back()
        checkPhotos((0 until 30).toList())
        val ids = sends.single().getValue("attachments").jsonArray.map { it.jsonPrimitive.content }
        assertEquals(List(30) { "upload-${it + 1}" }, ids)
        assertEquals(listOf(original.key), keys())
        assertTrue(held.isEmpty())
        away()
        back()
        assertEquals(1, sends.size)
    }

    @Test
    fun aLostUploadReplyAndSendReplyKeepOneMessageKey() = runTest {
        val files = photos(2)
        val key = held.single().key
        val first = machine.hold("attachments.upload")
        val second = machine.hold("attachments.upload")
        back()
        first.complete(Unit)
        rest()
        assertEquals("upload-1", load()[place].single().content.files.first().attachment.id)
        away()
        second.complete(Unit)
        follow(files = files)
        val reply = machine.hold("sessions.send")
        back()
        checkPhotos(listOf(0, 1, 1))
        away()
        reply.complete(Unit)
        back()
        assertTrue(held.isEmpty())
        assertEquals(setOf(key), keys().toSet())
        assertEquals(1, arrived().count { it.first == key })
    }

    @Test
    fun expiredPendingFilesAreUploadedAgainFromTheSameCopies() = runTest {
        photos(2)
        val message = held.single()
        val first = message.content.files.first()
        val expired = first.copy(attachment = first.attachment.copy(id = "expired"), since = 1)
        assertTrue(outbox.store(place) { listOf(message.withFile(0, expired)) })
        back()
        checkPhotos(listOf(0, 1))
        assertEquals(listOf(message.key), keys())
        assertTrue(held.isEmpty())
    }

    @Test
    fun reconnectingToAnOlderComputerReturnsTheWholeSelectionBeforeUploading() = runTest {
        photos(11)
        machine.features = listOf(MESSAGE_KEYS)
        back()
        assertTrue(machine.uploaded.isEmpty())
        assertTrue(sends.isEmpty())
        assertEquals(List(11) { "$it.png" }, controls.draft.chips.map { it.name })
    }

    @Test
    fun aMissingCopyNeverSendsOnlyWords() = runTest {
        val files = photos(1)
        val saved = held.single()
        files.copies.file(checkNotNull(saved.content.files.single().local)).delete()
        owner.unsent.replace("s", saved.key, saved.content.copy(text = "keep")) {}
        rest()
        back()
        assertTrue(sends.isEmpty())
        assertEquals("keep", controls.draft.text)
        assertEquals("0.png", controls.draft.chips.single().name)
    }

    @Test
    fun theBoxKeepsItsFilesIfThereIsNoRoomForTheWaitingMessage() = runTest {
        open(MESSAGE_KEYS, LARGE_ATTACHMENTS)
        machine.capabilities("files")
        follow(files = DraftFiles { phone.root })
        away()
        phone.newFile("outbox")
        controls.input.add(picked("keep"))
        rest()
        assertTrue(controls.send(null, controls.draft, "fake", SendAction.SEND))
        rest()
        assertEquals("keep", controls.draft.chips.single().name)
        assertNotNull(owner.drafts.warnings[place])
        assertTrue(held.isEmpty())
    }

    @Test
    fun aMessageSavedAfterAnOfflineArchiveSurvivesAndGoesOutOnce() = runTest {
        open(MESSAGE_KEYS, CHECKED_SESSION_LIST_WRITES)
        machine.change(listComputer())
        val files = ListChangeFiles { phone.root }
        owner.listChanges.start(files, StandardTestDispatcher(testScheduler))
        rest()
        away()
        val target = owner.listChanges.rowOn(machine.directory.snapshot.value)
        owner.listChanges.choose(target, RowAction.ARCHIVE)
        rest()
        assertEquals(1, files.read("test").size)
        write("Deliver once")
        assertEquals(1, held.size)
        follow()
        owner.listChanges.start(files, StandardTestDispatcher(testScheduler))
        rest()
        back()
        assertEquals(1, sends.size)
        assertTrue(held.isEmpty())
        assertTrue(machine.params("sessions.archive").isEmpty())
        assertTrue(files.read("test").isEmpty())
    }

    @Test
    fun anAgentSwitchDoesNotReturnADeliveredMessage() = runTest {
        open()
        val gate = machine.hold("sessions.send")
        write("only once")
        away()
        gate.complete(Unit)
        app?.cancel()
        machine.connect()
        machine.change(FakeMachine.session("s", agent = "other"))
        follow()
        assertEquals(1, arrived().size)
        assertTrue(controls.draft.empty)
        assertEquals(1, sends.size)
        assertTrue(held.isEmpty())
    }

    @Test
    fun aMessageForAnotherAgentReturnsToTheDraftAfterRestart() = runTest {
        open()
        away()
        write("First")
        write("Second")
        app?.cancel()
        machine.connect()
        machine.change(FakeMachine.session("s", agent = "other"))
        follow()
        assertTrue(sends.isEmpty())
        assertEquals("First\n\nSecond", controls.draft.text)
        assertTrue(held.isEmpty())
    }

    @get:Rule val phone = TemporaryFolder()

    private val place = DraftKey("test", "s")
    private lateinit var machine: FakeMachine
    private lateinit var owner: MachineSessions

    private val outbox
        get() = owner.drafts.outbox

    private val held
        get() = outbox[place]

    private val sends
        get() = machine.params("sessions.send")

    private val controls
        get() = checkNotNull(owner.composer)

    private fun kept() = phone.root.resolve("outbox").listFiles().orEmpty().map(File::readText)

    private fun TestScope.newOutbox() =
        Outbox(OutboxFiles { phone.root }, StandardTestDispatcher(testScheduler))

    private suspend fun TestScope.load() = newOutbox().also { it.load() }

    private var app: CoroutineScope? = null

    /** Closes the app that was open, and opens it again. */
    private suspend fun TestScope.follow(
        link: MachineLink = machine,
        files: DraftFiles? = null,
        loaded: Outbox? = null,
        selected: String = "s",
        last: KeptList? = null,
    ) {
        app?.cancel()
        val scope = CoroutineScope(backgroundScope.coroutineContext + Job())
        app = scope
        owner =
            MachineSessions(
                link,
                "test",
                scope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                drafts =
                    Drafts(
                            files,
                            outbox = loaded ?: load(),
                            storage = StandardTestDispatcher(testScheduler),
                        )
                        .also { if (files != null) it.load() },
            )
        owner.last = last
        owner.selected.value = selected
        rest()
    }

    private suspend fun TestScope.open(vararg features: String = arrayOf(MESSAGE_KEYS)) {
        machine =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s"), FakeMachine.session("o")),
            )
        machine.features = features.toList()
        machine.connect()
        follow()
    }

    private fun TestScope.rest() = testScheduler.runCurrent()

    private suspend fun TestScope.away() {
        machine.drop()
        rest()
    }

    private suspend fun TestScope.back() {
        machine.connect()
        rest()
    }

    private fun TestScope.write(text: String, action: SendAction = SendAction.SEND) {
        controls.draft = Draft(text)
        assertTrue(controls.send(owner.connection, controls.draft, "fake", action))
        rest()
    }

    private fun texts() = sends.map { it.getValue("text").jsonPrimitive.content }

    private fun keys() = sends.map { it["key"]?.jsonPrimitive?.content }

    private suspend fun arrived() =
        (owner.actions.timelinePage(checkNotNull(owner.connection), "s", null)
                as SessionResult.Success)
            .value
            .items
            .mapNotNull { item -> (item.content as? ItemContent.User)?.let { item.id to it.text } }

    @Test
    fun undoOfAnotherDevicesGoBackLeavesTheSavedMessageAlone() = runTest {
        open(GOING_BACK)
        machine.goesBack(
            buildJsonObject {
                put("edit", true)
                put("goBack", "files")
                put("copy", true)
            }
        )
        user("one", 1)
        user("two", 2)
        val files = DraftFiles { phone.root }
        follow(files = files)
        owner.goingBack("s").goBack("two", ItemContent.User("two"), setOf("one", "two"))
        rest()
        assertEquals("two", controls.draft.text)
        assertTrue(owner.drafts.saveCurrent(place))
        val remote = owner.actions.goingBack
        val connection = checkNotNull(owner.connection)
        remote.undo(connection, "s", null)
        remote.goBack(connection, "s", "one", null)
        follow(files = files)
        owner.goingBack("s").undo()
        rest()
        assertEquals("two", controls.draft.text)
    }

    @Test
    fun aSideQuestionStaysInTheBoxIfItCannotBeSaved() = runTest {
        open(SIDE_CHATS)
        follow(files = DraftFiles { phone.root })
        phone.newFile("drafts")
        val side = SideChatState(owner, "s")
        side.draft = Draft("Why?")
        assertTrue(side.send())
        rest()
        assertEquals("Why?", side.draft.text)
        assertNotNull(side.failure)
        assertTrue(machine.params("sideChats.open").isEmpty())
    }

    @Test
    fun sideChatKeepsTheQuestionUntilTheReply() = runTest {
        open(SIDE_CHATS)
        val files = DraftFiles { phone.root }
        follow(files = files)
        val side = SideChatState(owner, "s")
        val key = DraftKey("test", SIDE_CHAT_PREFIX + "s")
        val reply = machine.hold("sideChats.send")
        side.draft = Draft("Why?")
        assertTrue(owner.drafts.saveCurrent(key))
        assertTrue(side.send())
        rest()
        assertEquals(1, machine.params("sideChats.send").size)
        assertEquals(1, owner.drafts.unsentMessageCount("test"))
        side.draft = Draft("Next")
        assertTrue(owner.drafts.saveCurrent(key))
        assertEquals("Why?\nNext", files.read().single().text)
        reply.complete(Unit)
        rest()
        assertEquals("Next", files.read().single().text)
    }

    @Test
    fun archivedMessageWaitsForSpaceBeforeLeavingTheOutbox() = runTest {
        open()
        val files = DraftFiles { phone.root }
        follow(files = files)
        away()
        write("keep me")
        val blocked = phone.newFile("drafts")
        machine.archive("s")
        back()
        assertEquals("keep me", load()[place].single().text)
        app?.cancel()
        assertTrue(blocked.delete())
        follow(files = files)
        assertEquals("keep me", files.read().single().text)
        assertTrue(load()[place].isEmpty())
        assertTrue(sends.isEmpty())
    }

    @Test fun tryingAgainKeepsTheQuoteLink() = retryQuote(trust = false)

    @Test fun trustingAndSendingAgainKeepsTheQuoteLink() = retryQuote(trust = true)

    @Test fun tryingAgainOnAnOlderServerKeepsOnlyTheWords() = retryQuote(false, false)

    private fun retryQuote(trust: Boolean, supported: Boolean = true) = runTest {
        if (supported) open(QUOTE_PLACES) else open()
        val message = ItemContent.User("> Same\n\nWhy?", quotes = listOf(QuoteLink("a1", 1, 0, 6)))
        val connection = checkNotNull(owner.connection)
        if (trust) controls.trustAndSendAgain(connection, "p", message)
        else controls.sendAgain(connection, message)
        rest()
        val sent = sends.single()
        assertEquals(message.text, sent.getValue("text").jsonPrimitive.content)
        if (supported) {
            val quote = sent.getValue("quotes").jsonArray.single().jsonObject
            assertEquals("a1", quote.getValue("item").jsonPrimitive.content)
            assertEquals(1L, quote.getValue("seq").jsonPrimitive.long)
            assertEquals(0, quote.getValue("start").jsonPrimitive.int)
            assertEquals(6, quote.getValue("end").jsonPrimitive.int)
        } else assertFalse("quotes" in sent)
    }

    private fun blockWrites() {
        val folder = phone.root.resolve("outbox")
        assertTrue(folder.renameTo(phone.root.resolve("saved")))
        phone.newFile("outbox")
    }

    private fun allowWrites() {
        val folder = phone.root.resolve("outbox")
        assertTrue(folder.delete())
        assertTrue(phone.root.resolve("saved").renameTo(folder))
    }

    @Test
    fun aRestartAfterSavingTheDraftButBeforeRemovingTheMessageDoesNotRepeatIt() = runTest {
        open()
        val files = DraftFiles { phone.root }
        follow(files = files)
        away()
        write("keep me")
        blockWrites()
        machine.failNext("sessions.send", "internal", "refused")
        back()
        assertEquals("keep me", files.read().single().text)
        app?.cancel()
        allowWrites()
        assertEquals("keep me", load()[place].single().text)
        follow(files = files)
        assertTrue(load()[place].isEmpty())
        assertEquals("keep me", controls.draft.text)
        assertEquals(listOf("keep me"), texts())
    }

    @Test
    fun fullStorageCannotCauseTwoAttemptsAcrossRestart() = runTest {
        open()
        val files = DraftFiles { phone.root }
        follow(files = files)
        away()
        write("keep me")
        val blocked = phone.newFile("drafts")
        blockWrites()
        machine.failNext("sessions.send", "internal", "refused")
        back()
        assertTrue(sends.isEmpty())
        app?.cancel()
        allowWrites()
        assertTrue(blocked.delete())
        follow(files = files)
        assertEquals(listOf("keep me"), texts())
        assertEquals("keep me", controls.draft.text)
        assertTrue(load()[place].isEmpty())
    }

    @Test
    fun recoveryRetriesOnlyTheDraftWhenSpaceReturns() = runTest {
        open()
        val files = DraftFiles { phone.root }
        follow(files = files)
        away()
        write("keep me")
        val reply = machine.hold("sessions.send")
        machine.failNext("sessions.send", "internal", "refused")
        back()
        val blocked = phone.newFile("drafts")
        blockWrites()
        reply.complete(Unit)
        rest()
        assertEquals("keep me", controls.draft.text)
        assertTrue(controls.held.rows(emptyList()).isEmpty())
        allowWrites()
        assertEquals("keep me", load()[place].single().text)
        assertTrue(blocked.delete())
        testScheduler.advanceTimeBy(2001)
        rest()
        assertTrue(load()[place].isEmpty())
        assertEquals("keep me", files.read().single().text)
        assertEquals(listOf("keep me"), texts())
    }

    @Test
    fun aMessageForAnArchiveOmittedFromTheResetStaysThere() = runTest {
        open()
        away()
        write("keep me")
        app?.cancel()
        machine.connect()
        machine.archive("s")
        machine.directory.subscribe(null)
        val lookup = machine.hold("sessions.get")
        follow(selected = "o")
        assertEquals("keep me", held.single().text)
        val requested = machine.params("sessions.get").last().getValue("sessions").jsonArray
        assertEquals("s", requested.single().jsonPrimitive.content)
        lookup.complete(Unit)
        rest()
        assertEquals("keep me", owner.drafts[place].text)
        assertTrue(held.isEmpty())
        assertTrue(sends.isEmpty())
    }

    @Test
    fun aDeletedSessionLeavesItsOfflineMessageInNewSession() = runTest {
        open()
        away()
        write("keep my words")
        app?.cancel()
        machine.connect()
        machine.removeSession("s")
        follow()
        assertEquals("keep my words", owner.drafts[DraftKey("test", null)].text)
        assertTrue(held.isEmpty())
        assertTrue(sends.isEmpty())
    }

    @Test
    fun aRefusalSurvivesFullDraftStorageAndRestartWithoutSendingAgain() = runTest {
        open()
        val files = DraftFiles { phone.root }
        follow(files = files)
        away()
        write("keep me")
        val blocked = phone.root.resolve("drafts")
        blocked.writeText("full")
        machine.failNext("sessions.send", "internal", "refused")
        back()
        assertEquals("keep me", load()[place].single().text)
        app?.cancel()
        away()
        assertTrue(blocked.delete())
        follow(files = files)
        assertTrue(held.isEmpty())
        assertEquals("keep me", files.read().single().text)
        back()
        assertEquals(listOf("keep me"), texts())
    }

    @Test
    fun dismissingFailedUndoReleasesLaterMessages() = runTest {
        open()
        away()
        write("remove")
        write("keep")
        val first = held.first()
        val list = controls.held
        list.remove(first, 6000)
        rest()
        assertNull(list.dismissAction(first))
        blockWrites()
        list.undo(first)
        testScheduler.advanceTimeBy(6001)
        allowWrites()
        back()
        assertTrue(sends.isEmpty())
        assertTrue(list.removed(first))
        checkNotNull(list.dismissAction(first)).invoke()
        rest()
        assertFalse(list.removed(first))
        assertNull(controls.failure)
        assertEquals(listOf("keep"), texts())
    }

    @Test
    fun reconnectingDuringFailedRemovalResumesDelivery() = runTest {
        open()
        machine.setQueue("s", emptyList())
        rest()
        away()
        val gate = CompletableDeferred<Unit>()
        var pause = false
        val io = Executor { task ->
            backgroundScope.launch {
                if (pause) gate.await()
                task.run()
            }
        }
            .asCoroutineDispatcher()
        follow(loaded = Outbox(OutboxFiles { phone.root }, io))
        write("first")
        write("second")
        pause = true
        blockWrites()
        controls.held.remove(held.first(), 6000)
        back()
        assertTrue(controls.held.removing(held.first()))
        assertTrue(sends.isEmpty())
        gate.complete(Unit)
        rest()
        assertEquals(listOf("first", "second"), texts().distinct())
        assertTrue(held.isEmpty())
        assertNull(controls.failure)
    }

    @Test
    fun failedUndoKeepsTheMessageAvailableForRetry() = runTest {
        open()
        away()
        write("keep")
        val message = held.single()
        controls.held.remove(message, 6000)
        rest()
        assertTrue(load()[place].isEmpty())
        blockWrites()
        controls.held.undo(message)
        testScheduler.advanceTimeBy(6001)
        rest()
        assertNotNull(controls.failure)
        assertTrue(controls.held.removed(message))
        assertTrue(held.isEmpty())
        allowWrites()
        controls.held.undo(message)
        rest()
        assertNull(controls.failure)
        follow()
        assertEquals(message, held.single())
        back()
        assertEquals(listOf("keep"), texts())
    }

    private suspend fun TestScope.failRemoval() {
        open()
        machine.setQueue("s", emptyList())
        rest()
        away()
        write("first")
        write("second")
        blockWrites()
        controls.held.remove(held.first(), 6000)
        rest()
        assertTrue(checkNotNull(controls.failure).contains("could not be removed"))
        allowWrites()
    }

    @Test
    fun failedRemovalWarningEndsWhenTheMessageGoesOut() = runTest {
        failRemoval()
        back()
        assertEquals(listOf("first", "second"), texts().distinct())
        assertNull(controls.failure)
    }

    @Test
    fun failedRemovalWarningDoesNotHideARefusal() = runTest {
        failRemoval()
        machine.failNext("sessions.send", "internal", "disk full")
        back()
        assertEquals("first", controls.draft.text)
        assertEquals("disk full", controls.failure)
    }

    @Test
    fun failedRemovalWarningLeavesOtherWarningsAloneOnRetry() = runTest {
        failRemoval()
        owner.drafts.warnings[place] = "Another warning"
        controls.held.remove(held.first(), 6000)
        rest()
        assertEquals("Another warning", controls.failure)
    }

    @Test
    fun failedRemovalKeepsTheRowUntilRemovalCanBeSaved() = runTest {
        open()
        away()
        write("remove")
        write("keep")
        val rows = held
        blockWrites()
        controls.held.remove(rows.first(), 6000)
        testScheduler.advanceTimeBy(6001)
        rest()
        assertEquals(rows, controls.held.rows(emptyList()))
        assertFalse(controls.held.removed(rows.first()))
        assertNotNull(controls.failure)
        allowWrites()
        controls.held.remove(rows.first(), 6000)
        testScheduler.advanceTimeBy(6001)
        rest()
        assertNull(controls.failure)
        follow()
        back()
        assertEquals(listOf("keep"), texts())
    }

    @Test
    fun reconnectingChecksAnAcceptedQuestionWithTheSideChatClosed() = runTest {
        open(SIDE_CHATS, SIDE_CHAT_KEYS, ARCHIVE_AFTER_MERGE)
        val side = owner.sideChat("s")
        side.show(owner.connection)
        rest()
        val reply = machine.hold("sideChats.send")
        side.draft = Draft("Why?")
        assertTrue(side.send())
        rest()
        away()
        side.hide()
        reply.complete(Unit)
        rest()
        assertEquals(listOf("s"), owner.drafts.waitingSessions("test"))
        back()
        androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
        rest()
        assertTrue(owner.drafts.waitingSessions("test").isEmpty())
        assertEquals(1, machine.params("sideChats.open").size)
        assertEquals(
            unsentSessions("test", emptyList()).params,
            machine.params("sessions.unsent").last(),
        )
    }

    @Test
    fun aSideChatDraftProtectsTheOwningSession() = runTest {
        open(MESSAGE_KEYS, ARCHIVE_AFTER_MERGE)
        val chat = SideChatState(owner, "s")
        chat.draft = Draft("Why?")
        androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
        rest()
        assertEquals(
            unsentSessions("test", listOf("s")).params,
            machine.params("sessions.unsent").last(),
        )
        chat.draft = Draft()
        androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
        rest()
        assertEquals(
            unsentSessions("test", emptyList()).params,
            machine.params("sessions.unsent").last(),
        )
    }

    @Test
    fun aDraftProtectsItsSessionUntilClearedOrSent() = runTest {
        open(MESSAGE_KEYS, ARCHIVE_AFTER_MERGE)
        fun checkDraft(text: String, sessions: List<String>) {
            controls.draft = Draft(text)
            androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
            rest()
            assertEquals(
                unsentSessions("test", sessions).params,
                machine.params("sessions.unsent").last(),
            )
        }
        checkDraft("a reply", listOf("s"))
        checkDraft("", emptyList())
        checkDraft("another", listOf("s"))
        assertTrue(controls.send(owner.connection, controls.draft, "fake", SendAction.SEND))
        rest()
        androidx.compose.runtime.snapshots.Snapshot.sendApplyNotifications()
        rest()
        assertEquals(
            unsentSessions("test", emptyList()).params,
            machine.params("sessions.unsent").last(),
        )
    }

    @Test
    fun tellsTheServerWhichSessionsHaveMessagesWaitingOnReconnect() = runTest {
        open(MESSAGE_KEYS, ARCHIVE_AFTER_MERGE)
        away()
        write("one")
        machine.hold("sessions.send")
        back()
        assertEquals(
            unsentSessions("test", listOf("s")).params,
            machine.params("sessions.unsent").last(),
        )
    }

    @Test
    fun aMessageThatWaitedForAConnectionAlsoWaitsForTheProjectToResume() = runTest {
        open(MESSAGE_KEYS, MISSIONS, MISSION_PAUSE)
        machine.change(machine.missions.add("shop", session = "s"))
        machine.change(
            FakeMachine.session("s").sessionData {
                putJsonObject("mission") { put("id", ScriptedMissions.id("shop")) }
            }
        )
        rest()
        away()
        write("Send the invoice")
        machine.change(machine.missions.add("shop", session = "s", pausedAt = 9))
        back()
        assertTrue(sends.isEmpty())
        assertEquals(1, held.size)
        controls.draft = Draft("Keep the receipt")
        assertFalse(controls.send(owner.connection, controls.draft, "fake", SendAction.SEND))
        assertEquals(PAUSED_REFUSAL, controls.failure)
        assertEquals("Keep the receipt", controls.draft.text)
        machine.change(machine.missions.add("shop", session = "s"))
        rest()
        assertEquals(listOf("Send the invoice"), texts())
        assertTrue(held.isEmpty())
        assertEquals("Keep the receipt", controls.draft.text)
    }

    @Test
    fun reconnectingDuringAnEditStillRequiresSavingBeforeDelivery() = runTest {
        open()
        away()
        write("old")
        val original = held.single()
        controls.held.edit(original)
        back()
        blockWrites()
        write("new", SendAction.SAVE)
        assertTrue(sends.isEmpty())
        assertEquals(original, held.single())
        assertEquals(original.key, controls.editing)
        assertEquals("new", controls.draft.text)
        assertNotNull(controls.failure)
    }

    @Test
    fun finishingASaveCannotClearAnAlreadyRestoredDraft() = runTest {
        open()
        away()
        write("old")
        controls.draft = Draft("aside")
        controls.held.edit(held.single())
        controls.draft = Draft("new")
        assertTrue(controls.send(null, controls.draft, "fake", SendAction.SAVE))
        assertTrue(controls.sending)
        controls.stopEditing()
        assertEquals("aside", controls.draft.text)
        rest()
        assertEquals("new", held.single().text)
        assertEquals("aside", controls.draft.text)
    }

    @Test
    fun reconnectingWaitsForUndoOrItsExpiryBeforeSendingLaterMessages() = runTest {
        for (undo in listOf(true, false)) {
            open()
            machine.setQueue("s", emptyList())
            rest()
            away()
            write("a")
            write("b")
            val a = held.first()
            controls.held.remove(a, 6000)
            back()
            assertTrue(sends.isEmpty())
            if (undo) controls.held.undo(a) else testScheduler.advanceTimeBy(6001)
            rest()
            assertEquals(if (undo) listOf("a", "b") else listOf("b"), texts().distinct())
        }
    }

    @Test
    fun aMessageWrittenDuringUndoQueuesBehindTheOneThatComesBack() = runTest {
        open()
        machine.setQueue("s", emptyList())
        rest()
        away()
        write("a")
        val a = held.single()
        controls.held.remove(a, 6000)
        back()
        write("b")
        assertTrue(sends.isEmpty())
        val row = FakeMachine.session("s")
        val queue = JsonObject(mapOf("count" to JsonPrimitive(0), "version" to JsonPrimitive(1)))
        val working = mapOf("state" to JsonPrimitive("working"), "queue" to queue)
        val data = JsonObject(row.getValue("data").jsonObject + working)
        machine.change(JsonObject(row + ("data" to data)))
        controls.held.undo(a)
        rest()
        assertEquals(listOf("a", "b"), texts().distinct())
        assertTrue(sends.none { it["delivery"]?.jsonPrimitive?.content == "start" })
    }

    @Test
    fun aKeylessSendWaitsUntilItsAttemptCanBeSaved() = runTest {
        open(features = emptyArray())
        away()
        write("only once")
        blockWrites()
        back()
        assertTrue(sends.isEmpty())
        assertEquals(UnsentState.WAITING, held.single().state)
        assertNotNull(controls.failure)
        away()
        allowWrites()
        back()
        assertEquals(listOf("only once"), texts())
        assertNull(controls.failure)
    }

    @Test
    fun savingAnAttemptLeavesOtherWarningsAlone() = runTest {
        open(features = emptyArray())
        away()
        write("only once")
        owner.drafts.warnings[place] = "Another warning"
        back()
        assertEquals(listOf("only once"), texts())
        assertEquals("Another warning", controls.failure)
    }

    @Test
    fun anOldQueueEntryMovingToTheTimelineDoesNotConfirmAnotherSend() = runTest {
        open(features = emptyArray())
        machine.setQueue("s", listOf(queued("old", "Continue")))
        rest()
        val gate = machine.stall("sessions.send")
        write("Continue")
        away()
        gate.complete(Unit)
        machine.setQueue("s", emptyList())
        machine.publish(
            "s",
            buildJsonObject {
                put("id", "old")
                put("seq", 1)
                put("rev", 1)
                put("time", System.currentTimeMillis())
                put("kind", "user")
                put("text", "Continue")
            },
        )
        back()
        assertEquals(listOf(UnsentState.UNSURE), held.map { it.state })
    }

    @Test
    fun upgradingTheServerDoesNotRetryAnAttemptMadeWithoutAKey() = runTest {
        open(features = emptyArray())
        val gate = machine.hold("sessions.send")
        write("once")
        assertNull(keys().single())
        assertEquals(1, arrived().size)
        away()
        gate.complete(Unit)
        follow()
        machine.features = listOf(MESSAGE_KEYS)
        back()
        assertEquals(1, sends.size)
    }

    @Test
    fun aFailedEditKeepsTheDraftAndOriginalMessage() = runTest {
        open()
        away()
        write("old")
        val original = held.single()
        controls.held.edit(original)
        blockWrites()
        write("new", SendAction.SAVE)
        assertEquals("new", controls.draft.text)
        assertEquals(original.key, controls.editing)
        assertEquals(original, held.single())
        assertNotNull(controls.failure)
    }

    @Test
    fun undoPutsAMessageBeforeLaterAdditions() = runTest {
        open()
        machine.setQueue("s", emptyList())
        rest()
        away()
        write("a")
        write("b")
        val b = held.last()
        controls.held.remove(b, 6000)
        write("c")
        val words = listOf("a", "b", "c")
        assertEquals(words, controls.held.rows(emptyList()).map { it.text })
        controls.held.undo(b)
        rest()
        assertEquals(words, load()[place].map { it.text })
        back()
        assertEquals(words, texts().distinct())
    }

    @Test
    fun typingDuringAnOfflineSaveCannotRepeatTheMessage() = runTest {
        open()
        away()
        controls.draft = Draft("first")
        assertTrue(controls.send(null, controls.draft, "fake", SendAction.SEND))
        assertTrue(controls.sending)
        controls.input.edit("first more")
        rest()
        assertTrue(controls.draft.empty)
        controls.input.edit("next")
        assertEquals("next", controls.draft.text)
    }

    @Test
    fun anEarlierIdenticalMessageDoesNotConfirmALostSend() = runTest {
        val earlier = buildJsonObject {
            put("id", "earlier")
            put("seq", 1)
            put("rev", 1)
            put("time", System.currentTimeMillis())
            put("kind", "user")
            put("text", "Continue")
        }
        machine =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s")),
                timelines = mapOf("s" to listOf(earlier)),
            )
        machine.features = emptyList()
        machine.connect()
        follow()
        assertEquals(listOf("earlier" to "Continue"), arrived())
        val gate = machine.hold("sessions.send")
        write("Continue")
        assertNull(keys().single())
        away()
        gate.complete(Unit)
        follow()
        back()
        assertEquals(listOf(UnsentState.UNSURE), held.map { it.state })
        assertEquals(1, sends.size)
    }

    @Test
    fun onlyOneNewMatchOnAnOlderServerConfirmsDelivery() = runTest {
        for (count in 0..2) {
            open(features = emptyArray())
            val entry = queued("old", "Continue")
            val old = JsonObject(entry + ("at" to JsonPrimitive(System.currentTimeMillis())))
            machine.setQueue("s", listOf(old))
            rest()
            val gate = machine.hold("sessions.send")
            write("Continue")
            away()
            gate.complete(Unit)
            for (n in 1..count) {
                val item = buildJsonObject {
                    put("id", "new-$n")
                    put("seq", n)
                    put("rev", n)
                    put("time", System.currentTimeMillis())
                    put("kind", "user")
                    put("text", "Continue")
                }
                machine.publish("s", item)
            }
            follow()
            back()
            assertEquals(count == 1, held.isEmpty())
            if (count != 1) {
                val queue =
                    (owner.actions.queue(checkNotNull(owner.connection), "s")
                            as SessionResult.Success)
                        .value
                assertEquals(listOf(UnsentState.UNSURE), controls.held.rows(queue).map { it.state })
                owner.unsent.remove("s", held.single().key)
                rest()
            }
            assertEquals(1, sends.size)
        }
    }

    @Test
    fun aCompleteTemporaryFileCannotBringBackARemovedMessage() = runTest {
        open()
        away()
        write("cancelled")
        val folder = phone.root.resolve("outbox")
        val temporary = folder.resolve("draft1.tmp")
        assertTrue(folder.resolve(draftFileName(place)).renameTo(temporary))
        follow()
        val recovered = held
        for (message in recovered) owner.unsent.remove("s", message.key)
        rest()
        follow()
        back()
        assertTrue(sends.isEmpty())
        assertTrue(recovered.isEmpty())
        assertFalse(temporary.exists())
    }

    @Test
    fun overlappingRemovalsKeepTheirOrderWhicheverIsUndoneFirst() = runTest {
        for (reverse in listOf(true, false)) {
            open()
            machine.setQueue("s", emptyList())
            rest()
            away()
            val words = listOf("one", "two")
            words.forEach { write(it) }
            val rows = held
            val list = controls.held
            rows.reversed().forEach { list.remove(it, 6000) }
            assertEquals(rows, list.rows(emptyList()))
            rest()
            assertTrue(held.isEmpty())
            for (row in if (reverse) rows.reversed() else rows) {
                list.undo(row)
                assertEquals(rows, list.rows(emptyList()))
            }
            rest()
            assertEquals(rows, load()[place])
            back()
            assertEquals(words, texts().distinct())
        }
    }

    @Test
    fun aFailedOfflineWriteLeavesTheDraftOnThePhone() = runTest {
        open()
        away()
        phone.newFile("outbox")
        val files = DraftFiles { phone.root }
        files.write(SavedDraft(place, "keep me"))
        follow(files = files)
        assertTrue(controls.send(null, controls.draft, "fake", SendAction.SEND))
        rest()
        assertEquals("keep me", controls.draft.text)
        assertNotNull(controls.failure)
        assertTrue(held.isEmpty())
        follow(files = files)
        assertEquals("keep me", controls.draft.text)
        back()
        assertTrue(sends.isEmpty())
    }

    @Test
    fun offlineDictationWaitsForSendAndSurvivesRestartInTheIntendedSession() = runTest {
        open()
        val last = KeptList("test", KeptLists { phone.root }, owner.shownDirectory().forTheList())
        away()
        machine =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s"), FakeMachine.session("o")),
            )
        machine.features = listOf(MESSAGE_KEYS)
        follow(last = last)
        assertNull(controls.epoch)
        val speech = TestRecognition()
        val dictation = owner.dictation
        dictation.togglePhone(controls, speech) { true }
        speech.last.words.preview("discarded preview")
        dictation.stop(controls)
        speech.last.words.result("Check the list")
        rest()
        assertTrue(held.isEmpty())
        controls.input.change(TextFieldValue("Check the new list", TextRange(18)))
        dictation.togglePhone(controls, speech) { true }
        speech.last.words.preview("more preview")
        dictation.finishAndSend(controls) { controls.sendWritten(SendAction.SEND) { 0 } }
        rest()
        assertTrue(held.isEmpty())
        speech.last.words.result("today")
        speech.last.words.result("twice")
        rest()
        val text = "Check the new list today"
        assertEquals(text, held.single().text)
        assertEquals(UnsentState.WAITING, held.single().state)
        assertTrue(controls.draft.empty)
        assertFalse(kept().single().contains("preview"))
        val key = held.single().key
        follow(selected = "o", last = last)
        assertEquals(text, held.single().text)
        assertTrue(sends.isEmpty())
        back()
        away()
        back()
        assertEquals(listOf(key), keys())
        assertEquals("s", sends.single().getValue("session").jsonPrimitive.content)
        assertEquals(listOf(key to text), arrived())
        assertTrue(held.isEmpty())
        assertTrue(machine.calls.none { it.method.startsWith("dictation.") })
    }

    @Test
    fun aMessageOutlivesTheAppAndGoesOutOnceWhenTheComputerIsBack() = runTest {
        open()
        away()
        write("while away")
        assertTrue(controls.draft.empty)
        assertTrue(sends.isEmpty())
        val key = held.single().key
        assertEquals(UnsentState.WAITING, held.single().state)
        assertTrue(kept().single().contains(key))
        follow()
        assertEquals(key, held.single().key)
        back()
        assertEquals(listOf<String?>(key), keys())
        assertEquals(listOf(key to "while away"), arrived())
        assertTrue(held.isEmpty())
        assertTrue(kept().isEmpty())
    }

    @Test
    fun whatThePhoneKeptStandsBeforeAMessageWrittenBeforeItWasRead() = runTest {
        open()
        away()
        write("kept")
        val kept = held.single()
        fun late(text: String) =
            newOutbox().also { late ->
                late.change(place) {
                    it + kept.copy(key = text, content = kept.content.copy(text = text))
                }
            }
        val first = late("first")
        first.load()
        assertEquals(listOf(kept.key, "first"), first[place].map { it.key })
        first.load()
        first.save()
        val second = late("second")
        second.save()
        assertEquals(listOf(kept.key, "first", "second"), second[place].map { it.key })
        assertEquals(second[place], load()[place])
    }

    private suspend fun TestScope.changeOf(text: String, to: String) {
        away()
        write(text)
        write("the next one")
        controls.held.edit(held.first())
        controls.draft = Draft(to)
    }

    @Test
    fun aMessageThatIsChangedWaitsOnlyWhileItsSessionIsOpen() = runTest {
        open()
        changeOf("first words", "better words")
        back()
        assertTrue(sends.isEmpty())
        owner.selected.value = "o"
        rest()
        assertEquals(listOf("first words"), texts())
        assertEquals("the next one", held.single().text)
        owner.selected.value = "s"
        rest()
        controls.followQueue(emptyList())
        assertNull(controls.editing)
        assertEquals("better words", controls.draft.text)
        assertTrue(checkNotNull(controls.note).contains("Your version is still in the box."))
    }

    @Test
    fun aMessageThatWasOpenedAndNotChangedLeavesNothingInTheBox() = runTest {
        open()
        changeOf("first words", "first words")
        owner.selected.value = "o"
        back()
        assertEquals(listOf("first words"), texts())
        assertEquals("the next one", held.single().text)
        owner.selected.value = "s"
        rest()
        assertNull(controls.editing)
        assertTrue(controls.draft.empty)
        assertNull(controls.failure)
    }

    @Test
    fun aChangeIsKeptWhenItsMessageNoLongerWaits() = runTest {
        for (gone in listOf(true, false)) {
            open()
            changeOf("first words", "better words")
            outbox.change(place) { all ->
                if (gone) all.drop(1) else all.map { it.copy(state = UnsentState.TRIED) }
            }
            if (gone) controls.followQueue(emptyList())
            else assertTrue(controls.send(null, controls.draft, "fake", SendAction.SAVE))
            assertNull(controls.editing)
            assertEquals("better words", controls.draft.text)
            assertTrue(checkNotNull(controls.note).contains("no longer"))
            assertTrue(held.none { it.text == "better words" })
        }
    }

    @Test
    fun aLostAnswerSendsTheSameKeyAgainAndAddsNothing() = runTest {
        open()
        val gate = machine.hold("sessions.send")
        write("only once")
        assertEquals(UnsentState.TRIED, held.single().state)
        assertEquals(held, controls.held.onTheirWay(emptyList()))
        away()
        gate.complete(Unit)
        back()
        assertEquals(2, sends.size)
        assertEquals(1, keys().distinct().size)
        assertEquals(1, arrived().size)
        assertTrue(controls.draft.empty)
        assertNull(controls.failure)
        assertTrue(held.isEmpty())
    }

    @Test
    fun theAppMayCloseWhileTheAnswerIsOnItsWay() = runTest {
        open()
        machine.hold("sessions.send")
        write("only once")
        assertTrue(kept().single().contains("TRIED"))
        away()
        follow()
        back()
        assertEquals(2, sends.size)
        assertEquals(1, arrived().size)
        assertTrue(held.isEmpty())
    }

    @Test
    fun aServerWithoutKeysIsAskedForTheMessageBeforeItGoesOutAgain() = runTest {
        open()
        machine.features = emptyList()
        away()
        back()
        val gate = machine.hold("sessions.send")
        write("only once")
        assertNull(keys().single())
        away()
        gate.complete(Unit)
        back()
        assertEquals(1, sends.size)
        val unsure = held.single()
        assertEquals(UnsentState.UNSURE, unsure.state)
        assertFalse(owner.unsent.sends("s"))
        machine.change(FakeMachine.session("s"))
        controls.held.again(unsure)
        rest()
        assertEquals(2, sends.size)
        assertTrue(held.isEmpty())
    }

    @Test
    fun aMessageThatAnOlderServerShowsIsNotSentAgain() = runTest {
        open()
        val now = System.currentTimeMillis()
        val message = UnsentMessage("k", now, SavedText("known", emptyList(), emptyList()))
        fun item(text: String, time: Long) =
            TimelineItem("item", 1, 1, time, ItemContent.User(text), 0)
        assertTrue(message.isIn(item("known", now + 100)))
        assertFalse(message.isIn(item("other", now + 100)))
        assertFalse(message.isIn(item("known", now - 60_000)))
        val file = Attachment("f", AttachmentKind.FILE, "plan.txt", 4, null)
        val withFile = ItemContent.User("known", listOf(file))
        assertFalse(message.isIn(item("known", now).copy(content = withFile)))
        assertTrue(message.isIn(item("changed by the server", 0).copy(id = "k")))
    }

    @Test fun aQueuedMessageStaysGoneWhenTheQueueDrainsImmediately() = drainQueue(read = true)

    @Test fun aMessageCanReachTheConversationBeforeTheQueueIsRead() = drainQueue(read = false)

    @Test
    fun aQueuedMessageCanArriveBeforeTheSendReply() = drainQueue(read = false, holdReply = true)

    private fun drainQueue(read: Boolean, holdReply: Boolean = false) = runTest {
        open()
        machine.setQueue("s", emptyList())
        rest()
        write("later")
        val reply = if (holdReply) machine.hold("sessions.send") else null
        val reading = if (read) null else machine.hold("sessions.queue")
        write("later", SendAction.QUEUE)
        val key = checkNotNull(keys().last())
        val queue = checkNotNull(owner.queue.entries(controls, checkNotNull(owner.connection)))
        if (read) {
            assertEquals(key, queue.single().id)
            assertTrue(controls.held.rows(queue).isEmpty())
        } else assertEquals(key, controls.held.rows(queue).single().key)
        machine.setQueue("s", emptyList())
        reading?.complete(Unit)
        machine.publish(
            "s",
            buildJsonObject {
                put("id", key)
                put("seq", 2)
                put("rev", 2)
                put("time", System.currentTimeMillis())
                put("kind", "user")
                put("text", "later")
            },
        )
        rest()
        val items = checkNotNull(owner.timeline.value).snapshot.value.items
        assertEquals(key, items.last().id)
        if (reply != null) {
            assertEquals(UnsentState.TRIED, held.single().state)
            assertTrue(controls.held.rows(emptyList(), items).isEmpty())
            reply.complete(Unit)
            rest()
        }
        assertTrue(held.isEmpty())
        assertTrue(controls.held.rows(emptyList()).isEmpty())
    }

    @Test
    fun messagesGoOutInTheirOrderAndLaterOnesWaitForTheTurn() = runTest {
        open()
        machine.setQueue("s", emptyList())
        rest()
        away()
        write("first")
        write("second")
        val old = System.currentTimeMillis() - 60_000
        outbox.change(place) { all -> all.map { it.copy(at = old) } }
        back()
        assertEquals(listOf("first", "second"), texts().distinct())
        assertEquals(listOf("first"), arrived().map { it.second })
        assertEquals(
            listOf("second"),
            machine.waiting("s").map { it.getValue("text").jsonPrimitive.content },
        )
        assertTrue(held.isEmpty())
    }

    @Test
    fun aLateCorrectionThatFindsATurnRunningGoesToThatTurn() = runTest {
        open()
        machine.capabilities("steer")
        write("go")
        away()
        write("second", SendAction.STEER)
        write("third", SendAction.STEER)
        val old = System.currentTimeMillis() - 60_000
        outbox.change(place) { all -> all.map { it.copy(at = old) } }
        machine.change(FakeMachine.session("s"))
        machine.setQueue("s", emptyList())
        back()
        assertEquals(
            listOf("second" to "steer", "third" to "steer"),
            machine.waiting("s").map { row ->
                fun text(name: String) = row.getValue(name).jsonPrimitive.content
                text("text") to text("kind")
            },
        )
        assertTrue(held.isEmpty())
    }

    private fun tries() = sends.map {
        it.getValue("text").jsonPrimitive.content to it["delivery"]?.jsonPrimitive?.content
    }

    private fun waiting() =
        machine.waiting("s").map { row ->
            fun text(name: String) = row.getValue(name).jsonPrimitive.content
            text("text") to text("kind")
        }

    private fun TestScope.listSteers() {
        machine.capabilities("steer")
        owner.agents.refresh(checkNotNull(owner.connection), fresh = true)
        rest()
    }

    /** Sends "first", whose turn runs without the app having heard of it. */
    private suspend fun TestScope.openUnheard(
        vararg features: String = arrayOf(MESSAGE_KEYS),
        steers: Boolean = true,
        queue: Boolean = true,
    ) {
        open(*features)
        if (steers) listSteers()
        write("first")
        machine.change(FakeMachine.session("s"))
        if (queue) machine.setQueue("s", emptyList())
        rest()
    }

    private val steered = listOf("first" to null, "second" to null, "second" to "steer")
    private val queued = steered.take(2) + ("second" to "queue")

    private fun assertNothingLeft() {
        assertTrue(controls.draft.empty)
        assertNull(controls.failure)
        assertTrue(held.isEmpty())
    }

    @Test
    fun aSecondMessageRightAfterTheFirstGoesIntoTheTurnThatItBegan() = runTest {
        openUnheard()
        write("second")
        assertEquals(steered, tries())
        assertNotNull(keys()[1])
        assertEquals(keys()[1], keys()[2])
        assertEquals(listOf("second" to "steer"), waiting())
        assertNothingLeft()
    }

    @Test
    fun aSecondMessageIsQueuedWhenMessagesWaitForTheEnd() = runTest {
        openUnheard(MESSAGE_KEYS, SavedSettings.FEATURE)
        owner.waitForEnd = { true }
        write("second")
        assertEquals(queued, tries())
        assertEquals(keys()[1], keys()[2])
        assertEquals(listOf("second" to "follow-up"), waiting())
        assertNothingLeft()
    }

    @Test
    fun aServerWithoutTheSettingGetsTheSecondMessageInTheTurn() = runTest {
        openUnheard()
        owner.waitForEnd = { true }
        write("second")
        assertEquals(steered, tries())
    }

    @Test
    fun aSecondMessageIsQueuedForAnAgentKnownToTakeNoneInATurn() = runTest {
        openUnheard(steers = false)
        write("second")
        assertEquals(queued, tries())
        assertEquals(listOf("second" to "follow-up"), waiting())
        assertNothingLeft()
    }

    @Test
    fun aSecondMessageIsQueuedWhenTheAgentTurnsOutToTakeNoneInATurn() = runTest {
        openUnheard()
        machine.capabilities()
        write("second")
        assertEquals(steered + ("second" to "queue"), tries())
        assertEquals(1, keys().drop(1).distinct().size)
        assertEquals(listOf("second" to "follow-up"), waiting())
        assertNothingLeft()
    }

    @Test
    fun messagesSentWhileTheFirstIsOnItsWayGoIntoItsTurnInOrder() = runTest {
        open()
        listSteers()
        machine.setQueue("s", emptyList())
        rest()
        val first = machine.stall("sessions.send")
        for (text in listOf("first", "second", "third")) write(text)
        assertEquals(listOf("first" to null), tries())
        first.complete(Unit)
        rest()
        assertEquals(listOf("first"), arrived().map { it.second })
        assertEquals(listOf("second" to "steer", "third" to "steer"), waiting())
        assertEquals(3, keys().distinct().size)
        assertNothingLeft()
    }

    @Test
    fun aMessageRefusedInEveryWayIsInTheBoxOnceWithTheLastReason() = runTest {
        openUnheard()
        machine.sends("sessions.send") {
            val way = it["delivery"]?.jsonPrimitive?.content ?: "start"
            ReplyError(ErrorCodes.SESSION_BUSY, "Not taken as $way")
        }
        write("second")
        testScheduler.advanceTimeBy(5000)
        rest()
        assertEquals(steered + ("second" to "queue"), tries())
        assertEquals("second", controls.draft.text)
        assertEquals("Not taken as queue", controls.failure)
        assertTrue(held.isEmpty())
    }

    @Test
    fun anotherRefusalAtFirstIsNotSentInAnotherWay() = runTest {
        for (code in listOf("internal", ErrorCodes.UNSUPPORTED)) {
            openUnheard()
            machine.failNext("sessions.send", code, "not this one")
            write("second")
            assertEquals(steered.take(2), tries())
            assertEquals("second", controls.draft.text)
            assertNotNull(controls.failure)
        }
    }

    @Test
    fun aMessageInThePlaceOfAnotherIsNotSentInAnotherWayWhenTheSessionIsBusy() = runTest {
        openUnheard(MESSAGE_KEYS, GUARDED_EDITS)
        controls.editSent("u1", ItemContent.User("first words"))
        controls.draft = controls.draft.edit("better words", ProtocolLimits.MAX_MESSAGE_LENGTH)
        machine.failNext("sessions.send", ErrorCodes.SESSION_BUSY, "busy")
        assertTrue(controls.send(owner.connection, controls.draft, "fake", SendAction.SEND))
        rest()
        assertEquals(2, sends.size)
        assertEquals("better words", controls.draft.text)
        assertEquals("u1", controls.replacing)
        assertNotNull(controls.failure)
    }

    @Test
    fun aSecondTryThatDidNotLeaveThePhoneGoesWhenTheComputerIsBack() = runTest {
        openUnheard()
        val refusal = machine.stall("sessions.send")
        write("second")
        refusal.complete(Unit)
        backgroundScope.launch { machine.drop() }
        rest()
        assertEquals(steered.take(2), tries())
        assertEquals("second", held.single().text)
        assertTrue(controls.draft.empty)
        back()
        assertEquals(steered.take(2) + queued.drop(1), tries())
        assertEquals(2, keys().distinct().size)
        assertEquals(listOf("second" to "follow-up"), waiting())
        assertNothingLeft()
    }

    @Test
    fun aSecondTryWhoseReplyIsLostIsTakenOnce() = runTest {
        openUnheard()
        machine.hold("sessions.send").complete(Unit)
        val reply = machine.hold("sessions.send")
        write("second")
        assertEquals(steered, tries())
        away()
        reply.complete(Unit)
        assertTrue(controls.draft.empty)
        back()
        assertEquals(4, sends.size)
        assertEquals(2, keys().distinct().size)
        assertEquals(listOf("second" to "steer"), waiting())
        assertNothingLeft()
    }

    @Test
    fun aSecondMessageIsTakenByAServerWithoutKeys() = runTest {
        openUnheard(*emptyArray())
        write("second")
        assertEquals(steered, tries())
        assertTrue(keys().all { it == null })
        assertEquals(listOf("second" to "steer"), waiting())
        assertNothingLeft()
    }

    @Test
    fun aSessionWithoutAQueueRefusesTheSecondMessage() = runTest {
        openUnheard(queue = false)
        write("second")
        assertEquals(steered.take(2), tries())
        assertEquals("second", controls.draft.text)
        assertNotNull(controls.failure)
    }

    @Test
    fun aWaitingMessageCanBeChangedRemovedAndPutBack() = runTest {
        open()
        away()
        for (text in listOf("one", "two", "three")) write(text)
        val rows = controls.held.rows(emptyList())
        assertEquals(listOf("one", "two", "three"), rows.map { it.text })
        controls.held.remove(rows[1], 6000)
        assertFalse(controls.held.removed(rows[1]))
        assertTrue(controls.held.blocks(rows[1]))
        rest()
        assertEquals(listOf("one", "three"), held.map { it.text })
        assertEquals(rows, controls.held.rows(emptyList()))
        assertTrue(controls.held.removed(rows[1]))
        controls.held.undo(rows[1])
        assertTrue(controls.held.removed(rows[1]))
        rest()
        assertEquals(rows, held)
        controls.held.remove(rows[1], 6000)
        testScheduler.advanceTimeBy(6001)
        rest()
        assertEquals(listOf("one", "three"), controls.held.rows(emptyList()).map { it.text })
        controls.draft = Draft("something else")
        controls.held.edit(rows[0])
        assertTrue(controls.held.changes)
        assertEquals("one", controls.draft.text)
        back()
        assertTrue(sends.isEmpty())
        away()
        write("changed", SendAction.SAVE)
        assertEquals("something else", controls.draft.text)
        assertEquals(listOf("changed", "three"), held.map { it.text })
        assertNotEquals(rows[0].key, held.first().key)
        back()
        assertEquals("changed", texts().first())
    }

    @Test fun sendAndGoWaitsForItsOwnReplyBehindAnotherOnlineSend() = behindAnotherSend(false)

    @Test fun disconnectingWhileAnotherSendIsAheadCancelsTheJump() = behindAnotherSend(true)

    private fun behindAnotherSend(disconnect: Boolean) = runTest {
        open()
        machine.setQueue("s", emptyList())
        rest()
        val first = machine.stall("sessions.send")
        write("first")
        var moves = 0
        controls.draft = Draft("second")
        assertTrue(
            controls.send(owner.connection, controls.draft, "fake", SendAction.SEND) { moves++ }
        )
        rest()
        assertEquals(0, moves)
        if (disconnect) away()
        first.complete(Unit)
        if (disconnect) back()
        rest()
        assertEquals(listOf("first", "second"), texts().distinct())
        assertTrue(held.isEmpty())
        assertEquals(if (disconnect) 0 else 1, moves)
    }

    @Test
    fun onlyTheFirstSuccessfulAttemptCanOpenAnotherSession() = runTest {
        open()
        var moves = 0
        fun submit(text: String) {
            controls.draft = Draft(text)
            assertTrue(
                controls.send(owner.connection, controls.draft, "fake", SendAction.SEND) { moves++ }
            )
            rest()
        }
        machine.failNext("sessions.send", "internal", "disk full")
        submit("first")
        assertEquals(0, moves)
        away()
        submit("second")
        back()
        assertEquals(listOf("first", "second"), texts())
        assertEquals(0, moves)
        machine.play("s", Turn.REPLY)
        rest()
        submit("third")
        assertEquals(1, moves)
    }

    @Test
    fun aRefusedMessageReturnsToTheBoxWithTheReason() = runTest {
        open()
        machine.failNext("sessions.send", "internal", "disk full")
        write("keep me")
        assertEquals("keep me", controls.draft.text)
        assertEquals("disk full", controls.failure)
        assertTrue(held.isEmpty())
        val first = keys().single()
        write("keep me")
        assertNotEquals(first, keys().last())
    }

    private suspend fun user(id: String, seq: Int, rev: Int = seq) {
        machine.publish(
            "s",
            buildJsonObject {
                put("id", id)
                put("seq", seq)
                put("rev", rev)
                put("time", System.currentTimeMillis())
                put("kind", "user")
                put("text", id)
            },
        )
    }

    @Test
    fun anOlderServerKeepsAMessageRestoredBehindTheCursor() = runTest {
        open()
        user("u1", 1, 8)
        rest()
        editSent("u1", "better words")
        away()
        assertTrue(controls.send(null, controls.draft, "fake", SendAction.SEND))
        rest()
        user("u2", 3, 3)
        back()
        assertTrue(sends.isEmpty())
        assertEquals("better words", controls.draft.text)
        assertTrue(controls.failure.orEmpty().contains("Send again"))
    }

    @Test
    fun anOlderServerChecksPastAPageOfWorkInTheSameTurn() = runTest {
        for (newTurn in listOf(false, true)) {
            open()
            user("u1", 1)
            rest()
            editSent("first words", "better words")
            away()
            assertTrue(controls.send(null, controls.draft, "fake", SendAction.SEND))
            rest()
            if (newTurn)
                machine.publish(
                    "s",
                    buildJsonObject {
                        put("id", "next")
                        put("seq", 2)
                        put("rev", 2)
                        put("time", 2)
                        put("kind", "notice")
                        put("startsTurn", true)
                        put("text", "Started")
                    },
                )
            repeat(50) { machine.write("s", "work") }
            back()
            assertEquals(if (newTurn) emptyList() else listOf("better words"), texts())
            if (newTurn) assertTrue(controls.failure.orEmpty().contains("Send again"))
        }
    }

    @Test
    fun anInterruptedTimelineCheckKeepsTheEditPending() = runTest {
        open(features = emptyArray())
        editSent("first words", "better words")
        away()
        assertTrue(controls.send(null, controls.draft, "fake", SendAction.SEND))
        rest()
        val pending = held.single()
        val gate = machine.stall("timeline.fetch")
        back()
        assertTrue(sends.isEmpty())
        away()
        gate.complete(Unit)
        rest()
        assertEquals(listOf(pending), held)
        assertNull(controls.failure)
        follow()
        back()
        assertEquals(listOf("better words"), texts())
        assertEquals("u1", sends.single().getValue("replaces").jsonPrimitive.content)
    }

    @Test
    fun aNewerTurnKeepsAnOfflineEditUntilSendAgain() = runTest {
        open()
        user("u1", 1)
        rest()
        editSent("u1", "better words")
        away()
        assertTrue(controls.send(null, controls.draft, "fake", SendAction.SEND))
        rest()
        user("u2", 2)
        machine.write("s", "Done")
        follow()
        back()
        assertTrue(sends.isEmpty())
        assertEquals("better words", controls.draft.text)
        assertEquals("u1", controls.replacing)
        assertTrue(controls.failure.orEmpty().contains("Send again"))
    }

    @Test
    fun aGuardedEditKeepsItsPositionOverARestart() = runTest {
        open(MESSAGE_KEYS, GUARDED_EDITS)
        machine.write("s", "Answer")
        rest()
        editSent("first words", "better words")
        away()
        assertTrue(controls.send(null, controls.draft, "fake", SendAction.SEND))
        rest()
        follow()
        machine.failNext("sessions.send", "not_allowed", "Send again")
        back()
        assertEquals("1", sends.single().getValue("replaceThrough").jsonPrimitive.content)
        assertEquals("u1", controls.replacing)
        assertEquals("better words", controls.draft.text)
        assertEquals("Send again", controls.failure)
    }

    private fun editSent(text: String, to: String) {
        val file = Attachment("f1", AttachmentKind.FILE, "plan.txt", 4, null)
        controls.draft = Draft("half a thought")
        controls.editSent("u1", ItemContent.User(text, attachments = listOf(file)))
        controls.draft = controls.draft.edit(to, ProtocolLimits.MAX_MESSAGE_LENGTH)
    }

    @Test
    fun aMessageInThePlaceOfASentOneWaitsAsSuchAlsoWhenTheAppCloses() = runTest {
        open()
        away()
        editSent("first words", "better words")
        assertTrue(controls.send(null, controls.draft, "fake", SendAction.SEND))
        rest()
        assertEquals("half a thought", controls.draft.text)
        assertNull(controls.replacing)
        follow()
        machine.failNext("sessions.send", "internal", "disk full")
        back()
        val sent = sends.single()
        assertEquals("u1", sent.getValue("replaces").jsonPrimitive.content)
        assertEquals("true", sent.getValue("again").jsonPrimitive.content)
        assertNull(sent["delivery"])
        assertEquals("better words", controls.draft.text)
        assertEquals("u1", controls.replacing)
        assertTrue(controls.draft.chips.single().again)
        assertEquals("disk full", controls.failure)
    }

    @Test
    fun theWordsForAnArchivedOrMissingSessionAreKept() = runTest {
        for (gone in listOf(false, true)) {
            open()
            away()
            write("keep my words")
            app?.cancel()
            machine.connect()
            if (!gone) machine.archive("s")
            else {
                machine.removeSession("s")
                machine.removeProject("p")
            }
            follow()
            assertTrue(sends.isEmpty())
            assertTrue(held.isEmpty())
            val box = if (gone) DraftKey("test", null) else place
            assertEquals("keep my words", owner.drafts[box].text)
            val why = checkNotNull(owner.drafts.warnings[box])
            assertTrue(why, if (gone) "is gone" in why else "was archived" in why)
        }
    }

    @Test
    fun aKeyInTheTextIsNotKeptOnThePhoneAndSuchAMessageIsNotSentAsIs() = runTest {
        open()
        away()
        val secret = "sk-ant-api03-" + "A1b2C3d4".repeat(12)
        write("use $secret")
        assertFalse(secret in kept().single())
        follow()
        back()
        assertTrue(sends.isEmpty())
        assertTrue(controls.draft.text.startsWith("use "))
        assertEquals(HIDDEN_IN_DRAFT, controls.failure)
    }

    @Test
    fun aMessageGoesOutWhileAnotherSessionIsOpen() = runTest {
        open()
        away()
        write("while away")
        owner.selected.value = null
        rest()
        back()
        assertEquals(listOf("while away"), texts())
    }

    @Test
    fun theLastWordsBeforeALostConnectionGoToTheNextOne() = runTest {
        open()
        val states = MutableStateFlow(machine.state.value)
        follow(
            object : MachineLink by machine {
                override val state = states
            }
        )
        states.value = MachineState.Idle
        write("between two")
        assertTrue(sends.isEmpty())
        states.value = machine.state.value
        rest()
        assertEquals(listOf("between two"), texts())
    }

    @Test
    fun removingAComputerRemovesItsMessages() = runTest {
        open()
        away()
        write("while away")
        owner.drafts.removeMachine("test")
        outbox.save()
        assertTrue(held.isEmpty())
        assertTrue(kept().isEmpty())
    }
}
