package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import android.net.Uri
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import java.io.File
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

private val brand =
    listOf(
        "root/Brand/logo.svg",
        "root/Brand/colours.csv",
        "root/Brand/.git/config",
        "root/Brand/node_modules/a/b.js",
        "root/Brand/Type/words.md",
    )

/** Files in the form of a new project, and in its chat until all are there. */
class MissionFormFilesTest : LibraryFixture() {
    private val picked = PickedFiles(this, brand)

    private suspend fun TestScope.form(
        keeps: Boolean = true,
        prepare: suspend FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.features = listOf(NEW_FOLDER, NO_FOLDER)
        fake.missions()
        fake.features = fake.features + MISSION_LOOKS + MISSION_NAMES + MISSION_EDITS
        if (keeps) {
            fake.features = fake.features + MISSION_LIBRARY
            fake.missions.nextLibrary = library
        }
        fake.folders[null] = folderResult()
        fake.prepare()
        fake.connect()
        supply(fake)
        openSavedMachine()
        settle()
        go("place-MISSIONS", "project-new")
        return fake
    }

    private fun TestScope.press(vararg names: String) {
        for (name in names) {
            tag(name).reach().performClick()
            settle()
        }
    }

    private fun TestScope.pick(entry: String = "project-add-files"): Int {
        press("project-context", entry)
        return picked.request()
    }

    private fun shows(text: String) =
        compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()

    private fun here(name: String) =
        compose.onAllNodesWithTag(name).fetchSemanticsNodes().isNotEmpty()

    private fun TestScope.untilRow(name: String) =
        until("a row for $name") {
            here("project-file-$name")
        }

    private fun TestScope.untilShown(text: String) = until("“$text”") { shows(text) }

    private fun TestScope.choose(uris: List<Uri>, entry: String = "project-add-files") =
        picked.give(pick(entry), uris)

    private fun TestScope.chooseFolder(path: String = "root/Brand") =
        picked.give(pick("project-add-copy"), picked.folder(path))

    private fun FakeMachine.added() =
        asked("missions.libraryAdd").map { it.getValue("path").jsonPrimitive.content }

    /** Gives the project that was just made its coordinator, whose chat opens then. */
    private suspend fun TestScope.chat(fake: FakeMachine) {
        val made = ScriptedMissions.id("made-1")
        fake.change(
            FakeMachine.session("coach").sessionData {
                putJsonObject("mission") { put("id", made) }
            }
        )
        fake.change(
            fake.missions.add(
                "made-1",
                "Tea",
                goal = "Tea",
                session = "coach",
                folders = listOf(ScriptedMissions.PRIVATE),
                endless = true,
                opening = "begins",
                standIn = listOf("goal", "folder"),
            )
        )
        settle()
        until("the chat") { here("conversation") }
    }

    private fun TestScope.write() {
        tag("project-title").performTextReplacement("Tea")
        settle()
    }

    @Test
    fun theThreePickersGiveRows() = runTest {
        val fake = form()
        choose(picked.files("plan.md", "notes.txt"))
        untilRow("notes.txt")
        choose(picked.files("cup.jpg", "cup.jpg"), "project-add-photos")
        untilRow("cup.jpg")
        chooseFolder()
        untilRow("Brand")
        tag("project-folder-question").assertDoesNotExist()
        for (name in listOf("plan.md", "notes.txt", "cup.jpg", "cup (2).jpg", "Brand")) {
            tag("project-file-$name").reach().assertHeightIsAtLeast(touchTarget)
            tag("project-file-out-$name")
                .assertHeightIsAtLeast(touchTarget)
                .assertWidthIsAtLeast(touchTarget)
        }
        assertTrue(shows("3 files · "))
        assertTrue(shows("2 hidden files or folders of packages were left out."))
        assertTrue(shows("7 B"))
        assertTrue(fake.asked("attachments.upload").isEmpty())
    }

    @Test
    fun cancellingThePickerReturnsToAddContext() = runTest {
        form()
        picked.cancel(pick())
        settle()
        tag("project-context").assertIsFocused()
        tag("project-files").assertDoesNotExist()
        tag("project-folder-question").assertDoesNotExist()
    }

    @Test
    fun theCrossTakesOutAFileOrAWholeFolder() = runTest {
        val fake = form()
        choose(picked.files("plan.md"))
        untilRow("plan.md")
        chooseFolder()
        untilRow("Brand")
        tag("project-file-out-Brand").assertContentDescriptionEquals("Take out Brand")
        press("project-file-out-Brand")
        tag("project-context").assertIsFocused()
        tag("project-file-Brand").assertDoesNotExist()
        tag("project-file-plan.md").assertExists()
        write()
        press("project-send")
        until("the file") { library.paths.isNotEmpty() }
        settle()
        assertEquals(listOf("plan.md"), fake.added())
    }

