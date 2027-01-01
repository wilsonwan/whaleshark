package io.github.wilsonwan.whaleshark

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

internal fun picked(name: String, release: () -> Unit = {}) =
    PickedFile(name, 1L, false, release) { byteArrayOf(42).inputStream() }

internal fun MessageInput.add(vararg files: PickedFile) =
    attach(checkNotNull(attachmentTarget()), files.toList(), emptyList())

class UploadDraftTest {
    @get:Rule val phone = TemporaryFolder()
    private lateinit var fake: FakeMachine
    private lateinit var machine: MachineSessions
    private val composer
        get() = checkNotNull(machine.composer)

    private val input
        get() = composer.input

    private val connection
        get() = checkNotNull(machine.connection)

    private val agent
        get() = checkNotNull(machine.agents.agent(connection, "fake"))

    private val uploads
        get() = fake.params("attachments.upload")

    private val sends
        get() = fake.params("sessions.send")

    private suspend fun TestScope.open(files: Boolean = true, disk: DraftFiles? = null) {
        fake = FakeMachine(backgroundScope)
        if (disk != null) fake.features = listOf(LARGE_ATTACHMENTS)
        fake.connect()
        if (files) fake.capabilities("images", "files", "steer") else fake.capabilities()
        machine =
            MachineSessions(
                fake,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                drafts = Drafts(disk, storage = StandardTestDispatcher(testScheduler)),
            )
        machine.selected.value = "s"
        testScheduler.runCurrent()
    }

    @Test
    fun offlinePicturesArePrivateOrderedCopiesAfterRecreation() = runTest {
        val files = DraftFiles { phone.root }
        open(disk = files)
        fake.drop()
        testScheduler.runCurrent()
        val sources = List(30) { byteArrayOf(it.toByte()) }
        input.edit("look")
        input.add(
            *sources
                .mapIndexed { i, bytes ->
                    PickedFile("$i.jpg", 1, true) { bytes.inputStream() }
                }
                .toTypedArray()
        )
        assertFalse(input.draft.sendable)
        testScheduler.runCurrent()
        assertTrue(input.draft.sendable)
        assertTrue(uploads.isEmpty())
        val key = DraftKey("test", "s")
        assertTrue(machine.drafts.saveCurrent(key))
        sources.forEach { it.fill(0) }
        val restored = Drafts(files, storage = StandardTestDispatcher(testScheduler))
        restored.load()
        assertEquals("look", restored[key].text)
        assertEquals(30, restored[key].chips.size)
        restored[key].chips.forEachIndexed { i, chip ->
            assertSame(ChipState.Local, chip.state)
            assertEquals("$i.jpg", chip.name)
            val saved = checkNotNull(chip.saved)
            assertEquals(i, files.copies.source(saved).open().use { it.read() })
        }
        assertEquals(4L, pictureBudget(listOf(1L, 9L, 10L), 9, 10))
    }

    @Test
    fun aFailedCopyKeepsTheWordsAndCanBeRetried() = runTest {
        open(disk = DraftFiles { phone.root })
        fake.drop()
        testScheduler.runCurrent()
        var full = true
        input.edit("stay")
        input.add(
            PickedFile("notes", 1, false) {
                if (full) throw java.io.IOException()
                byteArrayOf(1).inputStream()
            }
        )
        testScheduler.runCurrent()
        val chip = input.draft.chips.single()
        assertTrue(chip.state is ChipState.Failed)
        assertFalse(input.draft.sendable)
        full = false
        input.retry(checkNotNull(input.attachmentTarget()), chip)
        testScheduler.runCurrent()
        assertTrue(input.draft.sendable)
        assertEquals("stay", input.draft.text)
    }

