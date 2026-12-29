package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.protocol.MEDIA_PAGE_BYTES
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@Config(qualifiers = "w400dp-h900dp")
class LibraryTabTest : LibraryFixture() {
    private val firstRun = appRun

    @After
    fun sameRun() {
        appRun = firstRun
    }

    private fun drinks() {
        library.file("logo.png", png(8, 8), createdAt = ago(2 * 1440), pinned = true)
        library.folder("Drinks", pinned = true)
        library.file("Drinks/menu.pdf", ByteArray(3000), createdAt = ago(30))
        library.file("Drinks/Hot/tea.txt", thread = site, origin = "agent", createdAt = ago(20))
        library.file("Drinks/Hot/milk.txt", createdAt = ago(25))
        library.file(
            "poem.txt",
            "Green leaves".encodeToByteArray(),
            "agent",
            poem,
            "poet",
            ago(4),
        )
        library.file(
            "prices.csv",
            ByteArray(12 * 1024),
            "agent",
            session = "chat",
            createdAt = ago(60),
        )
    }

    /** The tags of the shown rows from top to bottom. */
    private fun rows(prefix: String = "file-") =
        compose
            .onAllNodes(
                SemanticsMatcher("row") {
                    it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith(prefix) == true
                }
            )
            .fetchSemanticsNodes()
            .sortedBy { it.boundsInRoot.top }
            .map { it.config[SemanticsProperties.TestTag].removePrefix(prefix) }

    private fun library(fake: FakeMachine) =
        fake.calls.count { it.method.startsWith("missions.library") }

    @Test
    fun theTabIsThereOnlyWithAServerThatKeepsFiles() = runTest {
        val fake = open(old = true)
        overview()
        tag("overview-SCHEDULED").assertExists()
        tag("overview-FILES").assertDoesNotExist()
        assertEquals(0, library(fake))
        fake.filesChanged()
        settle()
        go("overview-FILES")
        tag("overview-FILES").assertIsSelected().assertContentDescriptionEquals("Files")
        val shop = fake.missions.keeps("shop", library)
        val data = JsonObject(shop.getValue("data").jsonObject - "library")
        fake.change(JsonObject(shop + ("data" to data)))
        settle()
        tag("overview-FILES").assertDoesNotExist()
        tag("overview-THREADS").assertIsSelected()
        tag("thread-${id("poem")}").assertExists()
    }

    @Test
    fun whatIsPinnedStandsOnTopAndAgainAtItsPlace() = runTest {
        drinks()
        open()
        files()
        assertEquals(listOf("Drinks", "logo.png"), rows("pinned-"))
        assertEquals(listOf("Drinks", "poem.txt", "prices.csv", "logo.png"), rows())
        for (heading in listOf("Pinned", "All files")) compose
            .onNodeWithText(heading)
            .assertExists()
        row("Drinks").assert(hasText("3 files")).assert(hasContentDescription("Pinned"))
        row("poem.txt").assert(hasText("12 B · 4m")).assert(hasText(poem.second))
        row("prices.csv").assert(hasText("12 KB · 1h")).assert(hasText("Coordinator"))
        row("logo.png").assert(hasText("You")).assertHeightIsAtLeast(64.dp)
        until("the small picture") {
            compose
                .onAllNodesWithTag("small-logo.png", useUnmergedTree = true)
                .fetchSemanticsNodes()
                .size == 2
        }
    }

    @Test
    fun withoutFilesItSaysWhatTheyAreFor() = runTest {
        val fake = open()
        overview()
        val held = fake.hold("missions.library")
        go("overview-FILES")
        compose.onNodeWithText("Loading the files…").assertExists()
        held.complete(Unit)
        settle()
        compose.onNodeWithText("Loading the files…").assertDoesNotExist()
        tag("no-files").assertExists()
        tag("removed-files").assertDoesNotExist()
        tag("files-add").assertContentDescriptionEquals("Add to the files")
        val folder = library.folder("Drinks")
        fake.filesChanged()
        rest()
        go("file-Drinks")
        assertTrue(folder.isNotEmpty())
        compose.onNodeWithText("This folder is empty.").assertExists()
    }

