package io.github.wilsonwan.whaleshark

import android.content.Intent
import android.webkit.WebView
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.IntSize
import androidx.core.graphics.createBitmap
import io.github.wilsonwan.whaleshark.protocol.MEDIA
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val NO_SCRIPTS = "Scripts do not run in a page that a person added."
private const val MIB = 1024 * 1024

@Config(qualifiers = "w400dp-h900dp", shadows = [PageCalls::class])
class LibrarySheetTest : LibraryFixture() {
    @Before
    fun page() {
        provider()
        PageCalls.reset()
    }

    private fun text(name: String, text: String, origin: String = "agent") =
        library.file(name, text.encodeToByteArray(), origin, poem.takeIf { origin == "agent" })

    /** What the open file itself shows, and not the row behind it. */
    private fun inside(matcher: SemanticsMatcher) =
        compose.onNode(matcher and hasAnyAncestor(hasTestTag("open-file")))

    private fun TestScope.show(name: String) = go("file-$name")

    private fun WebView.html() = request()!!.data.readBytes().decodeToString()

    @Test
    fun textAndTablesAreShownAndRaw() = runTest {
        text("notes.txt", "one\ntwo")
        text("poem.md", "# Green tea\n\nIt **steams**.")
        text("prices.csv", "tea,price\ngreen,3")
        text("prices.tsv", "tea\tprice\nblack\t4")
        open()
        files()
        show("notes.txt")
        tag("line-2").assert(hasAnyDescendant(hasText("two")) or hasText("two", substring = true))
        tag("file-who").assert(hasText(poem.second)).assert(hasText(" · now"))
        tag("file-raw").assertDoesNotExist()
        go("close-files")
        show("poem.md")
        untilShown("Green tea")
        go("file-raw")
        words("# Green tea").assertExists()
        go("close-files")
        for ((name, cell) in listOf("prices.csv" to "green", "prices.tsv" to "black")) {
            show(name)
            untilShown(cell)
            tag("file-table").assertExists()
            go("close-files")
        }
    }

    @Test
    fun aPageOfAnAgentRunsItsScriptsAndShowsItsSource() = runTest {
        text("counter.html", "<button onclick='n++'>Count</button>")
        open()
        files()
        show("counter.html")
        val page = PageCalls.loaded.single()
        assertTrue(page.settings.javaScriptEnabled)
        assertTrue(page.settings.blockNetworkLoads)
        assertFalse(page.settings.domStorageEnabled)
        assertTrue("Count" in page.html())
        compose.onNodeWithText(NO_SCRIPTS).assertDoesNotExist()
        go("file-raw")
        words("onclick").assertExists()
        assertTrue(shadowOf(page).wasDestroyCalled())
    }

    @Test
    fun aPageOfAPersonOrOfSomebodyUnknownRunsNone() = runTest {
        text("mine.html", "<p>Hello</p>", origin = "person")
        text("later.html", "<p>Hello</p>", origin = "later")
        open()
        files()
        for (name in listOf("mine.html", "later.html")) {
            show(name)
            assertFalse(name, PageCalls.loaded.last().settings.javaScriptEnabled)
            compose.onNodeWithText(NO_SCRIPTS).assertExists()
            go("close-files")
        }
    }

