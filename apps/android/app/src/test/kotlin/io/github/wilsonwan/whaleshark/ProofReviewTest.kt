package io.github.wilsonwan.whaleshark

import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.core.graphics.createBitmap
import io.github.wilsonwan.whaleshark.protocol.MAX_PROOF_PART_BYTES
import io.github.wilsonwan.whaleshark.protocol.MESSAGE_KEYS
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

private const val ASKS = "What should be different here?"

@OptIn(ExperimentalCoroutinesApi::class)
@Config(shadows = [ConversationClock::class, PageCalls::class])
class ProofReviewTest : ConversationFixture() {
    private val folder: File = Files.createTempDirectory("proof-videos").toFile()
    private val speakers = FakeSpeakers(quick = true)
    private val video = ByteArray(300_000) { it.toByte() }
    private var film: ScriptedFilm? = null

    @Before
    fun install() {
        provider()
        PageCalls.reset()
    }

    private fun tag(id: String) = compose.onNodeWithTag(id)

    private fun count(id: String) = compose.onAllNodesWithTag(id).fetchSemanticsNodes().size

    private fun proof(state: String = "ready", shows: JsonObjectBuilder.() -> Unit) =
        buildJsonObject {
            put("id", "p1")
            put("kind", "proof")
            put("seq", 1)
            put("rev", 1)
            put("time", 1)
            put("proof", "pairing")
            put("title", "Pairing")
            put("advice", "Take it.")
            putJsonObject("shows", shows)
            put("state", state)
        }

    private val picture = proof { put("kind", "picture") }
    private val comparison = proof { put("kind", "comparison") }
    private val film21 = proof {
        put("kind", "video")
        put("width", 100)
        put("height", 200)
        put("size", video.size)
        put("duration", 21_000)
        putJsonArray("sentences") {
            addJsonObject {
                put("at", 0)
                put("text", "This is the list.")
            }
            addJsonObject {
                put("at", 8_000)
                put("text", "It is found.")
            }
        }
    }

    private suspend fun TestScope.start(
        item: JsonObject,
        images: Boolean = true,
        keys: Boolean = false,
        withDictation: Boolean = false,
        proofId: String = "pairing",
    ): FakeMachine {
        val fake =
            open(1, { item }) {
                capabilities("steer", *if (images) arrayOf("images") else emptyArray())
                if (keys) features += MESSAGE_KEYS
                if (withDictation) features += "dictation"
                imageRead()
                this.images["p1:picture"] = testPng(100, 200)
                this.images["p1:before"] = testPng(100, 200)
                this.images["p1:after"] = testPng(100, 200)
                proofs.offer(mapOf("p1" to video))
                drop()
                connect()
            }
        sessions.proofVideos = ProofVideos { folder }
        sessions.films = {
            ScriptedFilm(testScheduler.timeSource, 20_000) {
                    createBitmap(100, 200).also { still -> still.eraseColor(Color.RED) }
                }
                .also { film = it }
        }
        until { count("proof-$proofId") == 1 }
        return fake
    }

    /** Makes the session a thread of a project, where work can be taken as it is. */
    private suspend fun FakeMachine.intoProject() {
        change(missions.add("shop", session = "chat-id"))
        change(
            FakeMachine.session("s").sessionData {
                putJsonObject("mission") {
                    put("id", ScriptedMissions.id("shop"))
                    put("part", ScriptedMissions.id("cart"))
                }
            }
        )
    }

    private fun TestScope.until(holds: () -> Boolean) =
        compose.waitUntil(10_000) {
            pass(100)
            holds()
        }

    private fun TestScope.pass(ms: Long) {
        testScheduler.advanceTimeBy(ms)
        compose.mainClock.advanceTimeBy(ms)
        repeat(3) { settle() }
    }

    private fun TestScope.look() {
        tag("proof-pairing").performClick()
        repeat(3) { settle() }
        tag("proof-review").assertExists()
    }

    private fun canMark() =
        compose
            .onAllNodes(hasTestTag("proof-touch") and hasClickAction())
            .fetchSemanticsNodes()
            .size == 1

    private fun TestScope.press(x: Float, y: Float) {
        until { canMark() }
        tag("proof-touch").performTouchInput {
            val part = minOf(width / 100f, height / 200f)
            click(center + Offset((x - 0.5f) * 100 * part, (y - 0.5f) * 200 * part))
        }
        pass(400)
    }