    @Test
    fun savedPageNoteTravelsOnlyWithItsPicture() = runTest {
        open()
        fake.uploadMediaType = "image/png"
        input.put(Draft("My draft"))
        val note = "Move this" + PAGE_DATA + fenced("{}")
        val image =
            PickedFile("note-1.png", 1L, true, pageNote = note) { byteArrayOf(42).inputStream() }
        assertTrue(input.add(image))
        testScheduler.runCurrent()
        val files = DraftFiles { phone.root }
        val key = DraftKey("test", "s")
        val saved = input.draft.saved()
        files.write(SavedDraft(key, saved.text, files = saved.files))
        val restored = Drafts(files)
        restored.load()
        val draft = restored[key]
        assertEquals(note, draft.chips.single().pageNote)
        assertEquals("note-1.png · $note\n\nMy draft", draft.message)
        assertEquals(draft.message, UnsentMessage("one", 1, draft.saved()).text)
        assertEquals("My draft", draft.withChips(emptyList()).message)
        draft.chips.single().lose()
        assertEquals("My draft", draft.message)
    }

    @Test
    fun savedPasteSurvivesRestartAndCanUploadAgainAfterExpiry() = runTest {
        open()
        val long = "x".repeat(5001)
        input.type(TextFieldValue(long, TextRange(long.length)))
        testScheduler.runCurrent()
        val files = DraftFiles { phone.root }
        val key = DraftKey("test", "s")
        val saved = input.draft.saved().files.single()
        for (since in listOf(saved.since, 0L)) {
            files.write(SavedDraft(key, "Explain", files = listOf(saved.copy(since = since))))
            val restored = Drafts(files)
            restored.load()
            val draft = restored[key]
            val chip = draft.chips.single()
            assertEquals(long, chip.pasted)
            if (since == 0L) {
                assertFalse(draft.sendable)
                machine.drafts[key] = draft
                input.retry(checkNotNull(input.attachmentTarget()), chip)
                testScheduler.runCurrent()
                assertEquals(2, uploads.size)
                assertArrayEquals(long.encodeToByteArray(), fake.uploaded.last())
                assertTrue(draft.sendable)
            } else assertNotNull(chip.ready)
        }
    }

    @Test
    fun aRefusedPasteSurvivesUndoingGoBack() = runTest {
        open()
        val key = DraftKey("test", "s")
        val returned = "message 3"
        machine.drafts.giveBack(key, Draft(returned), item = "u3")
        val long = "x".repeat(5001)
        val gate = fake.hold("attachments.upload")
        fake.failNext("attachments.upload", "internal", "full")
        input.type(TextFieldValue(returned + long, TextRange(returned.length + long.length)))
        testScheduler.runCurrent()
        assertEquals(long, input.draft.chips.single().pasted)
        machine.drafts.takeBack(key)
        assertEquals("", input.draft.text)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(long, input.draft.text)
        assertTrue(input.draft.chips.isEmpty())
    }

    @Test
    fun aPasteOutsideTheDraftReturnsAtTheCurrentCaret() = runTest {
        open()
        val long = "x".repeat(5001)
        input.change(TextFieldValue("ab", TextRange(1)))
        input.type(TextFieldValue("a${long}b", TextRange(1 + long.length)))
        input.putIn(input.draft.chips.single(), TextRange(3))
        assertEquals("a${long}b", input.draft.text)
        assertTrue(input.draft.chips.isEmpty())
    }

    @Test
    fun aRefusedPasteFollowsEditsWithoutReplacingNewWords() = runTest {
        open()
        val long = "x".repeat(5001)
        val gate = fake.hold("attachments.upload")
        fake.failNext("attachments.upload", "internal", "full")
        input.change(TextFieldValue("ab", TextRange(1)))
        input.type(TextFieldValue("a${long}b", TextRange(1 + long.length)))
        testScheduler.runCurrent()
        input.change(TextFieldValue("first ab", TextRange(6)))
        input.change(TextFieldValue("first ab last", TextRange(9, 13)))
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("first a${long}b last", input.draft.text)
        assertTrue(input.draft.chips.isEmpty())
    }

    @Test
    fun aRefusedPasteWithAnInvalidRangeReturnsAtTheCaret() = runTest {
        open()
        val paste = "x".repeat(5001)
        val gate = fake.hold("attachments.upload")
        fake.failNext("attachments.upload", "internal", "full")
        input.change(TextFieldValue("ab", TextRange(2)))
        input.type(TextFieldValue("ab$paste", TextRange(2 + paste.length)))
        testScheduler.runCurrent()
        val chip = input.draft.chips.single()
        chip.pasteRange = TextRange(1, 3)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("ab$paste", input.draft.text)
        assertTrue(input.draft.chips.isEmpty())
    }