    @Test
    fun picturesAndDrawingsAreDrawn() = runTest {
        library.file("logo.png", png(30, 20))
        library.file("broken.png", "no picture".encodeToByteArray())
        text("plan.svg", "<svg/>")
        svgs = { _, _ -> DecodedPicture(createBitmap(40, 20), IntSize(400, 200)) }
        open()
        files()
        show("logo.png")
        until("the picture") {
            compose.onAllNodesWithTag("file-picture").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithContentDescription("Picture, logo.png").assertExists()
        go("close-files")
        show("plan.svg")
        compose.onNodeWithContentDescription("Picture, plan.svg").assertExists()
        go("file-raw")
        words("<svg/>").assertExists()
        go("close-files")
        show("broken.png")
        tag("plain-file").assertExists()
    }

    @Test
    fun soundPlaysHereAndOtherFilesGoToAnotherApp() = runTest {
        library.file("song.mp3", ByteArray(20))
        library.file("menu.pdf", ByteArray(3000))
        library.file("not-text.txt", byteArrayOf(-1, -2, 0))
        open { features = features + MEDIA }
        shell.machines.value!!.single().sessions!!.mediaFilms = {
            ScriptedFilm(testScheduler.timeSource, 1000)
        }
        files()
        show("song.mp3")
        tag("media-play").assertExists()
        go("close-files")
        show("not-text.txt")
        tag("plain-file").assertExists()
        go("close-files")
        show("menu.pdf")
        compose.onNodeWithText("PDF · 2 KB").assertExists()
        shadowOf(app).checkActivities(true)
        go("plain-open")
        untilShown("No app on this phone can open this file.")
        shadowOf(app).checkActivities(false)
        inside(hasTestTag("file-stop")).performClick()
        settle()
        go("plain-open")
        until("the other app") { shadowOf(app).peekNextStartedActivity() != null }
        val open = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, open.action)
        assertEquals("application/pdf", open.type)
        assertEquals("menu.pdf", open.data!!.lastPathSegment)
        assertTrue(open.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
        assertFalse(open.flags and Intent.FLAG_GRANT_WRITE_URI_PERMISSION != 0)
    }

    @Test
    fun aSoundThatCannotBeSavedLeavesNothing() = runTest {
        library.file("song.mp3", ByteArray(20))
        val others = OtherDocuments().also { install(DOCUMENTS, it) }
        val fake = open { features = features + MEDIA }
        shell.machines.value!!.single().sessions!!.mediaFilms = {
            ScriptedFilm(testScheduler.timeSource, 1000)
        }
        files()
        show("song.mp3")
        go("media-save")
        fake.failNext("media.read", "internal", "Read failed")
        save("song.mp3", "song")
        untilShown("Could not save the file.")
        assertEquals(listOf("song"), others.deleted)
    }

    private fun TestScope.untilShown(text: String) =
        until("“$text”") {
            compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
        }

    @Test
    fun sharingGivesOnlyThisFile() = runTest {
        text("notes.txt", "one")
        open()
        files()
        show("notes.txt")
        go("file-menu", "library-share")
        until("the share sheet") { shadowOf(app).peekNextStartedActivity() != null }
        val chooser = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_CHOOSER, chooser.action)
        val send = chooser.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)!!
        assertEquals("text/plain", send.type)
        val uri = send.clipData!!.getItemAt(0).uri
        assertEquals("notes.txt", uri.lastPathSegment)
        assertEquals("one", app.contentResolver.openInputStream(uri)!!.reader().readText())
    }

    @Test
    fun ofALongTextTheBeginningIsShown() = runTest {
        library.file(
            "long.txt",
            ByteArray(5 * MIB) { if (it % 100 == 99) 10 else 'é'.code.toByte() },
        )
        val line = "é".repeat(20) + "\n"
        text("lines.txt", line.repeat(5 * MIB / line.encodeToByteArray().size))
        val fake = open()
        files()
        show("lines.txt")
        untilShown("The rest of this file (4 MB) is not shown on the phone.")
        val read = fake.asked("media.read").sumOf { it.getValue("length").jsonPrimitive.int }
        assertEquals(4 * MIB + 8, read)
        go("close-files")
        show("long.txt")
        until("the plain view") {
            compose.onAllNodesWithTag("plain-file").fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun aFileThatCannotBeReadCanBeTriedAgain() = runTest {
        text("notes.txt", "one")
        val fake = open()
        files()
        val held = fake.hold("media.read")
        fake.failNext("media.read", "internal", "The disk is gone.")
        show("notes.txt")
        tag("file-loading").assertExists()
        held.complete(Unit)
        settle()
        compose.onNodeWithText("The disk is gone.").assertExists()
        go("file-retry")
        words("one").assertExists()
        compose.onNodeWithText("The disk is gone.").assertDoesNotExist()
    }

    @Test
    fun anOpenFileStaysWhenItIsRemovedOrReplaced() = runTest {
        text("notes.txt", "one")
        val fake = open()
        files()
        show("notes.txt")
        library.hide("notes.txt")
        fake.filesChanged()
        rest()
        tag("file-gone").assertExists()
        tag("file-newer").assertDoesNotExist()
        words("one").assertExists()
        text("notes.txt", "two")
        fake.filesChanged()
        rest()
        go("file-newer")
        words("two").assertExists()
        tag("file-gone").assertDoesNotExist()
        go("file-menu", "library-remove")
        tag("open-file").assertDoesNotExist()
    }
}