    @Test
    fun anArchivedProjectOnlyShowsItsFiles() = runTest {
        open(archivedAt = 5)
        files(archived = true)
        compose.onNodeWithText("This project has no files.").assertExists()
        tag("files-add").assertDoesNotExist()
    }

    @Test
    fun aFailedReadSaysWhyAndKeepsTheRows() = runTest {
        val fake = open { failNext("missions.library", "internal", "The disk is full.") }
        files()
        compose.onNodeWithText("The disk is full.").assertExists()
        library.file("a.txt")
        go("files-retry")
        compose.onNodeWithText("The disk is full.").assertDoesNotExist()
        row("a.txt").assertExists()
        rest()
        fake.failNext("missions.library", "internal", "The disk is full.")
        fake.filesChanged()
        library.file("b.txt")
        rest()
        compose.onNodeWithText("The disk is full.").assertExists()
        row("a.txt").assertExists()
    }

    @Test
    fun withoutAConnectionWhatWasOpenedStillOpens() = runTest {
        library.file("read.txt", "I was read".encodeToByteArray())
        library.file("new.txt")
        val fake = open()
        files()
        go("file-read.txt")
        words("I was read").assertExists()
        go("close-files")
        fake.drop()
        settle()
        go("file-read.txt")
        words("I was read").assertExists()
        go("close-files", "file-new.txt")
        compose.onNodeWithText(NEEDS_CONNECTION).assertExists()
        go("close-files", "files-add")
        tag("add-files").assertDoesNotExist()
        compose.onNodeWithText(NEEDS_CONNECTION).assertExists()
        hold("file-new.txt")
        tag("library-pin").assertIsNotEnabled()
        tag("library-remove").assertIsNotEnabled()
        tag("library-details").assertIsEnabled()
    }

    @Test
    fun manyChangesMakeFewReadsAndTheLastOneIsShown() = runTest {
        for (index in 1..40) library.file("file-$index.txt", createdAt = ago(100L - index))
        val fake = open()
        files()
        tag("overview-list").performScrollToNode(hasTestTag("file-file-10.txt"))
        settle()
        val before = row("file-10.txt").fetchSemanticsNode().positionInRoot
        val reads = fake.asked("missions.library").size
        for (index in 1..10) {
            library.file("late-$index.txt")
            fake.filesChanged()
            testScheduler.advanceTimeBy(100)
            settle()
        }
        rest()
        rest()
        assertEquals(before, row("file-10.txt").fetchSemanticsNode().positionInRoot)
        assertTrue(fake.asked("missions.library").size - reads in 1..2)
        scrollTo("file-late-10.txt").assertExists()
    }

    @Test
    fun nothingIsReadWhileNothingNeedsIt() = runTest {
        val fake = open()
        overview()
        assertEquals(0, library(fake))
        library.file("a.txt")
        fake.filesChanged()
        rest()
        assertEquals(1, library(fake))
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        library.file("b.txt")
        fake.filesChanged()
        rest()
        assertEquals(1, library(fake))
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
        assertEquals(2, library(fake))
        systemBack()
        systemBack()
        settle()
        library.file("c.txt")
        fake.filesChanged()
        rest()
        assertEquals(2, library(fake))
    }

    @Test
    fun aFolderShowsItsWayAndBackLeadsUp() = runTest {
        drinks()
        val fake = open()
        files()
        go("file-Drinks")
        assertEquals(listOf("Drinks/Hot", "Drinks/menu.pdf"), rows())
        tag("removed-files").assertDoesNotExist()
        compose.onNodeWithText("Pinned").assertDoesNotExist()
        tag("path-").assertHeightIsAtLeast(48.dp)
        go("file-Drinks/Hot")
        assertEquals(listOf("Drinks/Hot/tea.txt", "Drinks/Hot/milk.txt"), rows())
        systemBack()
        settle()
        tag("file-Drinks/Hot").assertExists()
        go("file-Drinks/Hot", "path-")
        tag("file-poem.txt").assertExists()
        go("file-Drinks", "file-Drinks/Hot")
        library.hide("Drinks/Hot")
        fake.filesChanged()
        rest()
        assertEquals(listOf("Drinks/menu.pdf"), rows())
        go("back")
        tag("file-poem.txt").assertExists()
        tag("overview").assertExists()
    }

