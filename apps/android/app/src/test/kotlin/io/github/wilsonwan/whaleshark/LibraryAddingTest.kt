package io.github.wilsonwan.whaleshark

import android.net.Uri
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@Config(qualifiers = "w400dp-h900dp")
class LibraryAddingTest : LibraryFixture() {
    private val firstRun = appRun
    private val picked = PickedFiles(this)

    @After
    fun sameRun() {
        appRun = firstRun
    }

    private fun others(vararg names: String) = picked.files(*names)

    private fun book() = shell.machines.value!!.single().sessions!!.library

    private fun TestScope.launch(entry: String): Int {
        go("files-add", entry)
        return picked.request()
    }

    private fun TestScope.choose(uris: List<Uri>, entry: String = "add-files") =
        picked.give(launch(entry), uris)

    private fun FakeMachine.added() =
        asked("missions.libraryAdd").map { it.getValue("path").jsonPrimitive.content }

    private fun shows(text: String) =
        compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()

    private fun TestScope.untilShown(text: String) = until("“$text”") { shows(text) }

    private fun TestScope.untilAdded(count: Int) =
        until("$count files") { library.paths.size == count }

    @Test
    fun theFilesGoOneAfterTheOtherIntoTheOpenFolder() = runTest {
        library.folder("Drinks")
        val fake = open()
        files()
        go("file-Drinks")
        val held = fake.hold("attachments.upload")
        choose(others("menu.pdf", "tea.txt"))
        untilShown("Adding 1 of 2 · menu.pdf")
        assertEquals(1, fake.asked("attachments.upload").size)
        held.complete(Unit)
        untilAdded(3)
        val calls =
            fake.calls
                .filter { it.method == "attachments.upload" || it.method == "missions.libraryAdd" }
                .map { it.method.substringAfter('.') }
        assertEquals(listOf("upload", "libraryAdd", "upload", "libraryAdd"), calls)
        assertTrue(
            fake.asked("attachments.upload").all { it["asFile"]?.jsonPrimitive?.boolean == true }
        )
        assertEquals(listOf("Drinks/menu.pdf", "Drinks/tea.txt"), fake.added())
        assertEquals("tea.txt", fake.uploaded.last().decodeToString())
        settle()
        row("Drinks/tea.txt").assert(hasText("You"))
        assertFalse(shows("Adding"))
        assertEquals(0, shell.machines.value!!.single().sessions!!.uploads)
    }

    @Test
    fun moreThanTenPhotosFitInOneChoice() = runTest {
        open()
        files()
        choose(others(*Array(12) { "photo.jpg" }), "add-photos")
        untilAdded(12)
        assertTrue("photo (12).jpg" in library.paths)
    }

    @Test
    fun aWholeFolderIsAddedWithoutWhatIsHidden() = runTest {
        val picked =
            PickedFiles(
                this@LibraryAddingTest,
                listOf(
                    "root/Recipes/tea.txt",
                    "root/Recipes/.git/config",
                    "root/Recipes/node_modules/a/b.js",
                    "root/Recipes/Hot/milk.txt",
                    "root/Recipes/.hidden",
                ),
            )
        val fake = open()
        files()
        picked.give(launch("add-folder"), picked.folder("root/Recipes"))
        untilAdded(4)
        assertEquals(listOf("Recipes/tea.txt", "Recipes/Hot/milk.txt"), fake.added())
        assertTrue(
            fake.asked("missions.libraryAdd").all {
                it["fromFolder"]?.jsonPrimitive?.boolean == true
            }
        )
    }

    @Test
    fun oneFileThatIsThereIsReplacedAfterAQuestion() = runTest {
        library.file("menu.pdf")
        val fake = open()
        files()
        val uris = others("menu.pdf")
        choose(uris)
        untilShown("“menu.pdf” is already here. Replace it?")
        tag("replace-none").assertDoesNotExist()
        assertTrue(fake.asked("attachments.upload").isEmpty())
        go("replace-cancel")
        assertFalse(shows("already here"))
        choose(uris)
        untilShown("already here")
        words("can be brought back").assertExists()
        go("replace-all")
        until("the new file") { fake.added().size == 1 }
        val call = fake.asked("missions.libraryAdd").single()
        assertEquals(true, call["replace"]?.jsonPrimitive?.boolean)
        assertEquals(listOf("menu.pdf"), library.paths)
    }