    @Test
    fun puttingBackAnOversizedPasteAllowsEditingButBlocksSending() = runTest {
        open()
        val long = "x".repeat(100001)
        input.type(TextFieldValue(long, TextRange(long.length)))
        testScheduler.runCurrent()
        input.putIn(input.draft.chips.single())
        assertTrue(input.draft.chips.isEmpty())
        assertEquals(long, input.draft.text)
        assertFalse(composer.send(connection, input.draft, "fake", SendAction.SEND))
        input.edit(long + "y")
        assertEquals(long + "y", input.draft.text)
        input.edit(long.dropLast(1))
        assertTrue(input.draft.sendable)
    }

    @Test
    fun anOlderConnectionWithoutFileSupportKeepsThePasteInline() = runTest {
        open(files = false)
        val long = "x".repeat(5001)
        val next = TextFieldValue(long, TextRange(long.length))
        input.type(next)
        testScheduler.runCurrent()
        assertEquals(long, input.draft.text)
        assertTrue(uploads.isEmpty())
        input.change(TextFieldValue(""))
        fake.capabilities("files")
        machine.agents.refresh(connection)
        testScheduler.runCurrent()
        input.type(next)
        testScheduler.runCurrent()
        assertEquals(long, input.draft.chips.single().pasted)
        assertEquals(1, uploads.size)
    }

    @Test
    fun largePastesUploadAndReturnAtTheCurrentSelection() = runTest {
        open()
        val text = "🦈".repeat(5000)
        input.type(TextFieldValue(text, TextRange(text.length)))
        assertEquals(text, input.draft.text)
        input.change(TextFieldValue("ab", TextRange(1)))
        val long = text + "!"
        input.type(TextFieldValue("a${long}b", TextRange(long.length + 1)))
        assertEquals("ab", input.draft.text)
        testScheduler.runCurrent()
        assertArrayEquals(long.encodeToByteArray(), fake.uploaded.single())
        val chip = input.draft.chips.single()
        assertEquals(long, chip.pasted)
        input.moveCaret(2)
        input.putIn(chip)
        assertEquals("ab$long", input.draft.text)
        assertEquals(TextRange(long.length + 2), input.value.selection)
        assertTrue(input.draft.chips.isEmpty())
    }

    @Test
    fun lineLimitAndRefusalKeepTheWords() = runTest {
        open()
        val short = "x\r\n".repeat(79)
        val long = short + "x\n"
        fun paste(text: String) {
            input.change(TextFieldValue(""))
            input.type(TextFieldValue(text, TextRange(text.length)))
        }
        paste(short)
        assertEquals(short, input.draft.text)
        fake.failNext("attachments.upload", "internal", "full")
        paste(long)
        assertEquals(long, input.draft.chips.single().pasted)
        testScheduler.runCurrent()
        assertEquals(long, input.draft.text)
        assertTrue(input.draft.chips.isEmpty())
        input.add(*List(10) { picked("next$it") }.toTypedArray())
        paste(long)
        assertEquals(long, input.draft.text)
        assertTrue(input.attachmentErrors.isEmpty())
    }

    @Test
    fun aPasteOverTheFileLimitGoesThroughTheUsualMessageLengthCheck() = runTest {
        open()
        val large = "x".repeat(ProtocolLimits.MAX_FILE_BYTES + 1)
        input.type(TextFieldValue(large, TextRange(large.length)))
        testScheduler.runCurrent()
        assertEquals(large.length, input.draft.attempted)
        assertTrue(input.draft.chips.isEmpty())
        assertTrue(uploads.isEmpty())
        val fits = large.take(5001)
        input.type(TextFieldValue(fits, TextRange(fits.length)))
        testScheduler.runCurrent()
        assertEquals(fits, input.draft.chips.single().pasted)
        assertEquals(1, uploads.size)
    }

