package io.github.wilsonwan.whaleshark

import android.app.Activity
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.protocol.FILE_VIEWS
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class FilesScreenTest : ShellFixture() {
    private fun TestScope.settle() {
        compose.waitForIdle()
        testScheduler.runCurrent()
        compose.waitForIdle()
    }

    /** Markdown reads and draft writes run off the test scheduler. */
    private fun TestScope.waitForText(text: String, substring: Boolean = false) =
        compose.waitUntil(10_000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithText(text, substring).fetchSemanticsNodes().isNotEmpty()
        }

    private fun TestScope.enter() {
        tap("session-s1")
        settle()
        tap("menu-New session")
        tap("session-files")
        settle()
        compose.awaitNodes(hasTestTag("entry-0"))
    }

    @Test
    fun movingTheSessionOnAnotherDeviceReloadsTheOpenFolder() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.project("second", "Plants", "/work/plants"),
                    FakeMachine.session("s1"),
                ),
            )
        fake.files.list = { fake.files.listing("", listOf("before.txt")) }
        openList(fake)
        enter()
        tag("entry-0").assertTextContains("before.txt")
        fake.files.list = { fake.files.listing("", listOf("after.txt")) }
        fake.change(FakeMachine.session("s1", "second"))
        flush()
        tag("entry-0").assertTextContains("after.txt")
    }

    @Test
    fun unchangedCodeUsesTheNumberGutterForRangesAndQuotes() = runTest {
        val fake = openList()
        fake.files.list = { fake.files.listing("", listOf("fee.ts")) }
        fake.files.read = { fake.files.page("1\n2\n3\n4\nfee\nrate", size = 16) }
        enter()
        tap("entry-0")
        repeat(3) { settle() }
        tag("file-lines").performScrollToIndex(4)
        tag("line-number-5")
            .assertHeightIsAtLeast(48.dp)
            .assertWidthIsAtLeast(48.dp)
            .performSemanticsAction(SemanticsActions.OnLongClick)
        tag("line-number-5").assertIsSelected()
        compose.onNodeWithText("Line 5 · Tap the other end").assertExists()
        tap("back")
        tag("range-clear").assertDoesNotExist()
        tag("line-number-6").performTouchInput { longClick() }
        tap("line-number-5")
        compose.onNodeWithText("Lines 5–6 · 2 lines").assertExists()
        tap("range-comment")
        settle()
        tag("comment-add").assertIsNotEnabled()
        tag("comment-field").performTextInput("Use cents")
        tap("comment-add")
        settle()
        tap("comments-list")
        tap("waiting-1")
        settle()
        tag("comment-field").assert(hasText("Use cents"))
        compose.onNodeWithText("5  fee\n6  rate").assertExists()
        tap("comment-cancel")
        tag("line-number-5").performSemanticsAction(SemanticsActions.OnLongClick)
        tap("line-number-6")
        tap("range-quote")
        val quote = "fee.ts:5-6 · fee rate"
        waitForText(quote)
        tag("excerpt-0").assertTextEquals(quote)
    }

    @Test
    fun checkingAnOpenFileOnResumeOnlyWarnsAfterAConfirmedChange() = runTest {
        val fake = openList()
        fake.files.list = { fake.files.listing("", listOf("fee.ts")) }
        fake.files.read = { params ->
            if ("known" in params) fake.files.page(null, kind = "unchanged", size = 8)
            else fake.files.page("fee\nrate", size = 8)
        }
        enter()
        tap("entry-0")
        repeat(3) { settle() }
        tap("line-number-2")
        settle()
        tag("comment-field").performTextInput("Check the rate")
        tap("comment-add")
        settle()
        val warning = compose.onNodeWithText("Original lines unavailable", substring = true)
        warning.assertDoesNotExist()

        fun resume() {
            compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
            settle()
            compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
            repeat(3) { settle() }
        }

        val held = fake.hold("files.read")
        resume()
        tag("files-loading").assertExists()
        tag("comments-list").assertExists()
        warning.assertDoesNotExist()
        held.complete(Unit)
        repeat(3) { settle() }
        tag("line-number-2").assertExists()
        warning.assertDoesNotExist()

        tag("line-number-1").performSemanticsAction(SemanticsActions.OnLongClick)
        tap("line-number-2")
        fake.failNext("files.read", "files_busy", "Busy")
        resume()
        tag("files-retry").assertExists()
        warning.assertDoesNotExist()
        tag("range-quote").assertExists()
        tap("range-comment")
        settle()
        tag("range-quote").assertExists()
        warning.assertDoesNotExist()
        tap("comment-cancel")
        settle()
        fake.files.read = { fake.files.page("fee\ncost", version = "new", size = 8) }
        tap("files-retry")
        repeat(3) { settle() }
        warning.assertExists()
        tap("comments-list")
        tap("waiting-1")
        settle()
        compose.onNodeWithText("2  rate").assertExists()
        tag("comment-field").assert(hasText("Check the rate"))
    }

    @Test
    fun anIncompleteReadCannotStartARange() = runTest {
        val fake = openList()
        fake.files.list = { fake.files.listing("", listOf("fee.ts")) }
        lateinit var held: kotlinx.coroutines.CompletableDeferred<Unit>
        fake.files.read = { params ->
            if ("offset" in params) fake.files.page("rate", start = 4, size = 8)
            else {
                held = fake.hold("files.read")
                fake.files.page("fee\n", next = 4, size = 8)
            }
        }
        enter()
        tap("entry-0")
        repeat(3) { settle() }
        tag("line-1").assertExists()
        tag("line-number-1").assertDoesNotExist()
        held.complete(Unit)
        repeat(3) { settle() }
        tag("line-number-1").assertExists()
    }

    @Test
    fun tableChoiceStaysWithItsKindAndFindingALineUsesRaw() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf(FILE_VIEWS)
        fake.files.list = { fake.files.listing("", listOf("a.csv", "b.CSV", "c.tsv", "d.md")) }
        fake.files.read = {
            when (it["path"]?.jsonPrimitive?.content) {
                "c.tsv" -> fake.files.page("Name\tCount\n" + "Rose\t3\n".repeat(2000))
                "d.md" -> fake.files.page("# Flowers")
                else -> fake.files.page("Name,Count\n\"Rose, red\",3")
            }
        }
        fake.files.search = { fake.files.matches("a.csv") }
        openList(fake)
        enter()
        tap("entry-0")
        settle()
        compose.onNodeWithText("Rose, red").assertExists()
        fun clipboard() =
            compose.activity
                .getSystemService(ClipboardManager::class.java)
                .primaryClip!!
                .getItemAt(0)
                .text
                .toString()
        tag("copy-file-cells").assertHeightIsAtLeast(48.dp).assertTextEquals(COPY_CELLS)
        tap("copy-file-cells")
        assertEquals("Name\tCount\nRose, red\t3", clipboard())
        tap("file-raw")
        tag("line-2").assertExists()
        tap("back")
        tap("entry-2")
        settle()
        tag("file-shown").assertIsSelected()
        compose.onNodeWithText("More rows or columns are not shown.").assertExists()
        tag("copy-file-cells")
            .assertTextEquals("Copy displayed rows and columns as tab-separated cells")
        tap("copy-file-cells")
        assertEquals("Name\tCount" + "\nRose\t3".repeat(1999), clipboard())
        tag("file-table").performScrollToIndex(100)
        compose.onNodeWithText("Name").assertIsDisplayed()
        compose.onAllNodesWithText("Rose").onFirst().assertExists()
        tap("back")
        tap("entry-1")
        settle()
        tag("file-raw").assertIsSelected()
        tap("file-shown")
        tap("back")
        tap("entry-3")
        settle()
        waitForText("Flowers")
        tap("back")
        tag("file-query").performTextInput("Rose")
        tag("file-query").performImeAction()
        settle()
        tap("match-0-0")
        settle()
        tag("file-raw").assertIsSelected()
        tag("line-2").assertExists()
    }

    @Test
    fun shownMarkdownReadsThroughTheLastHeading() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf(FILE_VIEWS)
        fake.files.list = { fake.files.listing("", listOf("notes.md")) }
        fake.files.read = {
            if ("offset" !in it) fake.files.page("# One\n\n", next = 7, size = 12)
            else fake.files.page("# Two", start = 7, size = 12)
        }
        openList(fake)
        enter()
        tap("entry-0")
        settle()
        settle()
        tag("file-shown").assertIsSelected()
        waitForText("Two")
        compose.onNodeWithText("One").assertExists()
        assertEquals(listOf(null, JsonPrimitive(7)), fake.params("files.read").map { it["offset"] })
    }

    @Test
    fun olderServerKeepsMarkdownAsLines() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf(FILE_VIEWS)
        fake.files.list = { fake.files.listing("", listOf("note.md")) }
        fake.files.read = { fake.files.page("# Hello") }
        openList(fake)
        enter()
        tap("entry-0")
        settle()
        tag("file-shown").assertIsSelected()
        fake.drop()
        fake.features = emptyList()
        fake.connect()
        settle()
        tag("file-shown").assertDoesNotExist()
        tag("line-1").assertExists()
    }

    private fun refresh() {
        val actions =
            tag("file-entries").fetchSemanticsNode().config[SemanticsActions.CustomActions]
        compose.runOnIdle { actions.single { it.label == "Refresh" }.action() }
    }

    private suspend fun TestScope.markMarkdown(text: String = "River path\nRiver path") {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
            )
        fake.haveSideChats()
        fake.files.list = { fake.files.listing("", listOf("Walk.md")) }
        fake.files.read = { params ->
            val offset = params["offset"]?.jsonPrimitive?.int ?: 0
            val end = minOf(text.length, offset + ProtocolLimits.MAX_FILE_PAGE_BYTES)
            fake.files.page(
                text.substring(offset, end),
                start = offset.toLong(),
                next = if (end < text.length) end.toLong() else null,
                size = text.length.toLong(),
            )
        }
        openList(fake)
        enter()
        tap("entry-0")
        repeat(3 + text.length / ProtocolLimits.MAX_FILE_PAGE_BYTES) { settle() }
        compose.onAllNodesWithText("River path", useUnmergedTree = true)[1].performTouchInput {
            longClick(centerLeft.copy(x = 4f))
        }
        settle()
    }

    @Test
    fun clippedMarkdownOffersNeitherAction() = runTest {
        markMarkdown("River path\nRiver path\n".padEnd(4 * 1024 * 1024 + 1, 'x'))
        compose.onNodeWithText("Large file: 4 MB. Only the first 4 MB are shown.").assertExists()
        tag("line-number-1").assertDoesNotExist()
        tag("ask-selection").assertDoesNotExist()
        tag("ask-aside").assertDoesNotExist()
    }

    @Test
    fun theMarkedMarkdownLineGoesToTheSession() = runTest {
        markMarkdown()
        awaitTag("selection-bar")
        tap("ask-selection")
        repeat(3) { settle() }
        tag("side-chat").assertDoesNotExist()
        tag("excerpt-0").assertTextEquals("Walk.md:2 · River")
    }

    @Test
    fun theMarkedMarkdownLineGoesToTheSideChat() = runTest {
        markMarkdown()
        awaitTag("selection-bar")
        tap("ask-aside")
        repeat(3) { settle() }
        compose
            .onNode(hasTestTag("excerpt-0") and hasAnyAncestor(hasTestTag("side-chat")))
            .assertTextEquals("Walk.md:2 · River")
    }

    @Test
    fun anOlderConnectionLeavesThePdfNoticeAndMakesNoMediaRequests() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf(FILE_VIEWS)
        fake.files.list = { fake.files.listing("", listOf("lake.pdf")) }
        fake.files.read = { fake.files.page(null, kind = "binary") }
        openList(fake)
        enter()
        tap("entry-0")
        repeat(4) { settle() }
        compose.onNodeWithText("Binary file").assertExists()
        tag("pdf-save").assertDoesNotExist()
        assertTrue(fake.params("media.read").isEmpty())
    }

    @Test
    fun pdfInFilesUnlocksOnThePhoneSavesAndGoesBackToTheFolder() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.mediaReplies()
        fake.files.list = { fake.files.listing("", listOf("lake.PDF")) }
        fake.files.read = { fake.files.page(null, kind = "binary", size = 3) }
        openList(fake)
        var tries = 0
        shell.machines.value!!.single().sessions!!.pdfSurface = { reader ->
            LaunchedEffect(reader) {
                reader.post = { message ->
                    if (message.startsWith("unlock:")) {
                        tries++
                        backgroundScope.launch {
                            if (tries == 1) reader.receive("wrong")
                            else {
                                reader.receive("pages:500")
                                reader.receive("visible:1:1")
                                reader.receive("ready")
                            }
                        }
                    }
                    if (message == "go:2") backgroundScope.launch { reader.receive("visible:2:2") }
                }
                reader.receive("password")
            }
        }
        enter()
        tap("entry-0")
        repeat(5) { settle() }
        val request = fake.params("media.read").single()
        assertEquals(JsonPrimitive("v"), request["version"])
        assertEquals(JsonPrimitive("lake.PDF"), request.getValue("source").jsonObject["path"])
        tag("pdf-save").assertIsEnabled()
        val password = tag("pdf-password")
        assertTrue(password.fetchSemanticsNode().config.contains(SemanticsProperties.Password))
        val wrong = "wrong-secret"
        password.performTextInput(wrong)
        val field = password.fetchSemanticsNode().config
        assertEquals("•".repeat(wrong.length), field[SemanticsProperties.EditableText].text)
        password.performImeAction()
        repeat(3) { settle() }
        compose.onNodeWithText("Incorrect password. Try again.").assertExists()
        password.assertIsFocused()
        assertEquals("", password.fetchSemanticsNode().config[SemanticsProperties.InputText].text)
        password.performTextInput("right-secret")
        tap("pdf-unlock")
        repeat(3) { settle() }
        assertFalse(fake.calls.toString().contains("-secret"))
        tag("pdf-count").assertTextEquals("1 / 500")
        tag("pdf-previous").assertIsNotEnabled()
        tap("pdf-next")
        repeat(3) { settle() }
        tag("pdf-count").assertTextEquals("2 / 500")
        tap("pdf-save")
        val save = shadowOf(compose.activity).nextStartedActivityForResult
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, save.intent.action)
        assertEquals("lake.PDF", save.intent.getStringExtra(Intent.EXTRA_TITLE))
        val place = Uri.parse("content://files.example/lake")
        val written = ByteArrayOutputStream()
        shadowOf(compose.activity.contentResolver).registerOutputStream(place, written)
        compose.runOnUiThread {
            compose.activity.activityResultRegistry.dispatchResult(
                save.requestCode,
                Activity.RESULT_OK,
                Intent().setData(place),
            )
        }
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            written.size() == 3
        }
        assertEquals("abc", written.toString())
        tap("back")
        settle()
        tag("entry-0").assertExists()
    }

    @Test
    fun anEarlierAttachmentOpensByIdAndAnAnswerOpensTheSessionCopy() = runTest {
        val sent = buildJsonObject {
            put("kind", "user")
            put("id", "u1")
            put("seq", 1)
            put("rev", 1)
            put("time", 1)
            put("text", "Read this")
            putJsonArray("attachments") {
                addJsonObject {
                    put("kind", "file")
                    put("name", "lake.pdf")
                    put("size", 3)
                    put("id", "earlier")
                    put("mediaType", JsonNull)
                }
            }
        }
        val answer = buildJsonObject {
            put("kind", "agent")
            put("id", "a2")
            put("seq", 2)
            put("rev", 2)
            put("time", 2)
            put("text", "See [the report](lake.pdf).")
            put("author", "fake")
            put("streaming", false)
            put("model", JsonNull)
        }
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
                mapOf("s1" to listOf(sent, answer)),
            )
        fake.mediaReplies()
        fake.locatedFiles["lake.pdf"] = "lake.pdf"
        fake.files.read = { fake.files.page(null, kind = "binary", size = 3) }
        openList(fake)
        shell.machines.value!!.single().sessions!!.pdfSurface = { reader ->
            LaunchedEffect(reader) { reader.receive("broken") }
        }
        tap("session-s1")
        waitForText("See the report.")
        assertTrue(fake.params("media.read").isEmpty())
        tap("open-pdf-earlier")
        repeat(5) { settle() }
        tag("pdf-upload").assertExists()
        assertEquals(
            JsonPrimitive("earlier"),
            fake.params("media.read").single().getValue("source").jsonObject["attachment"],
        )
        tag("pdf-retry").assertExists()
        tag("pdf-save").assertIsEnabled()
        tap("back")
        repeat(4) { settle() }
        tag("open-pdf-earlier").assertExists()
        compose.onNodeWithText("See the report.").performFirstLinkClick()
        repeat(6) { settle() }
        val file = fake.params("media.read").last().getValue("source").jsonObject
        assertEquals(JsonPrimitive("s1"), file["session"])
        assertEquals(JsonPrimitive("lake.pdf"), file["path"])
        tap("back")
        settle()
        tag("open-pdf-earlier").assertExists()
    }

    @Test
    fun unsupportedVideoInFilesOffersToSave() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s1"),
                ),
            )
        fake.mediaReplies()
        fake.files.list = { fake.files.listing("", listOf("clip.avi")) }
        fake.files.read = { fake.files.page(null, kind = "binary") }
        openList(fake)
        shell.machines.value!!.single().sessions!!.mediaFilms = {
            ScriptedFilm(testScheduler.timeSource, 0).also { it.broken = true }
        }
        enter()
        tap("entry-0")
        repeat(6) { settle() }
        compose.onNodeWithText("This phone cannot play this file.").assertExists()
        tag("media-play").assertDoesNotExist()
        tap("media-save")
        val request = shadowOf(compose.activity).nextStartedActivityForResult
        assertEquals(Intent.ACTION_CREATE_DOCUMENT, request.intent.action)
        assertEquals("clip.avi", request.intent.getStringExtra(Intent.EXTRA_TITLE))
        val place = Uri.parse("content://files.example/clip")
        val written = ByteArrayOutputStream()
        shadowOf(compose.activity.contentResolver).registerOutputStream(place, written)
        val held = fake.hold("media.read")
        compose.runOnUiThread {
            compose.activity.activityResultRegistry.dispatchResult(
                request.requestCode,
                Activity.RESULT_OK,
                Intent().setData(place),
            )
        }
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            fake.params("media.read").size == 2
        }
        tap("back")
        settle()
        tag("media-save").assertDoesNotExist()
        held.complete(Unit)
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            written.size() == 3
        }
        assertEquals("abc", written.toString())
    }

    @Test
    fun browserRotationCopyAndBackKeepTheOpenTimeline() = runTest {
        val fake = openList()
        enter()
        tag("home").assertDoesNotExist()
        tag("entry-0").assertTextContains("docs").assertHeightIsAtLeast(48.dp)
        tag("entry-6").assert(hasContentDescription("ignored, 13 B, ignored"))
        tag("entry-3").assertHasNoClickAction()
        tag("file-entries").performScrollToNode(hasTestTag("entry-14"))
        for (index in listOf(10, 11, 12, 14)) tag("entry-$index").assertHasNoClickAction()
        compose.onNodeWithText("Link outside the working folder").assertExists()
        tag("file-entries").performScrollToNode(hasTestTag("entry-0"))
        tap("entry-0")
        settle()
        tag("file-part-0").assertTextContains("docs")
        refresh()
        settle()
        assertEquals(3, fake.params("files.list").size)
        tap("file-root")
        settle()
        tap("entry-2")
        settle()
        settle()
        compose.onNode(isHeading() and hasText("alias")).assertExists()
        compose.onNodeWithText("second").assertExists()
        tap("copy-path")
        assertEquals(
            "alias",
            compose.activity
                .getSystemService(ClipboardManager::class.java)
                .primaryClip!!
                .getItemAt(0)
                .text
                .toString(),
        )
        RuntimeEnvironment.setQualifiers("w840dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("file-title")
        settle()
        tag("session-s1").assertIsSelected()
        compose.onNode(isHeading() and hasText("alias")).assertExists()
        assertEquals(JsonPrimitive("v"), fake.params("files.read").last()["known"])
        tap("back")
        settle()
        tag("file-entries").assertIsDisplayed()
        tap("back")
        settle()
        tag("conversation").assertIsDisplayed()
        assertEquals(listOf("timeline.subscribe s1"), fake.timelineCalls())
    }

    @Test
    fun searchAndFindShowMarksAndKeepRawPaths() = runTest {
        val fake = openList()
        val name = "x\u202e\ny"
        fake.files.list = { params ->
            if ("path" in params) fake.files.listing(name, listOf("note"))
            else
                fake.files.listing("").changed {
                    putJsonArray("entries") {
                        addJsonObject {
                            put("kind", "folder")
                            put("name", name)
                        }
                    }
                }
        }
        val path = "$name/note"
        fake.foundFiles = fileReply(path, complete = false)
        fake.files.search = { fake.files.matches(path) }
        enter()
        fun checkMarks(tag: String) {
            tag(tag)
                .assert(hasText("U+202E", substring = true) and hasText("U+000A", substring = true))
        }
        checkMarks("entry-0")
        tap("entry-0")
        settle()
        checkMarks("file-part-0")
        tag("file-options").assertDoesNotExist()
        tag("file-query").performTextInput("s")
        tap("file-options")
        tag("file-case").assertHeightIsAtLeast(48.dp)
        tap("file-regex")
        tag("file-regex").assertDoesNotExist()
        tag("file-query").performImeAction()
        settle()
        compose.onNodeWithText("4 matching lines").assertExists()
        assertEquals(JsonPrimitive(true), fake.params("files.search").last()["regex"])
        compose.onNodeWithText("Not every file was searched.").assertExists()
        checkMarks("found-0")
        compose
            .onNode(isHeading() and hasText("U+000A", substring = true))
            .assert(hasText("U+202E", substring = true))
        tag("match-0-0").assertHeightIsAtLeast(48.dp).performClick()
        settle()
        settle()
        checkMarks("file-title")
        tag("line-2").assertExists()
        assertEquals(JsonPrimitive(path), fake.params("files.read").first()["path"])
        tap("back")
        tag("match-0-0").assertExists()
        tap("found-0")
        settle()
        tap("copy-path")
        assertEquals(
            path,
            compose.activity
                .getSystemService(ClipboardManager::class.java)
                .primaryClip!!
                .getItemAt(0)
                .text
                .toString(),
        )
        tap("back")
        tap("back")
        tap("back")
        tag("conversation").assertExists()
    }

    @Test
    fun failuresAndChangesKeepPagesUntilReload() = runTest {
        val fake = openList()
        enter()
        fake.failNext("files.read", "permission_denied", "Permission denied")
        tap("entry-4")
        settle()
        compose.onNodeWithText("Permission denied").assertExists()
        tap("files-retry")
        settle()
        settle()
        compose.onNodeWithText("This file changed on disk.").assertExists()
        compose.onNodeWithText("first").assertExists()
        val original = fake.files.read
        fake.files.read = { fake.files.page("new\u202e", version = "new") }
        tap("file-reload")
        settle()
        compose.onNodeWithText("U+202E", substring = true).assertExists()
        assertFalse("known" in fake.params("files.read").last())
        tap("back")
        fake.files.read = original
        tap("entry-7")
        settle()
        compose
            .onNodeWithText("Images are not shown in this version.", substring = true)
            .assertExists()
    }

    private val part = 1048576

    /** Opens a log of 6 MB. The first 4 MB are short lines. */
    private suspend fun TestScope.openLog(line: Long? = null): FakeMachine {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.files.list = { fake.files.listing("", listOf("build.log")) }
        fake.files.read = { params ->
            val start = params["offset"]?.jsonPrimitive?.long ?: 0L
            val size = 6L * part
            if ("known" in params) fake.files.page(null, kind = "unchanged", size = size)
            else if (start < 4 * part)
                fake.files.page("row\n".repeat(part / 4), start, start + part, size = size)
            else if (start < 5 * part)
                fake.files.page(
                    "more\n".repeat(100).padEnd(part - 1, 'x') + "\n",
                    start,
                    start + part,
                    size = size,
                )
            else fake.files.page("\nend".padStart(part, 'x'), start, size = size)
        }
        openList(fake)
        enter()
        if (line == null) tap("entry-0")
        else {
            fake.files.search = { fake.files.matches("build.log", line) }
            tag("file-query").performTextInput("more")
            tag("file-query").performImeAction()
            settle()
            tap("match-0-0")
        }
        settle()
        compose.awaitNodes(hasTestTag("file-load"))
        return fake
    }

    private fun words(text: String) = compose.onNodeWithText(text, substring = true)

    @Test
    fun aLargeFileSaysItsSizeAndLoadsOnlyWhenAsked() = runTest {
        val fake = openLog()
        words("Large file: 6 MB. Only the first 4 MB are shown.").assertIsDisplayed()
        words("metered network").assertDoesNotExist()
        for (pages in 1..4) {
            tag("file-lines").performScrollToIndex(pages * part / 4 - 1)
            repeat(2) { settle() }
        }
        assertEquals(4, fake.params("files.read").size)
        tag("line-$part").assertIsDisplayed()
        val gate = fake.hold("files.read")
        tag("file-load-start").assertTextEquals("Load all").assertHeightIsAtLeast(48.dp)
        tap("file-load-start")
        settle()
        words("Loading: 4 MB of 6 MB").assertIsDisplayed()
        tag("files-loading").assertDoesNotExist()
        compose
            .onNodeWithContentDescription("Loading the file")
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "4 MB of 6 MB")
            )
        tap("file-load-stop")
        settle()
        words("Stopped at 4 MB of 6 MB.").assertIsDisplayed()
        gate.complete(Unit)
        settle()
        fake.failNext("files.read", "files_busy", "Busy")
        tag("file-load-start").assertTextEquals("Load the rest").performClick()
        settle()
        words("Busy. 4 MB of 6 MB are loaded.").assertIsDisplayed()
        compose.onAllNodesWithText("Try again").assertCountEquals(1)
        tap("files-retry")
        waitForText("6 MB, 1,048,679 lines", substring = true)
        words("6 MB, 1,048,679 lines").assertIsDisplayed()
        tag("file-last-line").assertTextEquals("Last line").performClick()
        settle()
        tag("line-1048679").assertIsDisplayed()
        tag("file-last-line").assertTextEquals("First line").performClick()
        settle()
        tag("line-1").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp-mdpi", fontScale = 2f)
    fun mobileDataIsNamedWithTheAmountAndTheButtonGoesBelowTheWords() = runTest {
        costly.value = true
        openLog()
        val sentence = words("This uses about")
        sentence.assertIsDisplayed()
        val button = tag("file-load-start").performScrollTo().assertIsDisplayed()
        button.assertIsEnabled().assertHeightIsAtLeast(48.dp)
        assertTrue(
            button.fetchSemanticsNode().boundsInRoot.top >=
                sentence.fetchSemanticsNode().boundsInRoot.bottom
        )
        costly.value = false
        settle()
        sentence.assertDoesNotExist()
    }

    @Test
    fun theButtonIsOffWithoutAConnection() = runTest {
        val fake = openLog()
        fake.drop()
        settle()
        tag("file-load-start").assertIsNotEnabled()
        words("Not connected").assertIsDisplayed()
        tag("files-retry").assertDoesNotExist()
    }

    @Test
    fun aMatchThatIsNotLoadedIsShownWhenTheLoadingReachesIt() = runTest {
        openLog(1_048_600)
        repeat(8) { settle() }
        words("Line 1,048,600 is not loaded yet.").assertIsDisplayed()
        tap("file-load-start")
        waitForText("1,048,679 lines", substring = true)
        settle()
        words("not loaded yet").assertDoesNotExist()
        tag("line-1048600").assertIsDisplayed()
    }

    @Test
    fun jumpAndReloadRestoreTheLineAndWaitForScrolling() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = listOf(FILE_VIEWS)
        openList(fake)
        fake.files.search = { fake.files.matches("notes.md", line = 75) }
        val first = (1..50).joinToString("") { "row $it\n" }
        val second = (51..150).joinToString("") { "row $it\n" }
        var version = "old"
        fake.files.read = { params ->
            if ("offset" !in params || params["offset"] == JsonPrimitive(0L))
                fake.files.page(first, next = first.length.toLong(), version = version)
            else fake.files.page(second, first.length.toLong(), version = version)
        }
        enter()
        tag("file-query").performTextInput("row")
        tag("file-query").performImeAction()
        settle()
        tap("match-0-0")
        settle()
        compose.awaitNodes(hasTestTag("line-75"))
        tag("file-raw").assertIsSelected()
        tag("line-75").assertIsDisplayed().assert(hasAnyDescendant(hasText(" 75  ")))
        tag("line-1").assertDoesNotExist()
        tag("file-lines").performScrollToIndex(81)
        version = "new"
        compose.activityRule.scenario.recreate()
        awaitTag("file-lines")
        settle()
        tap("file-reload")
        settle()
        compose.awaitNodes(hasTestTag("line-82"))
        tag("file-raw").assertIsSelected()
        tag("line-82").assertIsDisplayed()
        tag("line-1").assertDoesNotExist()
        assertEquals(
            listOf(
                null,
                JsonPrimitive(first.length),
                JsonPrimitive(0),
                null,
                JsonPrimitive(first.length),
            ),
            fake.params("files.read").map { it["offset"] },
        )
    }

    private fun colours(line: Int) =
        tag("line-$line")
            .fetchSemanticsNode()
            .let { row -> row.children.map { it.config[SemanticsProperties.Text].single() } }
            .last()
            .let { text -> text.spanStyles.map { text.text.substring(it.start, it.end) } }

    @Test
    fun codeHasColoursAlsoWhereAMarkedLineIsInsideAComment() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        val first = "/* one\n" + "words\n".repeat(80)
        fake.files.search = { fake.files.matches("a.kt", line = 75) }
        fake.files.read = { params ->
            if ("offset" !in params)
                fake.files.page(first, next = first.length.toLong(), size = first.length + 60L)
            else
                fake.files.page(
                    "end */ val b\u202e = 1\n" + "x".repeat(5001),
                    first.length.toLong(),
                    size = first.length + 60L,
                )
        }
        openList(fake)
        enter()
        tag("file-query").performTextInput("words")
        tag("file-query").performImeAction()
        settle()
        tap("match-0-0")
        repeat(3) { settle() }
        assertEquals(listOf("words"), colours(75))
        tag("file-lines").performScrollToIndex(82)
        repeat(3) { settle() }
        assertEquals(listOf("end */", "val", "1"), colours(82))
        tag("line-82").assert(hasAnyDescendant(hasText("U+202E", substring = true)))
        assertEquals(emptyList<String>(), colours(83))
        tag("line-83").assert(hasAnyDescendant(hasText("… 1 more characters", substring = true)))
        compose.onNodeWithText("This file is too large for colours.").assertDoesNotExist()
    }

    @Test
    fun aFileThatIsTooLargeForColoursSaysSo() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.files.list = { fake.files.listing("", listOf("a.kt")) }
        fake.files.read = { fake.files.page("val a", size = 1024 * 1024 + 1) }
        openList(fake)
        enter()
        tap("entry-0")
        settle()
        settle()
        compose.onNodeWithText("This file is too large for colours.").assertExists()
        assertEquals(emptyList<String>(), colours(1))
    }

    @Test
    fun changingSessionDiscardsTheOutstandingFolder() = runTest {
        RuntimeEnvironment.setQualifiers("w840dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("add")
        val fake = openList()
        enter()
        val gate = fake.hold("files.list")
        fake.failNext("files.list", "not_found", "old session")
        tap("entry-0")
        settle()
        tap("session-s2")
        settle()
        gate.complete(Unit)
        settle()
        tag("session-s2").assertIsSelected()
        tag("files").assertDoesNotExist()
        compose.onNodeWithText("old session").assertDoesNotExist()
        assertEquals(
            listOf("timeline.subscribe s1", "timeline.unsubscribe s1", "timeline.subscribe s2"),
            fake.timelineCalls(),
        )
    }

    @Test
    fun singleCharacterWaitsForSearchToLookInsideFiles() = runTest {
        val fake = openList()
        fake.files.list = { fake.files.listing("", listOf("note.md")) }
        fake.foundFiles = fileReply()
        fake.files.search = {
            buildJsonObject {
                putJsonArray("files") {
                    addJsonObject {
                        put("path", "note.md")
                        put("more", 0)
                        putJsonArray("lines") {
                            addJsonObject {
                                put("line", 1)
                                put("text", "six")
                                put("column", 2)
                                put("length", 1)
                                put("cut", "none")
                            }
                        }
                    }
                }
                put("skipped", 0)
                put("complete", true)
            }
        }
        enter()
        tag("file-query").performTextInput("x")
        delay(500)
        settle()
        assertEquals(1, fake.params("files.find").size)
        assertTrue(fake.params("files.search").isEmpty())
        val prompt = compose.onNodeWithText("Press Search to look inside files")
        prompt.assertIsDisplayed()
        compose.onNodeWithText("No results").assertDoesNotExist()
        tag("file-query").performImeAction()
        settle()
        prompt.assertDoesNotExist()
        tag("match-0-0").assertTextContains("six")
    }

    @Test
    fun incompleteNameSearchCannotRuleOutMatches() = runTest {
        val fake = openList()
        fake.foundFiles = fileReply(complete = false)
        fake.files.search = { emptyFileSearch() }
        enter()
        tag("file-query").performTextReplacement("settings.json")
        tag("file-query").performImeAction()
        settle()
        compose.onNodeWithText("Not every file was searched.").assertExists()
        compose.onNodeWithText("No results").assertDoesNotExist()
    }

    @Test
    fun failedNameSearchCanBeRetriedWithoutSearchingTextAgain() = runTest {
        val fake = openList()
        enter()
        fake.failNext("files.find", "files_busy", "Busy")
        fake.files.search = { emptyFileSearch() }
        tag("file-query").performTextReplacement("settings.json")
        tag("file-query").performImeAction()
        settle()
        compose.onNodeWithText("No results").assertDoesNotExist()
        compose.onNodeWithText("Could not search file names.").assertExists()
        fake.foundFiles = fileReply("settings.json")
        tap("names-retry")
        delay(150)
        settle()
        tag("found-0").assertExists()
        tag("names-retry").assertDoesNotExist()
        assertEquals(1, fake.params("files.search").size)
    }

    @Test
    fun rotationKeepsSubmittedSingleCharactersAndSearchFailures() = runTest {
        val fake = openList()
        enter()
        for (query in listOf("x", "🐋")) {
            val gate = fake.hold("files.search")
            tag("file-query").performTextReplacement(query)
            tag("file-query").performImeAction()
            settle()
            tag("files-loading").assertExists()
            compose.activityRule.scenario.recreate()
            awaitTag("file-query")
            gate.complete(Unit)
            settle()
            tag("file-query").assertTextContains(query)
            tag("match-0-0").assertExists()
        }
        fake.failNext("files.search", "git_busy", "Busy")
        tag("file-query").performTextReplacement("z")
        tag("file-query").performImeAction()
        settle()
        compose.activityRule.scenario.recreate()
        awaitTag("file-query")
        settle()
        compose.onNodeWithText("Busy").assertExists()
        tap("files-retry")
        settle()
        tag("match-0-0").assertExists()
    }

    @Test
    fun rotationKeepsFailedRefreshAndRetry() = runTest {
        val fake = openList()
        enter()
        fake.failNext("files.list", "worktree_removed", "Removed")
        refresh()
        settle()
        compose.activityRule.scenario.recreate()
        awaitTag("file-entries")
        settle()
        compose.onNodeWithText("Removed").assertExists()
        tag("entry-0").assertExists()
        tap("files-retry")
        settle()
        assertEquals(3, fake.params("files.list").size)
        tag("files-retry").assertDoesNotExist()
    }

    @Test
    fun repeatedNamesStayVisibleAndRefreshable() = runTest {
        val fake = openList()
        enter()
        fake.files.list = { fake.files.listing("", listOf("same", "same", "other")) }
        refresh()
        settle()
        compose.onAllNodesWithText("same").assertCountEquals(2)
        refresh()
        settle()
        assertEquals(3, fake.params("files.list").size)
        tag("entry-2").assertTextContains("other")
    }

    @Test
    fun changedAndNewFilesSaySoAndFoldersDoNot() = runTest {
        val fake = openList()
        val files = fake.files
        files.status = files.status(files.changed("docs/note"), files.untracked("docs/idea"))
        files.list = { params ->
            if ("path" in params) files.listing("docs", listOf("idea", "note", "other"))
            else files.listing("")
        }
        fake.foundFiles = fileReply("docs/note")
        enter()
        settle()
        tag("entry-0").assertContentDescriptionEquals("docs, Folder")
        tap("entry-0")
        settle()
        tag("entry-0").assertContentDescriptionEquals("idea, New")
        tag("entry-1").assertContentDescriptionEquals("note, Changed")
        tag("entry-2").assertContentDescriptionEquals("other, 13 B")
        tag("file-query").performTextInput("no")
        tag("file-query").performImeAction()
        settle()
        tag("found-0").assertContentDescriptionEquals("note, docs, Changed")
        tap("file-clear")
        settle()
        tag("entry-1").assertContentDescriptionEquals("note, Changed")
    }
}