    @Test
    fun readingTheFullNameAndTheActionKeepsTheFile() = runTest {
        form()
        val name = "the-colour-of-the-tea-timer-on-the-first-page.md"
        choose(picked.files(name))
        untilRow(name)
        compose.onNodeWithText(name).reach().performClick()
        compose.onAllNodesWithText(name).assertCountEquals(2)
        compose.mainClock.advanceTimeBy(6000)
        compose.onAllNodesWithText(name).assertCountEquals(1)
        hold("project-file-out-$name")
        compose.onNodeWithText("Take out $name").assertIsDisplayed()
        tag("project-file-$name").assertExists()
        press("project-file-out-$name")
        tag("project-file-$name").assertDoesNotExist()
        tag("project-context").assertIsFocused()
    }

    @Test
    fun hiddenCharactersAreNamedInTheLabelToo() = runTest {
        form()
        val name = "guide\u202Etxt"
        choose(picked.files(name))
        untilRow(name)
        tag("project-file-out-$name")
            .assertContentDescriptionEquals("Take out guidehidden character U+202Etxt")
    }

    @Test
    fun whatIsTooLargeIsNamedAndTheRestIsTaken() = runTest {
        form()
        val large = picked.files("film.mp4", size = 30L * 1024 * 1024)
        choose(large + picked.files("plan.md"))
        untilRow("plan.md")
        tag("project-file-film.mp4").assertDoesNotExist()
        assertTrue(shows("“film.mp4” is 30 MB. A file can be at most 20 MB."))
        press("project-file-refused-0")
        assertFalse(shows("A file can be at most"))
    }

    @Test
    fun aFileIsNamedEvenWhenItsSizeCannotBeRead() = runTest {
        val documents = PickedFiles(this@MissionFormFilesTest, unreadable = setOf("notes.txt"))
        form()
        choose(documents.files("notes.txt", "plan.md"))
        untilRow("plan.md")
        assertTrue(shows("“notes.txt” could not be read. Choose it again."))
        tag("project-file-notes.txt").assertDoesNotExist()
        press("project-file-refused-0")
        assertFalse(shows("notes.txt"))
        tag("project-file-plan.md").assertExists()
    }

    @Test
    fun anUnreadableSubfolderLeavesTheOtherFilesInTheForm() = runTest {
        val paths =
            listOf("root/Brief/plan.md", "root/Brief/Private/a.txt", "root/Brief/Art/logo.svg")
        val tree = PickedFiles(this@MissionFormFilesTest, paths, setOf("root/Brief/Private"))
        val fake = form()
        write()
        tree.give(pick("project-add-copy"), tree.folder("root/Brief"))
        untilShown("could not be read.")
        assertTrue(shows("“Brief/Private” could not be read."))
        assertTrue(shows("2 files · "))
        press("project-send")
        until("both readable files") {
            fake.added() == listOf("Brief/plan.md", "Brief/Art/logo.svg")
        }
    }

    @Test
    fun aLaterFolderIsReadEvenAfterManyRefusals() = runTest {
        val invalid = List(1001) { "root/Brief/Clips/film\n$it.mp4" }
        val tree = PickedFiles(this@MissionFormFilesTest, invalid + "root/Brief/Notes/plan.md")
        val fake = form()
        write()
        tree.give(pick("project-add-copy"), tree.folder("root/Brief"))
        untilRow("Brief")
        assertTrue(shows("has a name that cannot be used here."))
        assertTrue(shows("1 file · "))
        press("project-send")
        until("the plan") { fake.added() == listOf("Brief/Notes/plan.md") }
    }

    @Test
    fun aFolderOverALimitIsNotTakenAndTheOtherWayIsNamed() = runTest {
        val many = PickedFiles(this@MissionFormFilesTest, List(501) { "root/Many/$it.txt" })
        form()
        many.give(pick("project-add-copy"), many.folder("root/Many"))
        untilShown("Nothing was added. A project can have at most 500 files")
        assertTrue(shows("choose “A folder on the computer” with the plus."))
        tag("project-files").assertDoesNotExist()
    }

    @Test
    fun aFolderWithoutFilesSaysSo() = runTest {
        val empty = PickedFiles(this@MissionFormFilesTest, listOf("root/Empty/.git/config"))
        form()
        empty.give(pick("project-add-copy"), empty.folder("root/Empty"))
        untilShown("There are no files in what you chose.")
        assertFalse(shows("choose “A folder on the computer”"))
    }