    @Test
    fun aPasteCountsItsUtf8BytesAlongsideTheOtherFiles() = runTest {
        open()
        val max = legacyAttachments.file
        val remaining = legacyAttachments.total - 2 * max
        val files =
            listOf(max, max, remaining - 6000).mapIndexed { index, size ->
                Attachment("file$index", AttachmentKind.FILE, "note.txt", size.toLong(), null)
            }
        composer.draft = Draft(attachments = files)
        val text = "é".repeat(5001)
        val paste = TextFieldValue(text, TextRange(text.length))
        input.type(paste)
        testScheduler.runCurrent()
        assertEquals(text, input.draft.text)
        assertEquals(files, input.draft.attachments)
        assertTrue(uploads.isEmpty())
        composer.draft = Draft(attachments = files.dropLast(1))
        input.type(paste)
        testScheduler.runCurrent()
        assertEquals(text, input.draft.chips.last().pasted)
        assertEquals(1, uploads.size)
    }

    @Test
    fun failedUploadStopsAnExchangeWithoutLosingEitherMessage() = runTest {
        open()
        input.edit("first")
        input.exchange()
        val kept = input.kept.single()
        fake.failNext("attachments.upload", "storage_full", "server")
        input.edit("second")
        input.add(picked("one"))
        testScheduler.runCurrent()
        val before = input.draft
        assertTrue(before.chips.single().state is ChipState.Failed)
        input.exchange(kept)
        assertTrue(input.attachmentErrors.single().contains("failed files"))
        assertSame(before, input.draft)
        assertEquals(listOf(kept), input.kept)
    }

    @Test
    fun keepWaitsForTheFileAndSendsItOnlyAfterPickingTheMessage() = runTest {
        open()
        val gate = fake.hold("attachments.upload")
        input.add(picked("one"))
        testScheduler.runCurrent()
        input.exchange()
        assertTrue(input.kept.isEmpty())
        assertTrue(input.attachmentErrors.single().contains("uploads"))
        gate.complete(Unit)
        testScheduler.runCurrent()
        input.exchange()
        assertTrue(input.draft.empty)
        assertTrue(input.attachmentErrors.isEmpty())
        assertTrue(sends.isEmpty())
        input.exchange(input.kept.single())
        assertTrue(input.kept.isEmpty())
        composer.send(connection, input.draft, "fake", SendAction.SEND)
        testScheduler.runCurrent()
        assertEquals(sendMessage("s", "", attachments = listOf("upload-1")).params, sends.single())
    }

    @Test
    fun allLimitsIncludeWaitingChipsAndCountUnicodeCodePoints() = runTest {
        open()
        val mib = 1024L * 1024
        fun chip(size: Long, image: Boolean = false, name: String = "x") =
            UploadChip(PickedFile(name, size, image) { error("must not open") })
        for (image in listOf(false, true)) {
            val max = (if (image) 5 else 20) * mib
            assertNull(chip(max, image).rejection(emptyList(), agent))
            assertNotNull(chip(max + 1, image).rejection(emptyList(), agent))
            assertNotNull(
                chip(0, image).rejection(emptyList(), agent.copy(images = !image, files = image))
            )
        }
        assertNotNull(chip(-1).rejection(emptyList(), agent))
        val two = List(2) { chip(20 * mib) }
        assertNull(chip(10 * mib).rejection(two, agent))
        assertNotNull(chip(10 * mib + 1).rejection(two, agent))
        for (length in listOf(0, 1, 255, 256)) {
            val problem = chip(0, name = "🦈".repeat(length)).rejection(emptyList(), agent)
            assertEquals(length in 1..255, problem == null)
        }
        var released = 0
        input.add(picked("first"))
        input.add(*List(10) { picked("next$it") { released++ } }.toTypedArray())
        assertEquals(10, input.draft.chips.size)
        assertTrue(input.attachmentErrors.single().contains("next9"))
        assertEquals(1, released)
        assertFalse(composer.canRecover)
        testScheduler.runCurrent()
        assertEquals(10, uploads.size)
        assertEquals(10, released)
    }

    @Test
    fun anUploadKeepsTheAppOpenAndNoneStartsWhileItCloses() = runTest {
        open()
        val gate = fake.hold("attachments.upload")
        assertFalse(machine.occupied)
        input.add(picked("one"))
        testScheduler.runCurrent()
        assertTrue(machine.occupied)
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertFalse(machine.occupied)
        machine.closing = { true }
        var released = 0
        input.add(picked("two") { released++ })
        testScheduler.runCurrent()
        assertEquals(1, released)
        assertEquals(1, uploads.size)
        assertEquals(listOf(CLOSING), input.attachmentErrors)
    }