    @Test
    fun ofSeveralFilesThoseThatAreThereCanBeLeftOut() = runTest {
        library.file("a.txt")
        library.file("b.txt")
        val fake = open()
        files()
        choose(others("a.txt", "b.txt", "c.txt"))
        untilShown("2 of 3 files are already here.")
        go("replace-none")
        untilAdded(3)
        settle()
        assertEquals(listOf("c.txt"), fake.added())
    }

    @Test
    fun whatCannotBeAddedIsNamedAndTheRestGoesOn() = runTest {
        library.fileBytes = 8
        library.folder("Drinks")
        val fake = open()
        files()
        val uris = others("much-too-large.txt", "ok.txt", "Drinks")
        choose(uris)
        untilAdded(2)
        untilShown("A file can be at most 8 B.")
        words("“Drinks” is a folder here, so a file cannot replace it.").assertExists()
        assertEquals(listOf("ok.txt"), fake.added())
        library.files = 2
        library.file("other.txt")
        fake.filesChanged()
        rest()
        choose(others("new.txt"))
        untilShown("Nothing was added. A project can have at most")
    }

    @Test
    fun stopLeavesOutTheRest() = runTest {
        val fake = open()
        files()
        val names = Array(8) { "file-$it.txt" }
        fake.hold("attachments.upload").complete(Unit)
        val held = fake.hold("attachments.upload")
        choose(others(*names))
        untilShown("Adding 2 of 8 · file-1.txt")
        go("adding-stop")
        assertFalse(shows("Adding"))
        held.complete(Unit)
        settle()
        assertEquals(listOf("file-0.txt"), library.paths)
        row("file-0.txt").assertExists()
    }

    @Test
    fun aLostConnectionInTheUploadSendsTheFileAgain() = runTest {
        val fake = open()
        files()
        fake.hold("attachments.upload")
        choose(others("menu.pdf", "tea.txt"))
        untilShown("Adding 1 of 2 · menu.pdf")
        fake.drop()
        settle()
        words("Waiting for the connection").assertExists()
        fake.connect()
        untilAdded(2)
        assertEquals(3, fake.asked("attachments.upload").size)
        assertEquals(listOf("menu.pdf", "tea.txt"), fake.added())
    }

    @Test
    fun aLostAnswerSendsTheSameCallAgain() = runTest {
        val fake = open()
        files()
        fake.stall("missions.libraryAdd")
        choose(others("menu.pdf"))
        until("the call") { fake.asked("missions.libraryAdd").size == 1 }
        fake.drop()
        settle()
        fake.connect()
        untilAdded(1)
        val calls = fake.asked("missions.libraryAdd")
        assertEquals(2, calls.size)
        assertEquals(calls[0], calls[1])
        assertEquals(1, fake.asked("attachments.upload").size)
        settle()
        assertFalse(shows("Adding"))
    }

    @Test
    fun aFailedFileCanBeTriedAgainAndOneThatIsThereMeanwhileReplaced() = runTest {
        val fake = open()
        files()
        fake.failNext("attachments.upload", "internal", "The disk is full.")
        choose(others("menu.pdf"))
        untilShown("The disk is full.")
        go("adding-again-0")
        untilAdded(1)
        settle()
        assertFalse(shows("The disk is full."))
        val held = fake.hold("attachments.upload")
        choose(others("tea.txt"))
        untilShown("Adding 1 of 1 · tea.txt")
        library.file("tea.txt", "Theirs".encodeToByteArray())
        held.complete(Unit)
        untilShown("There is a file with this name.")
        go("adding-replace-0")
        until("the answer") { fake.asked("missions.libraryAdd").size == 3 }
        settle()
        val last = fake.asked("missions.libraryAdd").last()
        assertEquals(true, last["replace"]?.jsonPrimitive?.boolean)
        assertFalse(shows("There is a file with this name."))
    }