    @Test
    fun theSameNameTwiceAsksInTheForm() = runTest {
        form()
        val uris = picked.files("plan.md", "notes.txt")
        choose(uris.take(1))
        untilRow("plan.md")
        choose(uris.take(1))
        untilShown("This file is in the list already")
        tag("replace-none").assertDoesNotExist()
        assertFalse(shows("brought back"))
        go("replace-cancel")
        choose(uris)
        untilShown("1 of these files is in the list already")
        tag("project-file-notes.txt").assertDoesNotExist()
        go("replace-none")
        tag("project-file-notes.txt").assertExists()
        choose(uris)
        untilShown("2 of these files are in the list already")
        go("replace-all")
        assertEquals(
            1,
            compose.onAllNodesWithTag("project-file-plan.md").fetchSemanticsNodes().size,
        )
    }

    @Test
    fun backAsksAboutOnlyAFile() = runTest {
        val fake = form()
        choose(picked.files("plan.md"))
        untilRow("plan.md")
        systemBack()
        settle()
        go("cancel")
        tag("project-file-plan.md").assertExists()
        systemBack()
        settle()
        go("confirm")
        tag("project-form").assertDoesNotExist()
        assertTrue(fake.asked("attachments.upload").isEmpty())
        assertTrue(fake.asked("missions.create").isEmpty())
        go("project-new")
        tag("project-files").assertDoesNotExist()
    }

    @Test
    fun theyStayWhenThePhoneTurns() = runTest {
        form()
        choose(picked.files("plan.md"))
        untilRow("plan.md")
        turn()
        tag("project-file-plan.md").assertExists()
    }

    @Test
    fun anOlderServerIsOfferedNone() = runTest {
        form(keeps = false)
        press("project-context")
        tag("project-add-folder").assertExists()
        for (name in listOf("photos", "files", "copy")) tag("project-add-$name")
            .assertDoesNotExist()
    }

    @Test
    fun theyCanBeChosenWhileTheComputerIsAway() = runTest {
        val fake = form()
        fake.drop()
        settle()
        press("project-context")
        tag("project-add-repository").assertIsNotEnabled()
        press("project-add-files")
        picked.give(picked.request(), picked.files("plan.md"))
        untilRow("plan.md")
    }

    @Test
    fun aProjectThatIsThereTakesNoneInItsForm() = runTest {
        val fake = open()
        fake.features = fake.features + MISSION_LIBRARY
        fake.drop()
        fake.connect()
        files()
        go("files-add", "computer-folders")
        press("project-context")
        tag("project-add-folder").assertExists()
        tag("project-add-files").assertDoesNotExist()
    }

    @Test
    fun theProjectIsMadeFirstAndThenTheFilesGoIn() = runTest {
        val fake = form()
        write()
        choose(picked.files("plan.md"))
        untilRow("plan.md")
        chooseFolder()
        untilRow("Brand")
        press("project-send")
        val sent = fake.asked("missions.create").single()
        assertEquals(JsonPrimitive(4), sent["files"])
        until("all files") { library.paths.size == 6 }
        settle()
        assertEquals(
            listOf("plan.md", "Brand/logo.svg", "Brand/colours.csv", "Brand/Type/words.md"),
            fake.added(),
        )
        val calls = fake.asked("missions.libraryAdd")
        assertFalse("fromFolder" in calls.first())
        assertTrue(calls.drop(1).all { it["fromFolder"] == JsonPrimitive(true) })
        assertTrue(
            fake.calls.indexOfFirst { it.method == "missions.create" } <
                fake.calls.indexOfFirst { it.method == "attachments.upload" }
        )
        assertTrue(fake.asked("missions.libraryPin").isEmpty())
    }

    @Test
    fun aRefusalKeepsTheFilesAndTheNextTryWaitsForTheAnswer() = runTest {
        val fake = form()
        write()
        choose(picked.files("plan.md"))
        untilRow("plan.md")
        fake.failNext("missions.create", "busy", "Try again later.")
        press("project-send")
        untilShown("Try again later.")
        tag("project-file-plan.md").assertExists()
        val gate = fake.hold("missions.create")
        press("project-send")
        tag("project-send").assertTextEquals("Creating…")
        assertTrue(fake.asked("attachments.upload").isEmpty())
        gate.complete(Unit)
        until("one upload") { library.paths == listOf("plan.md") }
        assertEquals(1, fake.asked("attachments.upload").size)
    }

    @Test
    fun aFailedFirstReadCanBeTriedAgainFromTheChat() = runTest {
        val fake = form()
        write()
        choose(picked.files("plan.md"))
        untilRow("plan.md")
        val read = fake.hold("missions.library")
        fake.failNext("missions.library", "busy", "Try again later.")
        press("project-send")
        chat(fake)
        untilShown("Getting the files ready…")
        tag("message").assertExists()
        read.complete(Unit)
        untilShown("The files could not be read.")
        go("adding-in-chat", "files-retry")
        until("the chosen file") { library.paths == listOf("plan.md") }
        assertEquals(1, fake.asked("missions.create").size)
    }