    @Test
    fun reversedRepliesAndEditsKeepOrderAndAnAttachmentAloneCanSend() = runTest {
        open()
        val gate = fake.hold("attachments.upload")
        input.add(picked("one"), picked("two"))
        testScheduler.runCurrent()
        input.edit("  ")
        assertEquals(listOf("two"), input.draft.attachments.map { it.name })
        assertEquals("Waiting for uploads", input.draft.attachmentProblem(agent))
        composer.send(connection, input.draft, "fake", SendAction.SEND)
        testScheduler.runCurrent()
        assertTrue(sends.isEmpty())
        gate.complete(Unit)
        testScheduler.runCurrent()
        val submitted = input.draft
        assertEquals(listOf("one", "two"), submitted.attachments.map { it.name })
        val send = fake.hold("sessions.send")
        repeat(2) { composer.send(connection, submitted, "fake", SendAction.SEND) }
        testScheduler.runCurrent()
        assertTrue(input.draft.empty)
        input.edit("newer")
        send.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(
            sendMessage("s", "  ", attachments = listOf("upload-1", "upload-2")).params,
            sends.single(),
        )
        assertEquals("newer", input.draft.text)
        assertTrue(input.draft.chips.isEmpty())
    }

    @Test
    fun retryReopensOnlyOnRequestAndChecksAccessAndCapabilities() = runTest {
        open()
        var released = 0
        var opened = 0
        fake.failNext("attachments.upload", "storage_full", "server")
        input.add(
            PickedFile("capture", 1, false, { released++ }) {
                if (++opened == 2) throw SecurityException("private path")
                byteArrayOf(1).inputStream()
            }
        )
        testScheduler.runCurrent()
        val chip = input.draft.chips.single()
        assertEquals(
            "The server has no room for this attachment.",
            (chip.state as ChipState.Failed).message,
        )
        assertEquals("Remove the attachments that failed", input.draft.attachmentProblem(agent))
        fun refresh(capability: String) {
            fake.capabilities(capability)
            machine.agents.refresh(connection)
            testScheduler.runCurrent()
            input.retry(input.attachmentTarget()!!, chip)
            testScheduler.runCurrent()
        }
        refresh("images")
        assertEquals(1, opened)
        refresh("files")
        assertTrue((chip.state as ChipState.Failed).message.contains("Attach the file again"))
        assertEquals(0, released)
        fake.uploadMediaType = "image/png"
        refresh("files")
        assertEquals(1, released)
        assertEquals(AttachmentKind.IMAGE, chip.kind)
        assertEquals("image/png", chip.ready!!.mediaType)
        assertEquals(INCOMPATIBLE, input.draft.attachmentProblem(agent))
        composer.send(connection, input.draft, "fake", SendAction.SEND)
        testScheduler.runCurrent()
        assertTrue(sends.isEmpty())
        input.remove(input.draft, chip)
        assertTrue(input.draft.empty)
        assertEquals(1, released)
    }

    @Test
    fun activeAndQueuedChipsStayOnTheirConnectionAcrossNavigation() = runTest {
        open()
        val gates = List(2) { fake.hold("attachments.upload") }
        val original = input
        var opened = 0
        input.add(
            picked("a"),
            picked("b"),
            PickedFile("c", 0, false) {
                opened++
                byteArrayOf().inputStream()
            },
        )
        testScheduler.runCurrent()
        assertEquals(2, uploads.size)
        assertSame(ChipState.Waiting, input.draft.chips.last().state)
        machine.selected.value = null
        testScheduler.runCurrent()
        fake.drop()
        testScheduler.runCurrent()
        fake.connect()
        machine.selected.value = "s"
        gates.forEach { it.complete(Unit) }
        testScheduler.runCurrent()
        assertSame(original.draft, input.draft)
        assertEquals(3, input.draft.chips.size)
        assertTrue(input.draft.chips.all { it.state is ChipState.Failed })
        assertEquals(0, opened)
        assertEquals(2, uploads.size)
        input.retry(input.attachmentTarget()!!, input.draft.chips.last())
        testScheduler.runCurrent()
        assertEquals(1, opened)
        assertEquals(3, uploads.size)
    }