    @Test
    fun theSearchFiltersAndIsThereAgainAfterAFileOrFolder() = runTest {
        drinks()
        open()
        files()
        go("search-files")
        tag("files-search").performTextInput("HÓT")
        settle()
        assertEquals(
            listOf("Drinks/Hot", "Drinks/Hot/tea.txt", "Drinks/Hot/milk.txt"),
            rows(),
        )
        compose.onNodeWithText("All files").assertDoesNotExist()
        row("Drinks/Hot/tea.txt").assert(hasText("Drinks/Hot"))
        go("file-Drinks/Hot/tea.txt")
        tag("open-file").assertExists()
        dismissSheet()
        settle()
        tag("files-search").assertTextContains("HÓT")
        go("file-Drinks/Hot")
        tag("files-path").assertExists()
        systemBack()
        settle()
        tag("files-search").assertTextContains("HÓT").performTextReplacement("lemon")
        settle()
        compose.onNodeWithText("No files match “lemon”.").assertExists()
        go("overview-DECISIONS")
        tag("files-search").assertDoesNotExist()
        tag("search-files").assertDoesNotExist()
        go("overview-FILES")
        tag("files-search").assertDoesNotExist()
        tag("file-poem.txt").assertExists()
    }

    private fun entries() =
        listOf("download", "share", "elsewhere", "copy", "details", "pin", "remove").filter {
            compose.onAllNodesWithTag("library-$it").fetchSemanticsNodes().isNotEmpty()
        }

    @Test
    fun theMenuHasWhatCanBeDone() = runTest {
        drinks()
        open()
        files()
        val all = listOf("download", "share", "elsewhere", "copy", "details", "pin", "remove")
        val cases =
            mapOf(
                "poem.txt" to all,
                "logo.png" to all,
                "prices.csv" to all,
                "Drinks" to listOf("details", "pin", "remove"),
            )
        for ((path, wanted) in cases) {
            scrollTo("file-$path")
            hold("file-$path")
            assertEquals(path, wanted, entries())
            val actions =
                row(path).fetchSemanticsNode().config[SemanticsActions.CustomActions].map {
                    it.label
                }
            assertEquals(path, wanted.size, actions.size)
            compose.closeMenu()
            settle()
        }
        go("file-Drinks")
        hold("file-Drinks/menu.pdf")
        assertEquals(all - "copy", entries())
    }

    @Test
    fun inAnArchivedProjectNothingChanges() = runTest {
        drinks()
        open(archivedAt = 5)
        files(archived = true)
        hold("file-poem.txt")
        tag("library-pin").assertIsNotEnabled()
        tag("library-remove").assertIsNotEnabled()
        tag("library-share").assertIsEnabled()
        compose.closeMenu()
        library.hide("prices.csv")
        scrollTo("removed-files").performClick()
        settle()
        tag("removed-list").assertExists()
        compose.onNodeWithContentDescription("Bring back prices.csv").assertDoesNotExist()
    }

    @Test
    fun pinAndDetailsAndTheWayToItsThread() = runTest {
        drinks()
        val fake = open()
        files()
        hold("file-poem.txt")
        go("library-pin")
        assertEquals(listOf("Drinks", "poem.txt", "logo.png"), rows("pinned-"))
        assertEquals(
            true,
            fake.asked("missions.libraryPin").single()["pinned"]?.jsonPrimitive?.boolean,
        )
        hold("pinned-poem.txt")
        compose.onNodeWithText("Unpin").assertExists()
        go("library-details")
        compose.onNodeWithText("Name").assertExists()
        compose
            .onNode(
                hasText(poem.second) and
                    hasClickAction() and
                    !hasTestTag("file-poem.txt") and
                    !hasTestTag("pinned-poem.txt")
            )
            .performClick()
        settle()
        tag("conversation").assertExists()
        systemBack()
        settle()
        tag("overview-FILES").assertIsSelected()
        compose.onNodeWithText("Name").assertDoesNotExist()
    }