    private fun TestScope.write(words: String) {
        tag("proof-words").performTextReplacement(words)
        tag("proof-save").performClick()
        repeat(3) { settle() }
    }

    private fun FakeMachine.sent() = params("sessions.send")

    private fun JsonObject.text() = getValue("text").jsonPrimitive.content

    private suspend fun savedReviews(machine: String) =
        sessions.drafts.run { unsentMessageCount(machine, savedProofs(machine)) }

    @Test
    fun aCardSaysWhatThereIsToSee() = runTest {
        start(film21)
        tag("proof-pairing")
            .assertContentDescriptionEquals("Pairing. Take it. Video, 21 seconds")
            .assertHasClickAction()
        awaitPreview()
    }

    @Test
    fun aSavedCartPictureOpensWithoutABrowser() = runTest {
        val cart =
            JsonObject(
                picture +
                    mapOf(
                        "title" to JsonPrimitive("One item in the cart"),
                        "proof" to JsonPrimitive("cart"),
                        "advice" to JsonPrimitive("Keep this layout."),
                    )
            )
        val fake = start(cart, proofId = "cart")
        awaitPreview()
        tag("proof-cart").performClick()
        settle()
        tag("proof-review").assertExists()
        until {
            compose
                .onAllNodesWithTag("proof-picture", useUnmergedTree = true)
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        val source = fake.params("images.read").first().getValue("source").jsonObject
        assertEquals("proof", source.getValue("kind").jsonPrimitive.content)
        assertEquals("p1", source.getValue("item").jsonPrimitive.content)
        assertEquals("picture", source.getValue("picture").jsonPrimitive.content)
    }

    @Test
    fun aLoadedPreviewOpensAfterDisconnecting() = runTest {
        val fake = start(picture)
        awaitPreview()
        fake.drop()
        settle()
        look()
        until {
            compose
                .onAllNodesWithTag("proof-picture", useUnmergedTree = true)
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        assertEquals(1, fake.params("images.read").size)
    }

    private fun TestScope.awaitPreview() {
        until {
            compose
                .onAllNodesWithTag("proof-preview", useUnmergedTree = true)
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
    }

    @Test
    fun aProofThatIsGoneIsOneQuietLine() = runTest {
        start(proof("gone") { put("kind", "picture") })
        tag("proof-pairing")
            .assertTextEquals("Pairing · Not kept any more. Ask the agent to show it again.")
            .assertHasNoClickAction()
    }

    @Test
    fun reviewMessagesWaitForTheEndWhenSelected() = runTest {
        val phone = PhoneSettings().apply { waitForEnd(true) }
        val panel = mutableStateOf<ReviewComments?>(null)
        around = { content ->
            CompositionLocalProvider(LocalPhoneSettings provides phone) {
                val comments = panel.value
                if (comments == null) content() else CommentPanel(comments) {}
            }
        }
        val fake = start(picture)
        fake.drop()
        fake.keepsSettings()
        fake.connect()
        fake.change(FakeMachine.session("s").sessionData { put("state", "working") })
        fake.setQueue("s", emptyList())
        repeat(3) { settle() }
        look()
        press(0.5f, 0.5f)
        write("Bigger")
        tag("proof-send").performClick()
        until { count("proof-review") == 0 }

        val comments = ReviewComments(sessions, "s", null)
        comments.start("a.ts", LinePlace(false, 1, "let a", "row"))
        comments.open!!.text = "Name it"
        comments.save()
        panel.value = comments
        repeat(3) { settle() }
        tag("comments-send").performClick()
        until { fake.sent().size == 2 }
        assertEquals(
            listOf("queue", "queue"),
            fake.sent().map { it["delivery"]?.jsonPrimitive?.content },
        )
    }

    @Test
    fun outsideAProjectThereIsNothingToTakeOnlyNotesToSend() = runTest {
        start(picture)
        look()
        tag("proof-send").assertDoesNotExist()
        press(0.5f, 0.5f)
        write("Bigger")
        tag("proof-send").assertTextEquals("Send my notes")
    }

    @Test
    fun aProofWithoutNotesIsTakenInAProject() = runTest {
        val fake = start(picture)
        fake.intoProject()
        look()
        tag("proof-send").assertTextEquals("Take it").performClick()
        until { count("proof-review") == 0 }
        val sent = fake.sent().single()
        assertEquals("I looked at “Pairing” and take it as it is.", sent.text())
        assertNull(sent["attachments"])
        assertNull(sent["key"])
    }

    @Test
    fun retryingNotesAfterLosingTheReplyDoesNotQueueAnotherCopy() = runTest {
        val fake = start(picture, keys = true)
        fake.setQueue("s", emptyList())
        look()
        press(0.5f, 0.5f)
        write("Bigger")
        val reply = fake.hold("sessions.send")
        tag("proof-send").performClick()
        until { sessions.proofs.shown?.row?.state == SessionState.WORKING }
        fake.drop()
        until { sessions.proofs.shown?.failure != null }
        reply.complete(Unit)
        fake.connect()
        until { sessions.connection != null }
        press(0.25f, 0.25f)
        write("Temporary")
        tag("proof-note-2").performClick()
        tag("proof-remove").performClick()
        tag("proof-send").performClick()
        until { count("proof-review") == 0 }
        assertEquals(2, fake.sent().size)
        assertEquals(fake.sent().first().getValue("key"), fake.sent().last().getValue("key"))
        assertEquals(0, fake.waiting("s").size)
    }

    @Test
    fun addingANoteWaitsForSpeechAndIncludesEditsDuringTranscription() = runTest {
        shadowOf(compose.activity.application)
            .grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        val fake = start(picture, withDictation = true)
        sessions.microphone = TestMicrophone()
        look()
        press(0.5f, 0.5f)
        val field = tag("proof-words")
        field.performTextInput("Move")
        field.pressDictate()
        settle()
        tag("proof-save").performClick()
        settle()
        tag("proof-note-1").assertDoesNotExist()
        field.performTextInput(" this")
        fake.piece("left")
        fake.ended()
        repeat(3) { settle() }
        assertEquals("Move this left", sessions.proofs.shown?.notes?.single()?.note?.text)
        assertTrue(fake.sent().isEmpty())
    }

    @Test
    fun notesGoTogetherAsOneMessageWithAPictureForEach() = runTest {
        val fake = start(comparison)
        look()
        press(0.25f, 0.5f)
        compose.onNodeWithText(ASKS).assertExists()
        tag("proof-save").assertIsNotEnabled()
        write("Less room above")
        tag("proof-before").performClick()
        repeat(3) { settle() }
        assertEquals(0, count("proof-pin-1"))
        press(0.5f, 0.75f)
        write("Keep this")
        tag("proof-notes").assertExists()
        tag("proof-note-1").assertTextContains("In the picture after")
        tag("proof-note-2").performClick()
        repeat(3) { settle() }
        write("Keep this line")
        tag("proof-send").assertTextEquals("Send my notes").performClick()
        until { count("proof-review") == 0 }
        val sent = fake.sent().single()
        assertEquals(
            "Notes on “Pairing”\n\nEach has a picture with its mark on it, in the same order.\n\n" +
                "1. (in the picture after, 25% from the left and 50% from the top)\n" +
                "Less room above\n\n" +
                "2. (in the picture before, 50% from the left and 75% from the top)\n" +
                "Keep this line",
            sent.text(),
        )
        assertEquals(2, sent.getValue("attachments").jsonArray.size)
        val bytes = fake.uploaded.first()
        val drawn = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        assertEquals(100 to 200, drawn.width to drawn.height)
        val plain = drawn.getPixel(90, 20)
        assertTrue(Color.blue(plain) > Color.red(plain))
        val pin = drawn.getPixel(17, 100)
        assertTrue(Color.red(pin) > Color.blue(pin))
    }

    @Test
    fun notesWaitForPictureSupportAfterReconnect() = runTest {
        val fake = start(picture)
        look()
        press(0.5f, 0.5f)
        write("Bigger")
        val gate = fake.hold("agents.list")
        fake.drop()
        pass(100)
        fake.connect()
        pass(100)
        tag("proof-send").performClick()
        pass(100)
        assertTrue(fake.sent().isEmpty())
        gate.complete(Unit)
        until { count("proof-review") == 0 }
        assertEquals(1, fake.sent().single().getValue("attachments").jsonArray.size)
    }

    @Test
    fun aFailedPictureCheckKeepsTheNotesForRetry() = runTest {
        val fake = start(picture)
        look()
        press(0.5f, 0.5f)
        write("Bigger")
        fake.drop()
        pass(100)
        val gate = fake.hold("agents.list")
        fake.failNext("agents.list", "failed", "Try later.")
        fake.connect()
        pass(100)
        tag("proof-send").performClick()
        pass(100)
        gate.complete(Unit)
        pass(100)
        assertTrue(fake.sent().isEmpty())
        tag("proof-note-1").assertTextContains("Bigger")
        tag("proof-send").performClick()
        until { count("proof-review") == 0 }
        assertEquals(1, fake.sent().single().getValue("attachments").jsonArray.size)
    }

    @Test
    fun anAgentWithoutPicturesGetsTheWordsAlone() = runTest {
        val fake = start(picture, images = false)
        look()
        press(0.5f, 0.5f)
        write("Bigger")
        tag("proof-send").performClick()
        until { count("proof-review") == 0 }
        val sent = fake.sent().single()
        assertEquals(
            "Notes on “Pairing”\n\n1. (50% from the left and 50% from the top)\nBigger",
            sent.text(),
        )
        assertNull(sent["attachments"])
    }

    @Test
    fun notesStayAfterLeavingAndWhenSendingFails() = runTest {
        val fake = start(picture, keys = true)
        fake.intoProject()
        look()
        press(0.5f, 0.5f)
        write("Bigger")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        until { count("proof-review") == 0 }
        look()
        tag("proof-note-1").assertTextContains("Bigger")
        fake.failNext("sessions.send", "failed", "The disk is full.")
        tag("proof-send").performClick()
        until { compose.onAllNodesWithText("The disk is full.").fetchSemanticsNodes().size == 1 }
        tag("proof-note-1").performClick()
        repeat(3) { settle() }
        tag("proof-remove").performClick()
        repeat(3) { settle() }
        assertEquals(0, count("proof-note-1"))
        tag("proof-send").assertTextEquals("Take it").performClick()
        until { count("proof-review") == 0 }
        assertNotEquals(fake.sent().first().getValue("key"), fake.sent().last().getValue("key"))
    }

    @Test
    fun aTenthNoteIsTheLast() = runTest {
        start(picture)
        look()
        repeat(10) {
            press(0.1f + it % 2 * 0.8f, 0.1f + it / 2 * 0.2f)
            write("Note $it")
        }
        press(0.5f, 0.5f)
        assertEquals(0, count("proof-words"))
        compose.onNodeWithText("10 notes fit in one message.").assertExists()
    }

    @Test
    fun aVideoIsReadInPartsPlaysAndStopsWhereItIsMarked() = runTest {
        val fake = start(film21)
        look()
        until { film != null }
        assertArrayEquals(video, folder.listFiles()!!.single().readBytes())
        assertTrue(fake.proofs.read.all { (_, length) -> length <= MAX_PROOF_PART_BYTES })
        until { film!!.moves }
        tag("proof-caption").assertTextEquals("This is the list.")
        repeat(30) { pass(300) }
        tag("proof-caption").assertTextEquals("It is found.")
        press(0.5f, 0.5f)
        assertFalse(film!!.moves)
        write("Bigger digits")
        val place = "At ${momentText(sessions.proofs.shown!!.notes.single().note.at!!)}"
        tag("proof-note-1").assertTextContains(place)
        tag("proof-time").performSemanticsAction(SemanticsActions.SetProgress) { go ->
            assertTrue(go(12_000f))
        }
        repeat(3) { settle() }
        tag("proof-time").assert(hasStateDescription("0:12 of 0:21"))
        assertEquals(0, count("proof-pin-1"))
        tag("proof-sound").assertContentDescriptionEquals("Turn the voice off").performClick()
        repeat(3) { settle() }
        assertFalse(sessions.proofSound.on)
        tag("proof-send").performClick()
        until { count("proof-review") == 0 }
        assertTrue(film!!.closed)
        assertTrue(fake.sent().single().text().contains("1. (${place.lowercase()}, 50% from"))
        val still = fake.uploaded.single()
        val drawn = BitmapFactory.decodeByteArray(still, 0, still.size)
        assertTrue(Color.red(drawn.getPixel(5, 5)) > 200)
    }

    @Test
    fun aVideoThatCannotGetATemporaryFileCanBeRetried() = runTest {
        start(film21)
        folder.delete()
        folder.writeText("blocked")
        look()
        until { count("proof-again") == 1 }
        compose.onNodeWithText("This phone could not store the video.").assertExists()
        folder.delete()
        tag("proof-again").performClick()
        until { count("proof-play") == 1 }
    }

    @Test
    fun aVideoThatIsNotKeptSaysSoAndIsReadAgain() = runTest {
        val fake = start(film21)
        fake.failNext("proofs.video", "not_found", "This proof is not kept any more.")
        look()
        until { count("proof-again") == 1 }
        compose.onNodeWithText("This proof is not kept any more.").assertExists()
        tag("proof-again").performClick()
        until { count("proof-play") == 1 }
    }

    @Test
    fun theVoiceThatWasChosenReadsTheSentences() = runTest {
        val scope = CoroutineScope(backgroundScope.coroutineContext)
        val settings = ReadAloudSettings()
        settings.choose { copy(with = ReadWith.DEVICE) }
        val voice =
            object : Voice {
                override fun say(text: String) =
                    object : Utterance {
                        private var left = 1

                        override suspend fun next() =
                            if (left-- > 0) Sound(ShortArray(2), 24_000) else null

                        override suspend fun close() = Unit
                    }
            }
        val player = ReadAloudPlayer(scope, { speakers }, speakers.turn) { 1.25 }
        val reader =
            ReadAloud(settings, MutableStateFlow(emptyList()), player, { {} }, { voice }, scope)
        around = { content ->
            androidx.compose.runtime.CompositionLocalProvider(LocalReadAloud provides reader) {
                content()
            }
        }
        start(film21)
        look()
        until { speakers.played.isNotEmpty() }
        assertTrue(speakers.turn.has)
        compose.runOnUiThread { speakers.turn.taken() }
        repeat(3) { settle() }
        assertFalse(film!!.moves)
        tag("proof-play").assertContentDescriptionEquals("Play")
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        until { count("proof-review") == 0 }
        assertEquals(1, speakers.closed)
        assertFalse(speakers.turn.has)
    }

    private suspend fun TestScope.startPrototype(keys: Boolean = false): FakeMachine {
        val item = proof {
            put("kind", "prototype")
            put("page", "chart")
        }
        val fake = start(item, keys = keys)
        fake.showPage("s", "chart", "Chart", "one")
        repeat(3) { settle() }
        look()
        until { PageCalls.loaded.isNotEmpty() }
        return fake
    }

    @Test
    @Config(shadows = [ShadowNativeHardwareRenderer::class])
    fun aPrototypeIsTriedOrMarked() = runTest {
        val fake = startPrototype()
        assertEquals(0, count("proof-touch"))
        tag("proof-mark").performClick()
        until { canMark() }
        val page = compose.activity.window.decorView.webViews().single { it.isShown }
        compose.runOnUiThread { page.foreground = ColorDrawable(Color.RED) }
        PageCalls.everyAnswer = """["BUTTON","","","Connect"]"""
        tag("proof-touch").performTouchInput { click(center) }
        pass(400)
        tag("proof-words").assertExists()
        compose.onNodeWithText("On the button “Connect”").assertExists()
        write("Call it Pair")
        assertEquals(1, count("proof-pin-1"))
        compose.runOnUiThread { page.foreground = ColorDrawable(Color.BLUE) }
        fun screen() =
            tag("proof-stage").captureToImage().asAndroidBitmap().let {
                it.getPixel(it.width / 2, it.height / 4)
            }
        pass(400)
        assertEquals(Color.BLUE, screen())
        tag("proof-pin-1").performClick()
        pass(400)
        val reopened = screen()
        assertTrue(Color.red(reopened) > 200 && Color.blue(reopened) < 50)
        tag("proof-touch").assertDoesNotExist()
        tag("proof-cancel").performClick()
        pass(400)
        tag("proof-touch").performTouchInput { click(center / 2f) }
        pass(400)
        write("Second slide")
        tag("proof-pin-1").assertDoesNotExist()
        tag("proof-pin-2").assertExists()
        tag("proof-try").performClick()
        repeat(3) { settle() }
        assertEquals(0, count("proof-pin-1") + count("proof-touch"))
        tag("proof-mark").performClick()
        until { canMark() }
        tag("proof-note-1").performClick()
        pass(400)
        assertEquals(reopened, screen())
        tag("proof-pin-1").assertExists()
        write("Pair instead")
        pass(400)
        assertEquals(Color.BLUE, screen())
        tag("proof-pin-1").assertDoesNotExist()
        tag("proof-try").performClick()
        repeat(3) { settle() }
        tag("proof-note-1").performClick()
        pass(400)
        assertEquals(reopened, screen())
        tag("proof-pin-1").assertExists()
        tag("proof-pin-2").assertDoesNotExist()
        tag("proof-cancel").performClick()
        pass(400)
        assertEquals(Color.BLUE, screen())
        tag("proof-touch").assertDoesNotExist()
        tag("proof-send").performClick()
        until { count("proof-review") == 0 }
        val file = fake.uploaded.first()
        val attached = BitmapFactory.decodeByteArray(file, 0, file.size)
        assertEquals(reopened, attached.getPixel(attached.width / 2, attached.height / 4))
        val text = fake.sent().single().text()
        assertTrue(
            text,
            text.contains("(on the button “Connect”, 50% from the left and 50% from the top)"),
        )
    }

    private suspend fun TestScope.reopen(fake: FakeMachine, root: File = folder) {
        val dispatcher = StandardTestDispatcher(testScheduler)
        sessions.proofs.close()
        val drafts = Drafts(DraftFiles { root }, storage = dispatcher)
        drafts.load()
        backgroundScope.launch { drafts.keep() }
        sessions =
            MachineSessions(
                fake,
                "test",
                backgroundScope,
                MutableStateFlow(null),
                dispatcher,
                drafts = drafts,
            )
        sessions.selected.value = "s"
        owner.value = Any()
        until { count("proof-pairing") == 1 && count("proof-review") == 0 }
        look()
    }

    @Test
    fun unfinishedPrototypeNoteShowsItsCaptureAfterRestart() = runTest {
        val fake = startPrototype()
        reopen(fake)
        tag("proof-mark").performClick()
        press(0.5f, 0.25f)
        tag("proof-words").performTextReplacement("Move this")
        pass(1000)
        reopen(fake)
        pass(500)
        assertEquals(1, savedReviews("test"))
        tag("proof-words").assertTextContains("Move this")
        tag("proof-pin-1").assertExists()
        tag("proof-touch").assertDoesNotExist()
    }

    @Test
    fun aSaveFailureShowsWhileWritingAndAfterAdding() = runTest {
        val fake = startPrototype(keys = true)
        val full = folder.resolve("full").apply { createNewFile() }
        reopen(fake, full)
        tag("proof-mark").performClick()
        press(0.5f, 0.25f)
        tag("proof-words").performTextReplacement("Move this")
        pass(1000)
        val warning = text("Could not save the notes on this device.")
        warning.assertExists()
        tag("proof-save").performClick()
        pass(400)
        warning.assertExists()
        fake.failNext("sessions.send", "failed", "Try again.")
        tag("proof-send").performClick()
        until { sessions.proofs.shown?.failure != null }
        assertEquals(1, fake.sent().size)
        tag("proof-send").performClick()
        until { fake.sent().size == 2 }
        assertEquals(fake.sent().first().getValue("key"), fake.sent().last().getValue("key"))
    }

    @Test
    fun openingSavedNotesLeavesTheFileUntouched() = runTest {
        val fake = startPrototype()
        reopen(fake)
        tag("proof-mark").performClick()
        press(0.5f, 0.25f)
        write("First")
        pass(1000)
        val file = DraftFiles { folder }.proofs("test").draftFiles().single()
        assertTrue(file.setLastModified(1000))
        reopen(fake)
        pass(1000)
        assertEquals(1000L, file.lastModified())
    }

    @Test
    fun prototypeNotesSurviveRestart() = runTest {
        val fake = startPrototype(keys = true)
        fake.intoProject()
        reopen(fake)
        tag("proof-mark").performClick()
        press(0.5f, 0.25f)
        write("First")
        press(0.5f, 0.75f)
        write("Second")
        pass(1000)
        val before = sessions.proofs.shown!!.notes
        assertEquals(2, before.size)
        reopen(fake)
        assertEquals(1, savedReviews("test"))
        assertEquals(0, savedReviews("other"))
        val after = sessions.proofs.shown!!.notes
        assertEquals(before.map { it.note }, after.map { it.note })
        for (i in before.indices) assertArrayEquals(
            before[i].mark.still!!.await(),
            after[i].mark.still!!.await(),
        )
        tag("proof-send").assertTextEquals("Send my notes")
        fake.failNext("sessions.send", "failed", "Try again.")
        tag("proof-send").performClick()
        until { sessions.proofs.shown?.failure != null }
        val key = fake.sent().single().getValue("key")
        reopen(fake)
        tag("proof-send").performClick()
        until { count("proof-review") == 0 }
        assertEquals(key, fake.sent().last().getValue("key"))
        reopen(fake)
        tag("proof-send").assertTextEquals("Take it")
    }

    @Test
    fun addingAnotherNoteOnTheSamePrototypeKeepsBothPins() = runTest {
        startPrototype()
        tag("proof-mark").performClick()
        until { canMark() }
        val page = compose.activity.window.decorView.webViews().single { it.isShown }
        val size = page.measuredWidth to page.measuredHeight
        press(0.5f, 0.25f)
        write("Move this down")
        assertEquals(size, page.measuredWidth to page.measuredHeight)
        press(0.5f, 0.75f)
        write("Make this larger")
        tag("proof-pin-2").assertExists()
        tag("proof-pin-1").assertExists()
    }

    @Test
    fun aReloadedPrototypeShowsOnlyPinsOnItsCurrentScreen() = runTest {
        startPrototype()
        tag("proof-mark").performClick()
        press(0.5f, 0.25f)
        write("First screen")
        val page = compose.activity.window.decorView.webViews().single { it.isShown }
        compose.runOnUiThread { page.foreground = ColorDrawable(Color.BLUE) }
        press(0.5f, 0.75f)
        write("Second screen")
        tag("proof-pin-2").assertExists()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        until { count("proof-review") == 0 }
        sessions.selected.value = null
        until { sessions.visuals == null }
        sessions.selected.value = "s"
        until { sessions.visuals != null && count("proof-pairing") == 1 }
        look()
        until { canMark() }
        assertNotSame(page, compose.activity.window.decorView.webViews().single { it.isShown })
        tag("proof-pin-2").assertDoesNotExist()
        until { count("proof-pin-1") == 1 }
    }

    @Test
    fun reopeningAPrototypeKeepsTheLastCaptureAfterCancelling() = runTest {
        startPrototype()
        val page = PageCalls.loaded.last()
        compose.runOnUiThread { page.foreground = ColorDrawable(Color.RED) }
        tag("proof-mark").performClick()
        press(0.5f, 0.5f)
        write("Make this lighter")
        compose.runOnUiThread { page.foreground = ColorDrawable(Color.BLUE) }
        press(0.5f, 0.75f)
        tag("proof-cancel").performClick()
        pass(400)
        tag("proof-pin-1").assertDoesNotExist()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        until { count("proof-review") == 0 }
        look()
        until { canMark() }
        tag("proof-note-1").assertExists()
        tag("proof-pin-1").assertDoesNotExist()
    }

    @Test
    fun reachingTheNoteLimitKeepsThePrototypePins() = runTest {
        startPrototype()
        tag("proof-mark").performClick()
        until { canMark() }
        val page = compose.activity.window.decorView.webViews().single { it.isShown }
        compose.runOnUiThread { page.foreground = ColorDrawable(Color.RED) }
        repeat(10) {
            if (it == 9) compose.runOnUiThread { page.foreground = ColorDrawable(Color.BLUE) }
            press(0.1f + it % 2 * 0.8f, 0.1f + it / 2 * 0.2f)
            write("Note $it")
        }
        tag("proof-pin-10").assertExists()
        press(0.5f, 0.5f)
        compose.onNodeWithText("10 notes fit in one message.").assertExists()
        tag("proof-pin-10").assertExists()
        tag("proof-pin-9").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "night")
    fun aTransparentPrototypeKeepsItsDarkBackground() = runTest {
        val fake = startPrototype()
        tag("proof-mark").performClick()
        press(0.5f, 0.5f)
        write("Make this lighter")
        tag("proof-send").performClick()
        until { count("proof-review") == 0 }
        val bytes = fake.uploaded.single()
        val picture = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        assertTrue(Color.red(picture.getPixel(5, 5)) < 128)
    }

    @Test
    fun sentNotesAreShownInShort() = runTest {
        val note = ProofNote(0.35, 0.78, "Bigger digits", at = 11_900)
        val message = notesMessage("Pairing", listOf(note, ProofNote(0.5, 0.5, "Its name")), true)
        open(1, { row(it).changed { put("text", message) } })
        await(hasTestTag("sent-notes"))
        compose.onNodeWithText("2 notes on Pairing").assertExists()
        compose.onNodeWithText("Bigger digits").assertExists()
        compose.onNodeWithText("At 0:11").assertExists()
        compose.onNodeWithText("% from the left", substring = true).assertDoesNotExist()
    }
}