    @Test
    fun staleSelectionsReleaseTheirCapturesWithoutChangingEitherDraft() = runTest {
        open()
        var released = 0
        fun stale(target: AttachmentTarget) {
            target.input.attach(target, listOf(picked("old") { released++ }), emptyList())
            assertTrue(target.input.draft.chips.isEmpty())
        }
        val edited = input.attachmentTarget()!!
        input.edit("newer")
        stale(edited)
        val left = input.attachmentTarget()!!
        machine.selected.value = null
        testScheduler.runCurrent()
        stale(left)
        val form = machine.newSession
        form.open(null)
        testScheduler.runCurrent()
        val before = form.input.attachmentTarget()!!
        fake.drop()
        fake.connect()
        testScheduler.runCurrent()
        stale(before)
        val again = form.input.attachmentTarget()!!
        form.close()
        form.open(null)
        testScheduler.runCurrent()
        stale(again)
        assertEquals(4, released)
        assertTrue(uploads.isEmpty())
    }

    @Test
    fun removalEvictionAndMachineDeletionReleaseActiveAndWaitingSources() = runTest {
        for (action in listOf("remove", "evict", "machine", "discard")) {
            open()
            var released = 0
            val gates = List(2) { fake.hold("attachments.upload") }
            input.add(*List(3) { picked("photo$it") { released++ } }.toTypedArray())
            testScheduler.runCurrent()
            when (action) {
                "remove" -> input.draft.chips.reversed().forEach { input.remove(input.draft, it) }
                "evict" ->
                    repeat(MOST_DRAFTS) { machine.drafts[DraftKey("other", "$it")] = Draft("keep") }
                "machine" -> machine.drafts.removeMachine(machine.machineId)
                else -> composer.draft = Draft()
            }
            gates.forEach { it.complete(Unit) }
            testScheduler.runCurrent()
            assertEquals(3, released)
            assertTrue(input.draft.empty)
            assertEquals(2, uploads.size)
        }
    }

    @Test
    fun waitingSourceChecksTheCurrentAgentBeforeOpening() = runTest {
        open()
        val gates = List(2) { fake.hold("attachments.upload") }
        var opened = false
        input.add(
            picked("one"),
            picked("two"),
            PickedFile("third", 1, false) {
                opened = true
                byteArrayOf(1).inputStream()
            },
        )
        testScheduler.runCurrent()
        assertSame(ChipState.Waiting, input.draft.chips.last().state)
        fake.capabilities("images")
        machine.agents.refresh(connection)
        testScheduler.runCurrent()
        gates.forEach { it.complete(Unit) }
        testScheduler.runCurrent()
        assertFalse(opened)
        assertEquals(2, uploads.size)
        assertEquals(INCOMPATIBLE, (input.draft.chips.last().state as ChipState.Failed).message)
    }

    @Test
    fun activeAndCompletedChipsDoNotRestartAndUseTheStoredMetadata() = runTest {
        open()
        fake.uploadName = "stored.pdf"
        fake.uploadSize = 42
        val hold = fake.hold("attachments.upload")
        input.add(picked("original"))
        testScheduler.runCurrent()
        val chip = input.draft.chips.single()
        chip.upload(machine, connection) { "fake" }
        testScheduler.runCurrent()
        assertEquals(1, uploads.size)
        hold.complete(Unit)
        testScheduler.runCurrent()
        val ready = chip.state
        assertTrue(ready is ChipState.Ready)
        assertEquals("stored.pdf", chip.name)
        assertEquals(42L, chip.size)
        chip.upload(machine, connection) { "fake" }
        testScheduler.runCurrent()
        assertSame(ready, chip.state)
        assertEquals(1, uploads.size)
    }

    @Test
    fun waitingAndDuplicateAttachmentsBlockTextMessages() = runTest {
        open()
        val waiting = Draft("hello", chips = listOf(UploadChip(picked("file"))))
        assertFalse(waiting.sendable)
        assertEquals("Waiting for uploads", waiting.attachmentProblem(agent))
        val file = Attachment("id", AttachmentKind.FILE, "file", 1, null)
        assertTrue(Draft("hello", attachments = listOf(file)).sendable)
        assertFalse(Draft("hello", attachments = listOf(file, file)).sendable)
    }