    @Test
    fun removeHasUndo() = runTest {
        drinks()
        val fake = open()
        files()
        hold("file-Drinks")
        go("library-remove")
        assertEquals(listOf("poem.txt", "prices.csv", "logo.png"), rows())
        compose.onNodeWithText("Removed “Drinks” with 3 files").assertExists()
        go("library-undo")
        tag("library-undo-line").assertDoesNotExist()
        rest()
        go("file-Drinks")
        assertEquals(listOf("Drinks/Hot", "Drinks/menu.pdf"), rows())
        hold("file-Drinks/menu.pdf")
        go("library-remove")
        compose.onNodeWithText("Removed “menu.pdf”").assertExists()
        compose.mainClock.advanceTimeBy(9000)
        settle()
        tag("library-undo-line").assertDoesNotExist()
        assertEquals(3, fake.asked("missions.libraryRemove").size)
    }

    private fun TestScope.removedList() {
        scrollTo("removed-files").performClick()
        settle()
        loaded("removed-list")
    }

    @Test
    fun removedFilesComeBackAndReplaceWhatStandsThere() = runTest {
        library.page = 20
        for (index in 1..30) library.file("old-$index.txt")
        library.file("menu.pdf")
        library.folder("Drinks")
        library.file("Drinks/tea.txt")
        library.hide("menu.pdf", by = id("file-90"))
        for (index in 1..30) library.hide("old-$index.txt")
        library.hide("Drinks")
        library.file("menu.pdf")
        val fake = open()
        files()
        removedList()
        compose.onNodeWithText("Nothing is deleted for good", substring = true).assertExists()
        assertEquals(1, fake.asked("missions.libraryRemoved").size)
        words("1 file comes back with it").assertExists()
        fun bringBack(name: String) {
            val button = hasContentDescription("Bring back $name")
            tag("removed-list").performScrollToNode(hasAnyDescendant(button) or button)
            compose.onNode(button).performClick()
        }
        bringBack("Drinks")
        settle()
        rest()
        assertTrue("Drinks/tea.txt" in library.paths)
        bringBack("old-30.txt")
        settle()
        tag("removed-list").performScrollToNode(hasText("old-12.txt"))
        settle()
        tag("removed-list").performScrollToNode(hasText("menu.pdf"))
        settle()
        assertNotNull(fake.asked("missions.libraryRemoved").last()["before"])
        words("Replaced just now").assertExists()
        bringBack("menu.pdf")
        settle()
        words("There is another “menu.pdf” now").assertExists()
        go("bring-back-cancel")
        bringBack("menu.pdf")
        settle()
        go("bring-back-replace")
        assertEquals(1, library.paths.count { it == "menu.pdf" })
        val last = fake.asked("missions.libraryRemove").last()
        assertEquals(true, last["replace"]?.jsonPrimitive?.boolean)
        fake.failNext("missions.libraryRemove", "too_large", "There is no room for this file.")
        bringBack("old-29.txt")
        settle()
        tag("removed-list").performScrollToIndex(0)
        compose.onNodeWithText("There is no room for this file.").assertExists()
        dismissSheet()
        settle()
        scrollTo("file-old-30.txt").assertExists()
    }

    @Test
    fun removedFoldersComeBackWithTheirFilesInPlaceOfNewerOnes() = runTest {
        library.file("Drinks/menu.pdf", ByteArray(5))
        library.file("Drinks/tea.txt")
        library.hide("Drinks")
        library.file("Drinks/menu.pdf", ByteArray(9))
        library.folder("Cups")
        library.hide("Cups")
        library.file("Cups")
        val fake = open()
        files()
        removedList()
        fun bringBack(name: String) {
            compose.onNodeWithContentDescription("Bring back $name").performClick()
            settle()
        }
        bringBack("Drinks")
        words("“Drinks” has other files with the same names now").assertExists()
        go("bring-back-cancel")
        assertEquals(listOf("Cups", "Drinks", "Drinks/menu.pdf"), library.paths)
        bringBack("Drinks")
        go("bring-back-replace")
        val last = fake.asked("missions.libraryRemove").last()
        assertEquals(true, last["replace"]?.jsonPrimitive?.boolean)
        rest()
        compose.onNodeWithContentDescription("Bring back Drinks").assertDoesNotExist()
        words("Replaced just now").assertExists()
        bringBack("Cups")
        words("There is another “Cups” now").assertExists()
        go("bring-back-replace")
        compose.onNodeWithText("There is a file with this name.").assertExists()
        dismissSheet()
        settle()
        go("file-Drinks")
        assertEquals(setOf("Drinks/menu.pdf", "Drinks/tea.txt"), rows().toSet())
        row("Drinks/menu.pdf").assert(hasText("5 B", substring = true))
    }