    @Test
    fun withoutFilesNoNumberIsSent() = runTest {
        val fake = form()
        write()
        press("project-send")
        assertFalse("files" in fake.asked("missions.create").single())
        assertTrue(fake.asked("missions.library").isEmpty())
    }

    @Test
    fun aLostConnectionWhileItIsMadeKeepsThem() = runTest {
        val fake = form()
        write()
        choose(picked.files("plan.md"))
        untilRow("plan.md")
        fake.stall("missions.create")
        press("project-send")
        fake.drop()
        settle()
        tag("project-file-plan.md").assertExists()
        fake.connect()
        settle()
        tag("project-file-plan.md").assertExists()
        assertTrue(fake.asked("attachments.upload").isEmpty())
        press("project-send")
        until("the file") { library.paths == listOf("plan.md") }
    }

    @Test
    fun theChatSaysHowFarTheyAre() = runTest {
        val fake = form()
        write()
        choose(picked.files("a.txt", "b.txt", "c.txt"))
        untilRow("c.txt")
        fake.hold("attachments.upload").complete(Unit)
        val held = fake.hold("attachments.upload")
        press("project-send")
        chat(fake)
        untilShown("Adding 2 of 3 files")
        tag("message").assertExists()
        go("adding-in-chat")
        tag("overview").assertExists()
        untilShown("Adding 2 of 3 · b.txt")
        assertFalse(shows("Adding 2 of 3 files"))
        systemBack()
        untilShown("Adding 2 of 3 files")
        fake.drop()
        settle()
        assertTrue(shows("Waiting for the connection. 1 of 3 files was added."))
        held.complete(Unit)
        fake.failNext("missions.libraryAdd", "internal", "The disk is full.")
        fake.connect()
        untilShown("1 of 3 files was not added.")
        assertEquals(2, library.paths.size)
        go("dismiss-adding-in-chat")
        tag("adding-in-chat").assertDoesNotExist()
        go("project-overview", "overview-FILES")
        assertFalse(shows("The disk is full."))
    }

    @Test
    fun aScreenReaderHearsOnceThatAllAreThere() = runTest {
        val fake = form()
        write()
        choose(picked.files("a.txt", "b.txt"))
        untilRow("b.txt")
        val held = fake.hold("attachments.upload")
        press("project-send")
        chat(fake)
        untilShown("Adding 1 of 2 files")
        held.complete(Unit)
        fun said() =
            compose
                .onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion))
                .fetchSemanticsNodes()
                .mapNotNull { it.config.getOrNull(SemanticsProperties.ContentDescription) }
                .flatten()
        until("the end") { "Added 2 files" in said() }
        tag("adding-in-chat").assertDoesNotExist()
        assertEquals(1, said().count { it == "Added 2 files" })
        go("project-overview", "overview-FILES")
        assertFalse("Added 2 files" in said())
    }

    private fun shot(name: String) {
        val out = File("build/form-files").apply { mkdirs() }
        compose.waitForIdle()
        out.resolve("$name.png").outputStream().use {
            val image = compose.onRoot().captureToImage().asAndroidBitmap()
            assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, it))
        }
    }

    private fun TestScope.pictures(name: String) {
        go("project-context")
        shot("$name-menu")
        press("project-add-files")
        val large = picked.files("cups.mp4", size = 30L * 1024 * 1024)
        picked.give(picked.request(), picked.files("plan.md", "Prices.pdf", "cup.jpg") + large)
        untilRow("cup.jpg")
        chooseFolder()
        untilRow("Brand")
        tag("project-title").performTextReplacement("Tea timer")
        tag("project-goal").performTextReplacement("Carry out plan.md")
        settle()
        tag("project-context").performScrollTo()
        settle()
        shot("$name-form")
    }

    @Test
    @Config(
        qualifiers = "w400dp-h900dp-notnight-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun light() = runTest {
        val fake = form()
        pictures("light")
        fake.hold("attachments.upload").complete(Unit)
        fake.hold("attachments.upload")
        press("project-send")
        chat(fake)
        untilShown("Adding 2 of 6 files")
        shot("light-chat")
    }

    @Test
    @Config(
        qualifiers = "w400dp-h900dp-night-xhdpi",
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun dark() = runTest {
        form()
        pictures("dark")
    }

    @Test
    @Config(
        qualifiers = "w360dp-h780dp-xhdpi",
        fontScale = 2f,
        shadows = [ShadowNativeHardwareRenderer::class],
    )
    fun large() = runTest {
        form()
        pictures("large")
        tag("project-send").assertIsDisplayed()
    }
}