    @Test
    fun reservationsAreUniqueAndSendingDraftsSurviveEviction() {
        val drafts = Drafts()
        val oldest = DraftKey("test", "oldest")
        assertTrue(drafts.reserve(oldest))
        assertFalse(drafts.reserve(oldest))
        drafts.release(oldest, Draft("sending"))
        drafts.beginSend(oldest)
        repeat(MOST_DRAFTS) { drafts[DraftKey("test", "$it")] = Draft("other") }
        assertEquals("sending", drafts[oldest].text)
        assertTrue(drafts[DraftKey("test", "0")].empty)
        assertEquals("other", drafts[DraftKey("test", "${MOST_DRAFTS - 1}")].text)
    }

    @Test
    fun suggestionsOnlySucceedWhenStored() = runTest {
        open()
        val key = DraftKey(machine.machineId, composer.id)
        assertTrue(machine.drafts.reserve(key))
        assertFalse(composer.suggest("Hello"))
        assertTrue(composer.draft.empty)
        machine.drafts.release(key, null)
        assertTrue(composer.suggest("Hello"))
        assertEquals("Hello", composer.draft.text)
    }

    @Test
    fun pickerRequiresAnActiveEditableDraftAndTheExactConnection() = runTest {
        open()
        val target = input.attachmentTarget()!!
        assertFalse(input.current(target.copy(connection = connection.copy())))
        val key = DraftKey(machine.machineId, composer.id)
        assertTrue(machine.drafts.reserve(key))
        assertNull(input.attachmentTarget())
        machine.drafts.release(key, null)
        machine.drafts.beginSend(key)
        assertNull(input.attachmentTarget())
        machine.drafts.finishSend(key)
        fake.capabilities("steer")
        machine.agents.refresh(connection)
        testScheduler.runCurrent()
        assertNull(input.attachmentTarget())
        fake.capabilities("images")
        machine.agents.refresh(connection)
        testScheduler.runCurrent()
        assertNotNull(input.attachmentTarget())
        machine.scope.cancel()
        assertNull(input.attachmentTarget())
    }

    @Test
    fun fullDraftStoreReleasesSelectionsWithoutUploading() = runTest {
        open()
        repeat(MOST_DRAFTS) { assertTrue(machine.drafts.reserve(DraftKey("other", "$it"))) }
        var released = 0
        input.add(picked("file") { released++ })
        testScheduler.runCurrent()
        assertEquals(1, released)
        assertTrue(input.draft.empty)
        assertTrue(uploads.isEmpty())
        assertEquals(listOf("All draft slots are busy. Try again."), input.attachmentErrors)
    }

    @Test
    fun retryAndRemovalRejectStaleOrAbsentChipsAndRetryRequiresFailure() = runTest {
        open()
        fake.failNext("attachments.upload", "storage_full", "server")
        input.add(picked("failed"))
        testScheduler.runCurrent()
        val stale = input.attachmentTarget()!!
        val failed = stale.draft.chips.single()
        assertTrue(failed.state is ChipState.Failed)
        input.edit("updated")
        val current = input.attachmentTarget()!!
        val waiting = UploadChip(picked("waiting"))
        input.remove(stale.draft, failed)
        input.remove(current.draft, waiting)
        assertSame(current.draft, input.draft)
        input.retry(stale, failed)
        testScheduler.runCurrent()
        assertEquals(1, uploads.size)
        val absent = UploadChip(picked("absent"))
        fake.failNext("attachments.upload", "storage_full", "server")
        absent.upload(machine, connection) { "fake" }
        testScheduler.runCurrent()
        assertTrue(absent.state is ChipState.Failed)
        input.retry(current, absent)
        testScheduler.runCurrent()
        assertEquals(2, uploads.size)
        composer.draft = Draft(chips = listOf(waiting))
        input.retry(input.attachmentTarget()!!, waiting)
        testScheduler.runCurrent()
        assertSame(ChipState.Waiting, waiting.state)
        assertEquals(2, uploads.size)
    }
}