    @Test
    fun aDownloadWritesTheWholeFile() = runTest {
        val data = ByteArray(MEDIA_PAGE_BYTES * 2 + 5) { it.toByte() }
        library.file("film.bin", data)
        val others = OtherDocuments().also { install(DOCUMENTS, it) }
        open()
        files()
        hold("file-film.bin")
        go("library-download")
        val written = save("film.bin", "film")
        until("the whole file") { written.size() == data.size }
        assertArrayEquals(data, written.toByteArray())
        until("no line") {
            compose.onAllNodesWithTag("file-stop").fetchSemanticsNodes().isEmpty()
        }
        assertEquals(emptyList<String>(), others.deleted)
    }

    @Test
    fun aDownloadThatFailsOrIsStoppedLeavesNothing() = runTest {
        library.file("film.bin", ByteArray(MEDIA_PAGE_BYTES + 5))
        val others = OtherDocuments().also { install(DOCUMENTS, it) }
        val fake = open()
        files()
        val ends = listOf(false, true).flatMap { listOf(it to 1, it to 2) }
        for ((stopped, page) in ends) {
            val id = "${if (stopped) "stopped" else "failed"} at page $page"
            val reads = fake.asked("media.read").size
            val held = List(page) { fake.hold("media.read") }
            hold("file-film.bin")
            go("library-download")
            save("film.bin", id)
            held.dropLast(1).forEach { it.complete(Unit) }
            until("$id: it is asked for") { fake.asked("media.read").size == reads + page }
            words("Saving…").assertExists()
            if (stopped) go("file-stop") else fake.failNext("media.read", "internal", "Read failed")
            held.last().complete(Unit)
            until("$id: nothing is left") { id in others.deleted }
            if (!stopped) {
                until("$id: the failure") {
                    compose
                        .onAllNodesWithText("The file could not be saved.", substring = true)
                        .fetchSemanticsNodes()
                        .isNotEmpty()
                }
                go("file-stop")
            }
            row("film.bin").assert(hasText("You"))
        }
    }

    @Test
    fun copyPutsTheTextOnTheClipboardAndCanBeStopped() = runTest {
        library.file("poem.txt", "Green leaves".encodeToByteArray())
        val fake = open()
        files()
        hold("file-poem.txt")
        go("library-copy")
        val board = app.getSystemService(ClipboardManager::class.java)
        assertEquals("Green leaves", board.primaryClip!!.getItemAt(0).text)
        library.file("more.txt")
        fake.filesChanged()
        rest()
        val held = fake.hold("media.read")
        hold("file-more.txt")
        go("library-copy")
        words("Copying…").assertExists()
        go("file-stop")
        held.complete(Unit)
        settle()
        assertEquals("Green leaves", board.primaryClip!!.getItemAt(0).text)
    }

    @Test
    fun aChipShowsHowManyFilesAThreadMade() = runTest {
        library.file("poem.txt", "Green leaves".encodeToByteArray(), "agent", poem, "poet")
        library.file("a.txt", origin = "agent", thread = site)
        library.file("b.txt", origin = "agent", thread = site)
        library.file("logo.txt", origin = "agent", thread = logo)
        val fake = open()
        overview()
        tag("thread-files-${id("poem")}")
            .assertContentDescriptionEquals("1 file of ${poem.second}")
            .assertHeightIsAtLeast(48.dp)
        scrollTo("threads-RESOLVED").performClick()
        settle()
        scrollTo("thread-${id("logo")}").assertExists()
        tag("thread-files-${id("logo")}").assertDoesNotExist()
        go("thread-files-${id("poem")}")
        words("Green leaves").assertExists()
        tag("conversation").assertDoesNotExist()
        go("close-files", "thread-files-${id("site")}")
        assertEquals(listOf("b.txt", "a.txt"), rows("thread-file-"))
        go("thread-file-a.txt")
        tag("open-file").assertExists()
        dismissSheet("a.txt")
        settle()
        tag("open-file").assertDoesNotExist()
        hold("thread-file-b.txt")
        go("library-remove")
        assertEquals(listOf("a.txt"), rows("thread-file-"))
        go("library-undo")
        assertEquals(listOf("b.txt", "a.txt"), rows("thread-file-"))
        dismissSheet()
        settle()
        go("thread-${id("poem")}")
        tag("conversation").assertExists()
        tag("thread-files-${id("poem")}").assertExists()
        fake.change(poemSession("needs-you"))
        settle()
        tag("thread-files-${id("poem")}").assertDoesNotExist()
        fake.change(poemSession())
        settle()
        go("thread-files-${id("poem")}")
        words("Green leaves").assertExists()
    }

