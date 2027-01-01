package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.provider.MediaStore
import androidx.activity.ComponentDialog
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.core.graphics.createBitmap
import io.github.wilsonwan.whaleshark.protocol.Attachment
import io.github.wilsonwan.whaleshark.protocol.AttachmentKind
import io.github.wilsonwan.whaleshark.protocol.FILE_VIEWS
import io.github.wilsonwan.whaleshark.protocol.ImageSource
import io.github.wilsonwan.whaleshark.protocol.LINKED_FILE_READ
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowDialog

internal fun testPng(width: Int, height: Int, draw: (Bitmap) -> Unit = {}): ByteArray {
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    bitmap.eraseColor(Color.rgb(40, 120, 160))
    draw(bitmap)
    val out = ByteArrayOutputStream()
    bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
    return out.toByteArray()
}

internal fun FakeMachine.mediaReplies() {
    features = features + "media" + "file-names"
    answers("media.read") {
        buildJsonObject {
            put("size", 3)
            put("version", "v")
            put("data", "YWJj")
        }
    }
}

class PicturesTest : ShellFixture() {
    private fun TestScope.settle() =
        repeat(6) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }

    private fun sent(vararg names: String) = buildJsonObject {
        put("kind", "user")
        put("id", "u1")
        put("seq", 1)
        put("rev", 1)
        put("time", 1)
        put("text", "")
        putJsonArray("attachments") {
            for (name in names) addJsonObject {
                put("id", "id-${name.substringBefore('.')}")
                put("kind", if (name.endsWith(".txt") || isMediaName(name)) "file" else "image")
                put("name", name)
                put("size", 100)
                put(
                    "mediaType",
                    if (name.endsWith(".txt") || isMediaName(name)) null else "image/png",
                )
            }
        }
    }

    private fun reply(text: String, streaming: Boolean = false, rev: Int = 2) = buildJsonObject {
        put("kind", "agent")
        put("id", "a2")
        put("seq", 2)
        put("rev", rev)
        put("time", 2)
        put("author", "fake")
        put("model", JsonNull)
        put("text", text)
        put("streaming", streaming)
    }

    private suspend fun TestScope.conversation(
        vararg items: JsonObject,
        prepare: FakeMachine.() -> Unit = { imageRead() },
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
                mapOf("s1" to items.toList()),
            )
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        awaitTag("sessions")
        shell.machines.value!!.single().sessions!!.mediaFilms = {
            ScriptedFilm(testScheduler.timeSource, 42000).also { films.add(it) }
        }
        tap("session-s1")
        settle()
        return fake
    }

    private val films = mutableListOf<ScriptedFilm>()

    private fun pictures() = compose.onAllNodesWithTag("picture")

    private fun TestScope.shown(count: Int) {
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose
                .onAllNodesWithTag("picture-image", useUnmergedTree = true)
                .fetchSemanticsNodes()
                .size == count
        }
    }

    private fun TestScope.words(text: String) {
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose
                .onAllNodesWithText(text, useUnmergedTree = true)
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
    }

    private fun TestScope.whole(name: String) {
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose
                .onAllNodes(hasTestTag("picture-whole") and hasContentDescription("Picture, $name"))
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
    }

    private fun FakeMachine.asked() = params("images.read")

    @Test
    fun mediaOpensTheUploadAndTheFileInItsOwnSession() = runTest {
        val fake =
            conversation(sent("take.wav"), reply("![](preview.webm)")) {
                mediaReplies()
                locatedFiles["preview.webm"] = "clips/preview.webm"
            }
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithTag("media-play").fetchSemanticsNodes().size == 2
        }
        val requests = fake.params("media.read")
        assertTrue(requests.all { it["offset"] == JsonPrimitive(0) })
        val sources = requests.map { it.getValue("source").jsonObject }
        assertTrue(sources.any { it["attachment"] == JsonPrimitive("id-take") })
        assertTrue(
            sources.any {
                it["session"] == JsonPrimitive("s1") &&
                    it["path"] == JsonPrimitive("clips/preview.webm")
            }
        )
    }

    @Test
    fun onlySessionRecordingsInLinkCaptionsGetPlayers() = runTest {
        val text =
            "[![demo](out/demo.mp4)](https://example.org/a) " +
                "[**run** ![take](/demo/out/take.wav)](docs/a.md) " +
                "[![other](/reports/other.mp4)](#x)"
        val fake =
            conversation(reply(text)) {
                mediaReplies()
                features = features + LINKED_FILE_READ
                locatedFiles["out/demo.mp4"] = "out/demo.mp4"
                locatedFiles["/demo/out/take.wav"] = "out/take.wav"
                locatedFiles["docs/a.md"] = "docs/a.md"
            }
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithTag("media-play").fetchSemanticsNodes().size == 2
        }
        val paths =
            fake.params("media.read").map {
                it.getValue("source").jsonObject.getValue("path").jsonPrimitive.content
            }
        assertEquals(setOf("out/demo.mp4", "out/take.wav"), paths.toSet())
        val prose =
            compose
                .onNodeWithText("run take", substring = true)
                .fetchSemanticsNode()
                .config[SemanticsProperties.Text]
                .single()
        val links = prose.getLinkAnnotations(0, prose.length)
        assertEquals(
            setOf("demo", "run take", "out/demo.mp4", "/demo/out/take.wav"),
            links.map { prose.substring(it.start, it.end) }.toSet(),
        )
    }

    @Test
    fun tableGivesThePlayerRoomBelowItsLink() = runTest {
        conversation(reply("| Take |\n| --- |\n| [Listen](take.wav) |")) {
            mediaReplies()
            locatedFiles["take.wav"] = "take.wav"
        }
        words("0:00 / 0:42")
        tag("proof-time").assertWidthIsAtLeast(48.dp)
        val link = compose.onNodeWithText("Listen").fetchSemanticsNode().boundsInRoot
        assertTrue(tag("media-play").fetchSemanticsNode().boundsInRoot.top >= link.bottom)
    }

    @Test
    fun preparedVideoCanPlayBeforeItsLengthIsKnown() = runTest {
        conversation(sent("clip.webm")) { mediaReplies() }
        words("0:00 / 0:42")
        val film = films.single()
        compose.runOnIdle {
            film.prepared = false
            film.duration = -1
        }
        tag("media-play").assertIsNotEnabled()
        compose.runOnIdle { film.prepared = true }
        tag("proof-time").assertIsNotEnabled()
        assertFalse(film.moves)
        tap("media-play")
        assertTrue(film.moves)
        compose.runOnIdle { film.duration = 42000 }
        tag("proof-time").performSemanticsAction(SemanticsActions.SetProgress) {
            assertTrue(it(9000f))
        }
        assertEquals(9000L, film.at)
    }

    @Test
    fun draftWaitsForPlayAndCanSeek() = runTest {
        val fake = conversation(reply("Ready")) { mediaReplies() }
        val chip = UploadChip(Attachment("take", AttachmentKind.FILE, "take.wav", 3, null))
        compose.runOnIdle {
            app.drafts[DraftKey("m", "s1")] = Draft("", chips = listOf(chip))
        }
        words("0:00 / 0:42")
        assertEquals(
            JsonPrimitive("take"),
            fake.params("media.read").single()["source"]!!.jsonObject["attachment"],
        )
        val film = films.single()
        assertFalse(film.moves)
        tag("proof-time").performSemanticsAction(SemanticsActions.SetProgress) {
            assertTrue(it(12000f))
        }
        assertEquals(12000L, film.at)
        tap("media-play")
        assertTrue(film.moves)
        tap("media-play")
        assertFalse(film.moves)
    }

    @Test
    fun anOlderComputerIsNeverAskedForMedia() = runTest {
        val fake = conversation(sent("take.wav"), reply("Watch [the cut](preview.webm)."))
        words("File · take.wav · 100 bytes")
        assertTrue(fake.params("media.read").isEmpty())
    }

    @Test
    fun picturesOfAMessageOpenOneScreenToSwipeAndBackClosesIt() = runTest {
        val fake =
            conversation(sent("one.png", "notes.txt", "two.png")) {
                imageRead()
                images["id-one"] = testPng(40, 20)
                images["id-two"] = testPng(20, 40)
            }
        shown(2)
        pictures()[0].assert(hasContentDescription("Picture you sent, one.png"))
        compose.onNodeWithContentDescription("You: File · notes.txt · 100 bytes").assertExists()
        compose.onNodeWithText("Image · one.png · 100 bytes").assertDoesNotExist()
        pictures()[1].performClick()
        whole("two.png")
        tag("picture-place").assertTextEquals("2 of 2")
        tag("picture-pager").performTouchInput { swipeRight() }
        whole("one.png")
        tag("picture-place").assertTextEquals("1 of 2")
        compose.runOnUiThread {
            (ShadowDialog.getLatestDialog() as ComponentDialog)
                .onBackPressedDispatcher
                .onBackPressed()
        }
        settle()
        tag("picture-screen").assertDoesNotExist()
        shown(2)
        assertEquals(2, fake.asked().size)
    }

    private fun answersWithFiles(first: String, second: String) =
        example(45).changed {
            put("seq", 1)
            put("rev", 1)
            putJsonArray("answers") {
                for (name in listOf(first, second)) addJsonObject {
                    put("chosen", JsonArray(emptyList()))
                    put("written", JsonNull)
                    put("attachments", sent(name).getValue("attachments"))
                }
            }
        }

    @Test
    fun aQuestionOpensOnlyThePicturesInItsOwnAnswer() = runTest {
        val record = answersWithFiles("one.png", "two.png")
        val fake =
            conversation(record) {
                imageRead()
                images["id-one"] = testPng(40, 20)
                images["id-two"] = testPng(20, 40)
            }
        loaded("record")
        tap("record")
        shown(2)
        for ((index, name) in listOf("one.png", "two.png").withIndex()) {
            val description = "Image · $name · 100 bytes"
            val group = hasAnyAncestor(hasTestTag("record-answer-$index"))
            compose.onNode(hasText(description) and group, useUnmergedTree = true).assertExists()
            compose.onNodeWithText(description).assertDoesNotExist()
            compose
                .onNode(hasTestTag("picture") and group)
                .assertContentDescriptionEquals(description)
                .assertHasClickAction()
                .performScrollTo()
                .performClick()
            whole(name)
            tag("picture-place").assertDoesNotExist()
            tap("picture-close")
            settle()
        }
        assertEquals(2, fake.asked().size)
        for (call in fake.asked()) {
            val source = call.getValue("source").jsonObject
            assertEquals(record["id"], source["item"])
            assertEquals(JsonPrimitive("s1"), source["session"])
        }
    }

    @Test
    fun aMissingPreviewLeavesOneDescriptionWithItsAnswer() = runTest {
        val fake = conversation(answersWithFiles("draft.txt", "gone.png"))
        loaded("record")
        tap("record")
        val image = "Image · gone.png · 100 bytes"
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithText(image).fetchSemanticsNodes().isNotEmpty()
        }
        val file = "File · draft.txt · 100 bytes"
        for ((index, description) in listOf(file, image).withIndex()) {
            compose
                .onNodeWithText(description)
                .assert(hasAnyAncestor(hasTestTag("record-answer-$index")))
                .assertHasNoClickAction()
            compose.onNodeWithContentDescription(description).assertDoesNotExist()
        }
        pictures().assertCountEquals(0)
        assertEquals(1, fake.asked().size)
    }

    @Test
    fun aDoublePressZoomsAndAScreenReaderCanToo() = runTest {
        conversation(sent("one.png")) {
            imageRead()
            images["id-one"] = testPng(400, 400)
        }
        shown(1)
        pictures()[0].performClick()
        whole("one.png")
        tag("picture-whole").assert(hasStateDescription("Whole picture"))
        tag("picture-whole").performTouchInput { doubleClick() }
        settle()
        tag("picture-whole").assert(hasStateDescription("Zoomed in"))
        tag("picture-whole")
            .performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.OnClick)
        settle()
        tag("picture-whole").assert(hasStateDescription("Whole picture"))
    }

    @Test
    fun aReplyShowsPicturesOfTheProjectAndNeverAsksForOneOnTheWeb() = runTest {
        val fake =
            conversation(
                reply("Done.\n\n![the map](out/map.png)\n\n![it](https://example.com/a.png)")
            ) {
                imageRead()
                images["out/map.png"] = testPng(40, 20)
            }
        shown(1)
        pictures()[0].assert(hasContentDescription("Picture, the map"))
        words("it https://example.com/a.png")
        val source = fake.asked().single().getValue("source").jsonObject
        assertEquals(
            listOf("reply", "s1", "a2", "out/map.png"),
            listOf("kind", "session", "item", "address").map {
                source.getValue(it).jsonPrimitive.content
            },
        )
    }

    @Test
    fun anSvgOfAReplyIsShownAsItIsDrawnAndSavedAsThat() = runTest {
        val svg = "<svg/>".encodeToByteArray()
        svgs = { bytes, _ ->
            assertArrayEquals(svg, bytes)
            DecodedPicture(createBitmap(40, 20), IntSize(400, 200))
        }
        val fake =
            conversation(reply("![the mug](public/mug.svg)")) {
                imageRead()
                images["public/mug.svg"] = svg
            }
        shown(1)
        assertEquals("true", fake.asked().single().getValue("svg").jsonPrimitive.content)
        pictures()[0].performClick()
        whole("mug.svg")
        val saved = ByteArrayOutputStream()
        val place = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val resolver = shadowOf(compose.activity.contentResolver)
        resolver.registerOutputStreamSupplier(Uri.withAppendedPath(place, "1")) { saved }
        tap("picture-save")
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithContentDescription("Saved").fetchSemanticsNodes().isNotEmpty()
        }
        assertEquals("mug.png", pictureFileName("mug.svg", "image/png"))
        assertArrayEquals(testPng(1, 1).copyOf(8), saved.toByteArray().copyOf(8))
    }

    @Test
    fun anSvgThatCannotBeDrawnStaysAsWords() = runTest {
        conversation(reply("![the mug](mug.svg)")) {
            imageRead()
            images["mug.svg"] = "<svg/>".encodeToByteArray()
        }
        words("the mug mug.svg")
    }

    @Test
    fun aPictureRefusedWhileTheReplyIsWrittenIsDrawnAtItsEnd() = runTest {
        val text = "![the map](out/map.png)"
        val fake = conversation(reply(text, streaming = true))
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            fake.asked().isNotEmpty()
        }
        settle()
        compose.onNodeWithText("the map out/map.png").assertDoesNotExist()
        fake.images["out/map.png"] = testPng(40, 20)
        fake.publish("s1", reply(text, rev = 3))
        shown(1)
    }

    @Test
    fun picturesThatGrowKeepTheEndOfTheConversationInView() = runTest {
        val names = listOf("a.png", "b.png", "c.png")
        conversation(reply(names.joinToString("\n\n") { "![$it]($it)" } + "\n\nThe end.")) {
            imageRead()
            for (name in names) images[name] = testPng(1200, 1200)
        }
        shown(names.size)
        settle()
        words("The end.")
        compose.onAllNodesWithTag("jump-latest").assertCountEquals(0)
    }

    @Test
    fun whatIsMissingOrBrokenStaysAsWords() = runTest {
        conversation(sent("gone.png"), reply("![the map](out/map.png) here")) {
            imageRead()
            images["out/map.png"] = "no picture".encodeToByteArray()
        }
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            pictures().fetchSemanticsNodes().isEmpty()
        }
        words("Image · gone.png · 100 bytes")
        words("the map out/map.png")
    }

    @Test
    fun anOlderServerIsNotAskedAndTheWordsStay() = runTest {
        val fake = conversation(sent("one.png"), reply("![the map](out/map.png)")) {}
        words("the map out/map.png")
        words("Image · one.png · 100 bytes")
        assertTrue(fake.asked().isEmpty())
    }

    @Test
    fun aSecondPictureReplacesTheClipboardFile() = runTest {
        val context = compose.activity
        val clipboard = context.getSystemService(ClipboardManager::class.java)
        suspend fun copy(bytes: ByteArray): Uri {
            assertNull(context.copyPicture("map.png", PictureFile(bytes, "image/png")))
            return checkNotNull(clipboard.primaryClip!!.getItemAt(0).uri)
        }
        val first = copy(testPng(40, 20))
        val bytes = testPng(20, 40)
        val second = copy(bytes)
        val resolver = context.contentResolver
        assertThrows(java.io.FileNotFoundException::class.java) {
            resolver.openInputStream(first)?.close()
        }
        assertArrayEquals(bytes, resolver.openInputStream(second)!!.use { it.readBytes() })
    }

    @Test
    fun aPictureIsCopiedSharedAndSavedAsItsOwnFile() = runTest {
        val bytes = testPng(40, 20)
        conversation(sent("one.png")) {
            imageRead()
            images["id-one"] = bytes
        }
        shown(1)
        pictures()[0].performClick()
        whole("one.png")
        tap("picture-copy")
        val clipboard = compose.activity.getSystemService(ClipboardManager::class.java)
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose
                .onAllNodesWithContentDescription("Picture copied")
                .fetchSemanticsNodes()
                .isNotEmpty()
        }
        tag("picture-copy")
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
        compose.mainClock.advanceTimeBy(2100)
        tag("picture-copy").assertContentDescriptionEquals("Copy picture")
        emptyFolder(compose.activity.cacheDir, "captures")
        val clip = checkNotNull(clipboard.primaryClip)
        assertTrue(clip.description.hasMimeType("image/png"))
        val copied = checkNotNull(clip.getItemAt(0).uri)
        assertArrayEquals(
            bytes,
            compose.activity.contentResolver.openInputStream(copied)!!.use { it.readBytes() },
        )
        tap("picture-share")
        val activity = shadowOf(compose.activity)
        var chooser: Intent? = null
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            chooser = chooser ?: activity.nextStartedActivity
            chooser != null
        }
        val send =
            checkNotNull(chooser!!.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java))
        assertEquals("image/png", send.type)
        val uri = checkNotNull(send.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java))
        assertEquals("one.png", uri.lastPathSegment)
        val resolver = compose.activity.contentResolver
        assertArrayEquals(bytes, resolver.openInputStream(uri)!!.use { it.readBytes() })

        val saved = ByteArrayOutputStream()
        val place = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        shadowOf(resolver).registerOutputStreamSupplier(Uri.withAppendedPath(place, "1")) { saved }
        tap("picture-save")
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithContentDescription("Saved").fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun aPictureOfTheFilesShowsAndAnotherKindKeepsItsWords() = runTest {
        val fake = openPlace("session-files") { images["image.PNG"] = testPng(40, 20) }
        awaitTag("entry-7")
        tap("entry-7")
        shown(1)
        pictures()[0].performClick()
        whole("image.PNG")
        assertEquals(1, fake.asked().size)
    }

    @Test
    fun filesDrawsSvgThroughThePictureReaderAndCanShowItsLines() = runTest {
        svgs = { _, _ -> DecodedPicture(createBitmap(40, 20), IntSize(400, 200)) }
        val fake =
            openPlace("session-files") {
                features += FILE_VIEWS
                files.list = { files.listing("", listOf("map.svg")) }
                files.read = { files.page("<svg/>") }
                images["map.svg"] = "<svg/>".encodeToByteArray()
            }
        awaitTag("entry-0")
        tap("entry-0")
        shown(1)
        assertEquals(JsonPrimitive(true), fake.asked().single()["svg"])
        tap("file-raw")
        compose.onNodeWithText("<svg/>").assertExists()
    }

    @Test
    fun aDrawingThatFailsOpensRawOnlyForThatFile() = runTest {
        val bad = "<svg>bad</svg>"
        var tried = false
        svgs = { bytes, _ ->
            if (bytes.decodeToString() == bad) {
                tried = true
                null
            } else DecodedPicture(createBitmap(40, 20), IntSize(400, 200))
        }
        openPlace("session-files") {
            features += FILE_VIEWS
            files.list = { files.listing("", listOf("bad.svg", "map.svg")) }
            files.read = {
                files.page(if (it["path"] == JsonPrimitive("bad.svg")) bad else "<svg/>")
            }
            images["bad.svg"] = bad.encodeToByteArray()
            images["map.svg"] = "<svg/>".encodeToByteArray()
        }
        awaitTag("entry-0")
        tap("entry-0")
        words(bad)
        assertTrue(tried)
        tag("file-raw").assertIsSelected()
        tap("back")
        tap("entry-1")
        shown(1)
        tag("file-shown").assertIsSelected()
    }

    @Test
    fun aChangedPictureShowsBeforeAndAfter() = runTest {
        val fake =
            openPlace("session-changes") {
                images["map.png:before"] = testPng(40, 20)
                images["map.png:after"] = testPng(20, 20)
                images["new.png:after"] = testPng(20, 20)
                files.status = files.status(files.changed("map.png"), files.untracked("new.png"))
                files.diffs["unstaged:map.png"] = binary("map.png")
                files.diffs["unstaged:new.png"] = binary("new.png")
            }
        awaitTag("change-0")
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose
                .onAllNodesWithTag("picture-image", useUnmergedTree = true)
                .fetchSemanticsNodes()
                .size >= 2
        }
        compose.onNodeWithText("Before").assertExists()
        compose.onAllNodesWithText("After").onFirst().assertExists()
        tap("change-0")
        shown(1)
        compose.onNodeWithText("Before").assertDoesNotExist()
        assertEquals(3, fake.asked().size)
    }

    private fun binary(path: String) = buildJsonObject {
        putJsonObject("diff") {
            put("change", "modified")
            put("path", path)
            put("binary", true)
            put("linesOmitted", 0)
        }
        put("shown", "binary")
        put("added", JsonNull)
        put("removed", JsonNull)
    }

    private suspend fun TestScope.openPlace(
        entry: String,
        prepare: FakeMachine.() -> Unit,
    ): FakeMachine {
        val fake = conversation {
            imageRead()
            prepare()
        }
        tap("menu-New session")
        tap(entry)
        settle()
        return fake
    }

    private suspend fun TestScope.store(
        prepare: FakeMachine.() -> Unit
    ): Pair<FakeMachine, PictureStore> {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.prepare()
        fake.connect()
        val machine =
            MachineSessions(
                fake,
                "test",
                backgroundScope,
                kotlinx.coroutines.flow.MutableStateFlow(null),
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        testScheduler.runCurrent()
        return fake to machine.pictures
    }

    private fun picture(id: String) = Picture(ImageSource.Sent("s", "i", id), "$id.png")

    @Test
    fun allWhoWaitForAPictureShareItsPages() = runTest {
        val bytes = testPng(60, 60)
        val (fake, store) =
            store {
                imageRead(page = bytes.size / 3 + 1)
                images["a"] = bytes
            }
        val both = List(2) { async { store.read(picture("a").copy(name = "Name $it")) } }
        for (read in both) assertArrayEquals(bytes, (read.await() as PictureRead.Ready).file.data)
        assertEquals(3, fake.asked().size)
        store.read(picture("a"))
        assertEquals(3, fake.asked().size)
        store.read(picture("a").copy(stamp = store.stamp()))
        assertEquals(6, fake.asked().size)
    }

    @Test
    fun aPictureNobodyWaitsForIsGivenUp() = runTest {
        val (fake, store) =
            store {
                imageRead()
                images["a"] = testPng(4, 4)
            }
        val held = fake.hold("images.read")
        val waiting = launch { store.read(picture("a")) }
        testScheduler.runCurrent()
        waiting.cancel()
        held.complete(Unit)
        testScheduler.runCurrent()
        assertTrue(store.read(picture("a")) is PictureRead.Ready)
        assertEquals(2, fake.asked().size)
    }

    @Test
    fun picturesShownLongAgoLeaveTheMemory() = runTest {
        val (fake, store) =
            store {
                imageRead()
                for (id in listOf("a", "b", "c", "d")) images[id] = ByteArray(9 * 1024 * 1024)
            }
        suspend fun calls(id: String): Int {
            val before = fake.asked().size
            assertTrue(store.read(picture(id)) is PictureRead.Ready)
            return fake.asked().size - before
        }
        for (id in listOf("a", "b", "c", "d")) assertEquals(36, calls(id))
        assertEquals(0, calls("d"))
        assertEquals(36, calls("a"))
    }
}
