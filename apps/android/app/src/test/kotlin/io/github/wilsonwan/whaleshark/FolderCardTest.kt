package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.MISSION_EDITS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.ask as wish
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.folder
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.thread
import java.io.File
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

/** The coordinator asks for a folder above the message box of the chat. */
@Config(qualifiers = "w360dp-h800dp", shadows = [ShadowNativeHardwareRenderer::class])
class FolderCardTest : MissionCardFixture() {
    private val chat =
        listOf(ask(1, "List the files in ~/work/tea-notes"), say(2, "I need that folder for it."))
    private val notes = "/home/sam/work/tea-notes"
    private val teaNotes = notes to false
    private val sites = arrayOf("/home/sam/work/site" to true, "/home/sam/old/site" to false)
    private val one = askCard("tea")

    private fun asked(name: String, folder: JsonObject, part: String? = null, at: Long = 1) =
        wish(
            name,
            "May the thread work in this folder?",
            choices = listOf("Allow once", "No"),
            part = part,
            at = now + 60_000 + at,
            folder = folder,
        )

    private suspend fun TestScope.begin(vararg asks: JsonObject): FakeMachine {
        val fake = open(chat)
        openChat()
        fake.wants(*asks)
        rest()
        return fake
    }

    private fun FakeMachine.allowed() = said().map { it.getValue("folder").jsonObject }

    private fun yes(path: String, worktree: Boolean? = null) = buildJsonObject {
        put("path", path)
        if (worktree != null) put("worktree", worktree)
    }

    private val no = buildJsonObject { put("path", JsonNull) }