    @Test
    fun theChipGoesWithTheLastFile() = runTest {
        fun made(name: String) = library.file(name, origin = "agent", thread = poem)
        made("a.txt")
        val fake = open()
        overview()
        val chip = "thread-files-${id("poem")}"
        tag(chip).assertExists()
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        library.hide("a.txt")
        fake.filesChanged()
        rest()
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
        tag(chip).assertDoesNotExist()
        for (place in listOf("overview", "conversation")) {
            made("b.txt")
            made("c.txt")
            fake.filesChanged()
            rest()
            if (place == "conversation") go("thread-${id("poem")}")
            tag(place).assertExists()
            go(chip, "thread-file-b.txt")
            for (name in listOf("b.txt", "c.txt")) {
                library.hide(name)
                fake.filesChanged()
                testScheduler.advanceTimeBy(1000)
                settle()
            }
            tag("file-gone").assertExists()
            dismissSheet("b.txt")
            settle()
            compose.onNodeWithText("There are no files here now.").assertExists()
            dismissSheet()
            settle()
            tag(chip).assertDoesNotExist()
        }
    }

    @Test
    fun aFileThatIsBackStaysUntilTheProjectSaysSo() = runTest {
        library.file("a.txt")
        val fake = open()
        files()
        val book = shell.machines.value!!.single().sessions!!.library
        val desk = book.desk(id("shop"))
        val entry = desk.shelf!!.entries.single()
        library.hide("a.txt")
        fake.filesChanged()
        rest()
        row("a.txt").assertDoesNotExist()
        desk.take(entry)
        book.observe()
        settle()
        row("a.txt").assertExists()
    }

    @Test
    fun theCoordinatorAndOtherSessionsHaveNoChip() = runTest {
        library.file("a.txt", origin = "agent", session = "chat")
        open()
        go("place-MISSIONS", "project-${id("shop")}")
        tag("conversation").assertExists()
        compose.onNodeWithText("1 file").assertDoesNotExist()
    }

    @Test
    fun aFolderTheSearchAndAnOpenFileAreThereAfterTurningAndAfterTheEnd() = runTest {
        drinks()
        open()
        files()
        go("file-Drinks")
        for (again in listOf<TestScope.() -> Unit>({ turn() }, { endApp() })) {
            again()
            settle()
            loaded("file-Drinks/Hot")
            tag("files-path").assertExists()
        }
        go("path-", "search-files")
        tag("files-search").performTextInput("tea")
        settle()
        endApp()
        settle()
        loaded("files-search")
        tag("files-search").assertTextContains("tea")
        assertEquals(listOf("Drinks/Hot/tea.txt"), rows())
        go("file-Drinks/Hot/tea.txt")
        endApp()
        settle()
        loaded("open-file")
        words("Drinks/Hot/tea.txt").assertExists()
        dismissSheet()
        settle()
        tag("files-search").assertTextContains("tea")
    }

    @Test
    @Config(qualifiers = "w320dp-h640dp")
    fun largeTextOnASmallPhoneKeepsTheSizeAndTheAge() = runTest {
        drinks()
        RuntimeEnvironment.setFontScale(2f)
        compose.activityRule.scenario.recreate()
        open()
        files()
        scrollTo("file-poem.txt").assert(hasText("12 B · 4m")).assert(hasText(poem.second))
        scrollTo("file-prices.csv").performClick()
        settle()
        tag("open-file").assertExists()
        tag("file-download").assertIsDisplayed()
        tag("file-menu").assertIsDisplayed()
    }
}