    @Test
    fun onlyFiveFailuresAreShown() = runTest {
        library.fileBytes = 2
        open()
        files()
        choose(others(*Array(12) { "file-$it.txt" }))
        untilShown("and 7 more")
        assertEquals(
            5,
            compose
                .onAllNodesWithText("A file can be at most", substring = true)
                .fetchSemanticsNodes()
                .size,
        )
        go("adding-dismiss-0")
        words("and 6 more").assertExists()
        go("adding-dismiss-all")
        assertFalse(shows("A file can be at most"))
    }

    @Test
    fun aSecondChoiceJoinsTheLineAndItGoesOnElsewhere() = runTest {
        val fake = open()
        files()
        val held = fake.hold("attachments.upload")
        choose(others("a.txt"))
        untilShown("Adding 1 of 1 · a.txt")
        choose(others("b.txt", "c.txt"))
        untilShown("Adding 1 of 3 · a.txt")
        assertEquals(1, shell.machines.value!!.single().sessions!!.uploads)
        turn()
        words("Adding 1 of 3 · a.txt").assertExists()
        go("overview-DECISIONS")
        systemBack()
        systemBack()
        settle()
        go("place-SESSIONS")
        held.complete(Unit)
        untilAdded(3)
        assertEquals(listOf("a.txt", "b.txt", "c.txt"), fake.added())
    }

    @Test
    fun aPickerThatOutlivesTheAppGivesItsChoiceToTheSameFolder() = runTest {
        library.folder("Drinks")
        val fake = open()
        files()
        go("file-Drinks")
        val uris = others("menu.pdf")
        val request = launch("add-files")
        endApp()
        settle()
        loaded("files-path")
        picked.give(request, uris)
        untilAdded(2)
        assertEquals(listOf("Drinks/menu.pdf"), fake.added())
    }

    @Test
    fun afterTheEndOfTheAppALineSaysHowManyAreMissing() = runTest {
        val io = StandardTestDispatcher(testScheduler)
        fun kept() = KeptAdding(backgroundScope, app, io)
        val fake = open()
        book().kept = kept()
        files()
        fake.hold("attachments.upload")
        choose(others("a.txt", "b.txt"))
        untilShown("Adding 1 of 2")
        assertFalse(shows("were not added"))
        endApp()
        settle()
        book().kept = kept().also { it.load() }
        turn()
        words("2 files were not added, because the app was closed.").assertExists()
        go("adding-before")
        assertFalse(shows("were not added"))
    }

    @Test
    fun aNewFolderNeedsANameThatIsAllowed() = runTest {
        library.folder("Drinks")
        val fake = open()
        files()
        go("files-add", "new-folder")
        tag("new-folder-create").assertIsNotEnabled()
        tag("new-folder-name").assertIsFocused().performTextInput("a/b")
        compose.onNodeWithText("A name cannot have a /.").assertExists()
        tag("new-folder-create").assertIsNotEnabled()
        tag("new-folder-name").performTextReplacement("Drinks")
        compose.onNodeWithText("There is a folder with this name.").assertExists()
        fake.failNext("missions.libraryFolder", "too_large", "There is no room for a folder.")
        tag("new-folder-name").performTextReplacement("Food")
        go("new-folder-create")
        compose.onNodeWithText("There is no room for a folder.").assertExists()
        tag("new-folder-name").performTextReplacement("Food and more")
        go("new-folder-create")
        tag("new-folder-dialog").assertDoesNotExist()
        row("Food and more").assert(hasText("0 files"))
        go("files-add", "computer-folders")
        tag("settings-list").assertExists()
    }

    @Test
    fun aScreenReaderHearsTheStartTheFailureAndTheEnd() = runTest {
        val fake = open()
        files()
        val held = fake.hold("attachments.upload")
        fun said() =
            compose
                .onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion))
                .fetchSemanticsNodes()
                .mapNotNull { it.config.getOrNull(SemanticsProperties.ContentDescription) }
                .flatten()
        choose(others("a.txt", "b.txt"))
        untilShown("Adding 1 of 2")
        assertTrue("Adding 2 files" in said())
        fake.failNext("attachments.upload", "internal", "The disk is full.")
        held.complete(Unit)
        untilShown("The disk is full.")
        assertTrue("${said()}", said().any { it.startsWith("Added 1 of 2 files") })
        tag("files-add").assertHeightIsEqualTo(56.dp)
    }
}