    private fun picture(name: String) {
        compose.waitForIdle()
        val out = File("build/folder-card").apply { mkdirs() }
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        out.resolve("$name.png").outputStream().use {
            check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it))
        }
    }

    @Test
    fun theFolderIsAskedForAboveTheMessageBox() = runTest {
        val fake = begin(asked("tea", folder("List the tea notes", teaNotes)))
        val band = inCard(one, "folder-thread")
        band.assertContentDescriptionEquals("Folder for the thread List the tea notes")
        assertEquals(
            LiveRegionMode.Polite,
            band.fetchSemanticsNode().config.getOrNull(SemanticsProperties.LiveRegion),
        )
        band.assertHasNoClickAction()
        for (words in
            listOf("Let this thread work in a folder?", notes, "Only this thread gets")) assertTrue(
            words,
            inCardText(one, words),
        )
        inCard(one, "folder-worktree").assertDoesNotExist()
        compose
            .onAllNodes(hasTestTag(one) and hasAnyAncestor(hasTestTag("timeline")))
            .assertCountEquals(0)
        val box = tag("message").fetchSemanticsNode().boundsInRoot
        val card = tag(one).fetchSemanticsNode().boundsInRoot
        assertTrue(card.bottom <= box.top && card.top > top("item-a2"))
        for (button in listOf("folder-no", "card-later", "folder-allow")) inCard(one, button)
            .assertHeightIsAtLeast(48.dp)
        assertTrue(leftOf("folder-no") < leftOf("card-later"))
        assertTrue(leftOf("card-later") < leftOf("folder-allow"))

        press(one, "folder-allow")
        assertEquals(listOf(yes(notes)), fake.allowed())
        gone(one)
    }

    private fun leftOf(name: String) = inCard(one, name).fetchSemanticsNode().boundsInRoot.left

    @Test
    fun aNoSendsNoPath() = runTest {
        val fake = begin(asked("tea", folder("List the tea notes", *sites)))
        press(one, "folder-no")
        assertEquals(listOf(no), fake.allowed())
        gone(one)
    }

    @Test
    fun ofSeveralFoldersOneIsChosenFirst() = runTest {
        val fake = begin(asked("tea", folder("Build the site", *sites)))
        inCard(one, "folder-allow").assertIsNotEnabled()
        assertEquals("Choose a folder first.", stateOf(one, "folder-allow"))
        for (index in 0..1) inCard(one, "folder-place-$index").assertIsNotSelected()
        inCard(one, "folder-worktree").assertDoesNotExist()
        press(one, "folder-place-1")
        inCard(one, "folder-worktree").assertDoesNotExist()
        press(one, "folder-place-0")
        inCard(one, "folder-place-0").assertIsSelected().assertHeightIsAtLeast(48.dp)
        inCard(one, "folder-worktree").assertIsOn()
        press(one, "folder-worktree")
        inCard(one, "folder-worktree").assertIsOff()
        rest()
        press(one, "folder-allow")
        assertEquals(listOf(yes("/home/sam/work/site", false)), fake.allowed())
    }

    @Test
    fun aThreadThatIsThereGetsOneMoreFolder() = runTest {
        val more = folder("The cart", "/home/sam/work/icons" to true, starts = false)
        val fake = begin(asked("tea", more, part = "cart"))
        for (words in listOf("one more folder?", "so it may still ask.")) assertTrue(
            words,
            inCardText(one, words),
        )
        inCard(one, "folder-worktree").assertDoesNotExist()
        val gate = fake.stall("missions.answer")
        inCard(one, "folder-allow").performClick()
        settle()
        assertEquals("Sending the answer.", stateOf(one, "folder-allow"))
        inCard(one, "folder-no").assertIsNotEnabled()
        gate.complete(Unit)
        rest()
        assertEquals(listOf(yes("/home/sam/work/icons")), fake.allowed())

        fake.wants(asked("tea", more, part = "cart"), asked("two", more, part = "cart", at = 2))
        rest()
        press(askCard("two"), "folder-thread")
        assertEquals("one", sessions.selected.value)
    }

    @Test
    fun aRefusalStandsInTheCard() = runTest {
        val fake = begin(asked("tea", folder("List the tea notes", teaNotes)))
        fake.failNext("missions.answer", "not_found", "The folder does not exist.")
        press(one, "folder-allow")
        assertTrue(inCardText(one, "The folder does not exist."))
        rest()
        press(one, "folder-allow")
        assertEquals(2, fake.allowed().size)
        gone(one)
    }

    @Test
    fun aPressThatComesTooEarlyDoesNothing() = runTest {
        val fake = open(chat)
        openChat()
        slowly {
            fake.wants(asked("tea", folder("List the tea notes", teaNotes)))
            repeat(20) { if (!shows(one)) frames(4) }
            inCard(one, "folder-allow").performClick()
            frames(4)
            assertEquals(0, fake.said().size)
        }
        rest()
        press(one, "folder-allow")
        assertEquals(1, fake.said().size)
    }

    @Test
    fun ofSeveralAsksTheOneThatWaitsLongestIsShown() = runTest {
        val fake =
            begin(
                asked("later", folder("Second", teaNotes), at = 20),
                asked("tea", folder("First", teaNotes), at = 10),
                asked("last", folder("Third", teaNotes), at = 30),
            )
        assertEquals("Folder for the thread First, 1 of 3", heardOf(one, "folder-thread"))
        gone(askCard("later"))
        val next = askCard("later")
        slowly {
            inCard(one, "folder-no").performClick()
            repeat(20) { if (!shows(next)) frames(4) }
            assertEquals("Folder for the thread Second, 1 of 2", heardOf(next, "folder-thread"))
            inCard(next, "folder-allow").performClick()
            frames(4)
            assertEquals("a press for the card before", 1, fake.said().size)
        }
        fake.wants(asked("last", folder("Third", teaNotes), at = 30))
        settle()
        assertEquals(
            "Folder for the thread Third",
            heardOf(askCard("last"), "folder-thread"),
        )
    }

    @Test
    fun laterFoldsItAndANoticeUnfoldsIt() = runTest {
        begin(asked("tea", folder("List the tea notes", teaNotes)))
        press(one, "card-later")
        inCard(one, "folder-allow").assertDoesNotExist()
        assertEquals(
            "Later: Folder for “List the tea notes”",
            heardOf(one, "card-put-away"),
        )
        rest()
        press(one, "card-put-away")
        inCard(one, "folder-allow").assertExists()
        rest()
        press(one, "card-later")
        compose.runOnIdle { app.watch.tap(Opening(NoticeDestination("m", "chat"))) }
        rest()
        inCard(one, "folder-allow").assertIsEnabled()
    }

    @Test
    fun nothingCanBeAnsweredWhileTheComputerIsAway() = runTest {
        val fake = begin(asked("tea", folder("List the tea notes", teaNotes)))
        fake.disconnect(MachineState.Idle)
        rest()
        for (button in listOf("folder-no", "folder-allow")) inCard(one, button).assertIsNotEnabled()
        inCard(one, "card-later").assertDoesNotExist()
    }

    @Test
    fun theKeyboardLeavesOneLine() = runTest {
        val fake = begin(asked("tea", folder("List the tea notes", teaNotes)))
        tag("message").performClick()
        tag("message").performTextInput("One more thing")
        showKeyboardInsets(280)
        rest()
        inCard(one, "folder-allow").assertExists()
        showKeyboardInsets(360)
        rest()
        inCard(one, "folder-allow").assertDoesNotExist()
        inCard(one, "folder-folded").assertTextEquals("Folder for “List the tea notes”")
        tag("message").assertIsFocused().assertTextContains("One more thing")
        picture("keyboard")
        press(one, "folder-folded")
        tag("message").assertIsNotFocused().assertTextContains("One more thing")
        showKeyboardInsets(0)
        rest()
        inCard(one, "folder-allow").assertIsEnabled()
        assertEquals(0, fake.said().size)
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp-xhdpi")
    fun lightPictures() = runTest {
        val fake = begin(asked("tea", folder("List the tea notes", notes to true)))
        picture("light")
        fake.wants(
            asked("many", folder("Build the site", *sites)),
            asked("other", folder("Second", teaNotes), at = 2),
        )
        rest()
        press(askCard("many"), "folder-place-0")
        picture("light-several")
        val more = folder("The cart", "/home/sam/work/icons" to true, starts = false)
        fake.wants(asked("more", more, part = "cart"))
        rest()
        picture("light-one-more")
        press(askCard("more"), "card-later")
        picture("light-later")
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp-night-xhdpi")
    fun darkPictures() = runTest {
        begin(asked("tea", folder("Build the site", *sites)))
        picture("dark")
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp-xhdpi", fontScale = 2f)
    fun largeTextKeepsTheButtonsInView() = runTest {
        begin(asked("tea", folder("List the notes about tea and coffee", *sites)))
        for (button in listOf("folder-no", "card-later", "folder-allow")) inCard(one, button)
            .assertIsDisplayed()
        inCard(one, "folder-place-1").performScrollTo().assertIsDisplayed()
        tag("message").assertIsDisplayed()
        picture("large")
    }

    private fun TestScope.openPlus() {
        tap("attach")
        settle()
    }

    private fun JsonElement.words() = jsonArray.map { it.jsonPrimitive.content }

    @Test
    fun thePlusMenuGivesTheWholeProjectAFolder() = runTest {
        val fake =
            open(chat) {
                shop()
                features += MISSION_EDITS
            }
        fake.folders[null] = folderResult(notes)
        openChat()
        tag("message").performTextInput("Look at this.")
        openPlus()
        tap("add-project-folder")
        settle()
        tag("project-folder-question").assertIsDisplayed()
        tag("project-folder-not-now").assertIsFocused()
        assertEquals(0, fake.calls.count { it.method == "projects.add" })
        picture("plus-question")
        tap("project-folder-not-now")
        settle()
        gone("place-use")

        openPlus()
        tap("add-project-folder")
        settle()
        tap("project-folder-agree")
        settle()
        fake.failNext("missions.update", "conflict", "It changed.")
        loaded("place-use")
        tap("place-use")
        settle()
        val given =
            fake.calls.filter { it.method == "missions.update" }.map { it.params.jsonObject }
        assertEquals(2, given.size)
        val folders = given.last().getValue("folders").words()
        assertEquals("p", folders.first())
        assertEquals(2, folders.size)
        assertEquals(
            listOf("p"),
            given.last().getValue("ifUnchanged").jsonObject.getValue("folders").words(),
        )
        tag("message").assertIsFocused()
        assertEquals(
            "Look at this.\n\nIn the folder tea-notes: ",
            app.drafts[DraftKey("m", "chat")].text,
        )
    }

    @Test
    fun aRefusedFolderIsToldAboveTheMessageBox() = runTest {
        val fake = open(chat)
        fake.folders[null] = folderResult(notes)
        openChat()
        openPlus()
        tap("add-project-folder")
        settle()
        tap("project-folder-agree")
        settle()
        fake.failNext("projects.add", "not_allowed", "This folder is not allowed.")
        loaded("place-use")
        tap("place-use")
        settle()
        compose.onNodeWithText("This folder is not allowed.").assertExists()
        assertEquals(0, fake.calls.count { it.method == "missions.update" })
        assertEquals("", app.drafts[DraftKey("m", "chat")].text)
    }

    @Test
    fun aFullProjectSaysWhyThereIsNoRoom() = runTest {
        val fake = open(chat)
        openChat()
        fake.change(
            fake.missions.add(
                "shop",
                "New shop",
                session = "chat",
                folders = List(20) { "folder-$it" },
            )
        )
        settle()
        openPlus()
        tag("add-project-folder").assertIsNotEnabled()
        compose.onNodeWithText("A project has 20 folders at most.").assertExists()
    }

    @Test
    fun onlyTheChatOfAProjectAtWorkOffersAFolder() = runTest {
        val fake = open(chat, threads = listOf(thread("cart", cart.second, "working", "one")))
        openChat()
        openPlus()
        tag("add-project-folder").assertExists()
        dismissSheet("Add")
        settle()

        val shop = fake.missions.add("shop", "New shop", session = "chat")
        fake.change(shop.sessionData { put("pausedAt", now) })
        settle()
        tag("paused-bar").assertIsDisplayed()
        gone("attach")
        gone("add-project-folder")

        compose.runOnIdle { app.watch.tap(Opening(NoticeDestination("m", "one"))) }
        settle()
        assertEquals("one", sessions.selected.value)
        tag("paused-bar").assertIsDisplayed()
        gone("attach")

        fake.change(shop)
        settle()
        openPlus()
        tag("add-folder").assertExists()
        gone("add-project-folder")
    }
}
