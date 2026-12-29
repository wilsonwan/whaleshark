package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.MISSION_EDITS
import io.github.wilsonwan.whaleshark.protocol.MISSION_LOOKS
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class ProjectChangesTest : ProjectListFixture() {
    private val garden = ScriptedMissions.id("garden")

    private fun TestScope.fromSelection(name: String, choice: String) {
        hold(name)
        press("menu-1 selected")
        press("selected-$choice")
    }

    private fun TestScope.type(text: String) {
        tag("rename-project").performTextReplacement(text)
        settle()
    }

    private suspend fun TestScope.renamedElsewhere(fake: FakeMachine, title: String) =
        change(fake, fake.missions.add("garden", title, session = "chat-garden"))

    @Test
    fun aNewNameIsSavedOnlyWhenItDiffers() = runTest {
        val fake = open()
        fromSelection("garden", "RENAME")
        tag("rename-project").assertIsFocused().assertTextEquals("Garden for the street")
        tag("rename-save").assertIsNotEnabled()
        for (name in listOf("  ", " Garden for the street ", "x".repeat(MissionLimits.TITLE + 1))) {
            type(name)
            tag("rename-save").assertIsNotEnabled()
        }
        type("\uD83C\uDF31".repeat(MissionLimits.TITLE))
        tag("rename-save").assertIsEnabled()
        type(" Roof garden ")
        tag("rename-project").performImeAction()
        settle()
        assertEquals(
            buildJsonObject {
                put("id", garden)
                put("title", "Roof garden")
            },
            fake.params("missions.update").single(),
        )
        tag("rename-project").assertDoesNotExist()
        tag("selection-end").assertDoesNotExist()
        assertTrue(heard("garden").startsWith("Roof garden, "))
    }

    @Test
    fun aNameChangedElsewhereIsShownAndThenReplaced() = runTest {
        val fake = open {
            features += MISSION_EDITS
            three()
        }
        swipe("garden", -0.4f)
        press("swipe-RENAME")
        type("Roof garden")
        renamedElsewhere(fake, "Allotment")
        tag("rename-project").assertTextEquals("Roof garden")
        compose.onNodeWithText("It is now called \u201cAllotment\u201d.").assertExists()
        fake.failNext("missions.update", "conflict", "It changed.")
        press("rename-save")
        tag("rename-project").assertTextEquals("Roof garden")
        renamedElsewhere(fake, "Orchard")
        compose.onNodeWithText("It is now called \u201cOrchard\u201d.").assertExists()
        press("rename-save")
        assertEquals(
            listOf("Allotment", "Orchard"),
            fake.params("missions.update").map {
                it.getValue("ifUnchanged").jsonObject.getValue("title").jsonPrimitive.content
            },
        )
        tag("rename-project").assertDoesNotExist()
        assertTrue(heard("garden").startsWith("Roof garden, "))
    }

    @Test
    fun aFailureKeepsWhatWasTyped() = runTest {
        val fake = open()
        fromSelection("garden", "RENAME")
        type("Roof garden")
        val gate = fake.hold("missions.update")
        press("rename-save")
        tag("rename-save").assertIsNotEnabled()
        gate.complete(Unit)
        settle()
        tag("rename-project").assertDoesNotExist()
        fromSelection("shop", "RENAME")
        type("The old shop")
        compose.activityRule.scenario.recreate()
        settle()
        tag("rename-project").assertTextEquals("The old shop")
        fake.failNext("missions.update", "internal", "The disk is full.")
        press("rename-save")
        compose.onNodeWithText("The disk is full.").assertExists()
        tag("rename-project").assertTextEquals("The old shop")
        press("cancel")
        compose.onNodeWithText("1 selected").assertIsDisplayed()
    }

    @Test
    fun theOverviewPinsAndRenamesToo() = runTest {
        val fake = open()
        press(row("garden"))
        press("project-overview")
        press("menu-Garden for the street")
        press("project-pin")
        assertEquals(
            JsonPrimitive("chat-garden"),
            fake.params("sessions.pin").single()["session"],
        )
        press("menu-Garden for the street")
        press("project-rename")
        type("Roof garden")
        press("rename-save")
        compose.onNodeWithText("Roof garden").assertIsDisplayed()
        press("menu-Roof garden")
        tag("project-unpin").assertExists()
        tag("project-read").assertDoesNotExist()
    }

    private fun archived(fake: FakeMachine) =
        fake.params("missions.archive").map { it.getValue("id").jsonPrimitive.content }

    @Test
    fun archivingAsksFirstEverywhere() = runTest {
        val fake = open()
        val shop = ScriptedMissions.id("shop")
        val letters = ScriptedMissions.id("letters")
        hold("shop")
        press(row("letters"))
        press("selected-ARCHIVE")
        compose.onNodeWithText("Archive 2 projects? Their sessions", true).assertExists()
        press("cancel")
        compose.onNodeWithText("2 selected").assertIsDisplayed()
        press(row("shop"))
        press("selected-ARCHIVE")
        compose.onNodeWithText("Archive \u201cLetters to the city\u201d?", true).assertExists()
        press("confirm")
        assertEquals(listOf(letters), archived(fake))
        tag("selection-end").assertDoesNotExist()
        tag(row("letters")).assertDoesNotExist()
        swipe("shop", -0.4f)
        press("swipe-ARCHIVE")
        press("cancel")
        assertEquals(listOf(letters), archived(fake))
        press(row("shop"))
        press("project-overview")
        press("menu-The new shop")
        press("project-archive")
        press("cancel")
        assertEquals(listOf(letters), archived(fake))
        press("menu-The new shop")
        press("project-archive")
        press("confirm")
        assertEquals(listOf(letters, shop), archived(fake))
        tag("overview").assertExists()
        compose.onNodeWithText("This project is archived.").assertIsDisplayed()
        press("project-bring-back")
        assertEquals(JsonPrimitive(false), fake.params("missions.archive").last()["archived"])
    }

    @Test
    fun aProjectThatCannotBeReachedIsNotArchived() = runTest {
        val fake = open()
        suspend fun offAndSaid() {
            tag("confirm").assertIsEnabled()
            fake.drop()
            settle()
            tag("confirm").assertIsNotEnabled()
            compose
                .onNode(hasText("Not connected") and hasAnyAncestor(isDialog()))
                .assertIsDisplayed()
            fake.connect()
            settle()
            tag("confirm").assertIsEnabled()
            fake.drop()
            settle()
            tag("confirm").performSemanticsAction(SemanticsActions.OnClick)
            settle()
            compose
                .onNodeWithText("Could not archive \u201cThe new shop\u201d. Not connected.")
                .assertIsDisplayed()
            press("dismiss-project-problem")
            fake.connect()
            settle()
        }
        hold("shop")
        press("selected-ARCHIVE")
        offAndSaid()
        press(row("shop"))
        press("project-overview")
        press("menu-The new shop")
        press("project-archive")
        offAndSaid()
        assertTrue(archived(fake).isEmpty())
    }

    private fun icons(fake: FakeMachine) =
        fake.params("missions.update").map {
            assertEquals(setOf("id", "icon"), it.keys)
            it.getValue("icon").jsonPrimitive.content
        }

    private fun TestScope.emoji(text: String) {
        tag("look-icon").performTextReplacement(text)
        settle()
    }

    @Test
    fun theIconIsSavedWithTheKeyboardAndWhenTheSheetCloses() = runTest {
        val fake = open()
        fromSelection("garden", "ICON")
        emoji("\uD83C\uDF3B")
        assertTrue(icons(fake).isEmpty())
        tag("look-icon").performImeAction()
        settle()
        assertEquals(listOf("\uD83C\uDF3B"), icons(fake))
        emoji("\uD83C\uDF33")
        dismissSheet("Icon")
        settle()
        assertEquals(listOf("\uD83C\uDF3B", "\uD83C\uDF33"), icons(fake))
        tag("selection-end").assertDoesNotExist()
        fromSelection("garden", "ICON")
        press("look-reset")
        dismissSheet("Icon")
        settle()
        assertEquals("", icons(fake).last())
        assertEquals(3, icons(fake).size)
    }

    @Test
    fun theLastOfSeveralQuickIconsCounts() = runTest {
        val fake = open()
        fromSelection("garden", "ICON")
        val gate = fake.hold("missions.update")
        for (icon in listOf("\uD83C\uDF3B", "\uD83C\uDF33", "\uD83C\uDF35")) {
            emoji(icon)
            tag("look-icon").performImeAction()
            settle()
        }
        gate.complete(Unit)
        settle()
        assertEquals(listOf("\uD83C\uDF3B", "\uD83C\uDF35"), icons(fake))
    }

    @Test
    fun anIconThatCannotBeSavedShowsTheOldOneAgain() = runTest {
        val fake = open()
        fromSelection("garden", "ICON")
        emoji("a".repeat(MissionLimits.ICON + 1))
        tag("look-icon").performImeAction()
        settle()
        compose.onNodeWithText("Take one emoji.").assertExists()
        assertTrue(icons(fake).isEmpty())
        fake.failNext("missions.update", "internal", "The disk is full.")
        emoji("\uD83C\uDF3B")
        tag("look-icon").performImeAction()
        settle()
        compose.onNodeWithText("The disk is full.").assertExists()
        tag("look-icon").assertTextEquals("\uD83C\uDF31", includeEditableText = false)
    }

    private fun looks(fake: FakeMachine) =
        fake.params("missions.update").map { params ->
            (params - "id").mapValues { it.value.jsonPrimitive.content }
        }

    private suspend fun TestScope.openWithLooks() = open {
        features += MISSION_LOOKS
        three()
        project("garden", "Garden for the street", icon = "\uD83C\uDF3B", color = "green")
    }

    @Test
    fun aColourIsSavedAtOnceAndTheSheetStays() = runTest {
        val fake = openWithLooks()
        hold("garden")
        press("menu-1 selected")
        tag("selected-ICON").assertTextEquals("Icon and colour")
        press("selected-ICON")
        tag("look-green").assertIsSelected().assertContentDescriptionEquals("Green")
        press("look-green")
        assertTrue(looks(fake).isEmpty())
        press("look-red")
        assertEquals(listOf(mapOf("color" to "red")), looks(fake))
        tag("look-red").assertIsSelected()
        press("look-none")
        tag("look-none").assertIsSelected()
        tag("look-red").assertIsNotSelected()
        assertEquals(mapOf("color" to ""), looks(fake).last())
        press("look-pink")
        press("look-reset")
        tag("look-none").assertIsSelected()
        tag("look-reset").assertIsNotEnabled()
        dismissSheet("Icon and colour")
        settle()
        assertEquals(mapOf("icon" to "", "color" to ""), looks(fake).last())
        assertEquals(4, looks(fake).size)
    }

    @Test
    fun everyColourCanBePressed() = runTest {
        openWithLooks()
        fromSelection("garden", "ICON")
        for (color in listOf("none") + MissionColor.entries.map { it.wire }) tag("look-$color")
            .assertIsDisplayed()
            .assertWidthIsAtLeast(48.dp)
            .assertHeightIsAtLeast(48.dp)
    }

    @Test
    fun theLastOfSeveralQuickColoursCounts() = runTest {
        val fake = openWithLooks()
        fromSelection("garden", "ICON")
        val gate = fake.hold("missions.update")
        emoji("\uD83C\uDF35")
        tag("look-icon").performImeAction()
        settle()
        for (color in listOf("red", "teal", "blue")) press("look-$color")
        tag("look-blue").assertIsSelected()
        gate.complete(Unit)
        settle()
        assertEquals(
            listOf(mapOf("icon" to "\uD83C\uDF35"), mapOf("color" to "blue")),
            looks(fake),
        )
        tag("look-blue").assertIsSelected()
    }

    @Test
    fun aColourThatCannotBeSavedShowsTheOldOneAgain() = runTest {
        val fake = openWithLooks()
        fromSelection("garden", "ICON")
        emoji("\uD83C\uDF35")
        repeat(2) {
            fake.failNext("missions.update", "internal", "The disk is full.")
            press("look-red")
            compose.onNodeWithText("The disk is full.").assertExists()
            tag("look-green").assertIsSelected()
            tag("look-icon").assertTextEquals("\uD83C\uDF35")
        }
        press("look-red")
        tag("look-red").assertIsSelected()
        compose.onNodeWithText("The disk is full.").assertDoesNotExist()
    }

    @Test
    fun aChangeThatFailsGoesWithTheOneAfterIt() = runTest {
        val fake = openWithLooks()
        fromSelection("garden", "ICON")
        val gate = fake.hold("missions.update")
        fake.failNext("missions.update", "internal", "The disk is full.")
        emoji("\uD83C\uDF35")
        tag("look-icon").performImeAction()
        settle()
        press("look-blue")
        gate.complete(Unit)
        settle()
        assertEquals(mapOf("icon" to "\uD83C\uDF35", "color" to "blue"), looks(fake).last())
        compose.onNodeWithText("The disk is full.").assertDoesNotExist()
    }

    @Test
    fun aServerWithoutColoursGetsNone() = runTest {
        val fake = open()
        hold("garden")
        press("menu-1 selected")
        tag("selected-ICON").assertTextEquals("Icon")
        press("selected-ICON")
        tag("look-red").assertDoesNotExist()
        tag("look-reset").assertIsNotEnabled()
        emoji("\uD83C\uDF35")
        press("look-reset")
        dismissSheet("Icon")
        settle()
        assertTrue(looks(fake).none { "color" in it })
    }

    @Test
    fun howMuchOneProjectNotifiesIsChosenInTheList() = runTest {
        val fake = open()
        hold("garden")
        press("menu-1 selected")
        tag("selected-NOTICES").assertTextContains("Coordinator and what needs you")
        press("selected-NOTICES")
        press("notices-nothing")
        val sent = fake.params("missions.update").single()
        assertEquals(setOf("id", "notify"), sent.keys)
        assertEquals("nothing", sent.getValue("notify").jsonPrimitive.content)
        tag("selection-end").assertDoesNotExist()
        hold("garden")
        press("menu-1 selected")
        tag("selected-NOTICES").assertTextContains("Nothing")
        press("selected-NOTICES")
        dismissSheet("Notifications")
        settle()
        tag("selection-end").assertExists()
        press(row("shop"))
        press("menu-2 selected")
        tag("selected-PIN").assertExists()
        tag("selected-NOTICES").assertDoesNotExist()
        assertEquals(1, fake.params("missions.update").size)
    }

    @Test
    fun aFailedChoiceOfNotificationsIsSaidAboveTheList() = runTest {
        val fake = open()
        fake.failNext("missions.update", "internal", "The disk is full.")
        fromSelection("garden", "NOTICES")
        press("notices-all")
        compose
            .onNodeWithText(
                "Could not change the notifications of \u201cGarden for the street\u201d. " +
                    "The disk is full."
            )
            .assertExists()
    }

    @Test
    fun aServerWithoutLevelsHasNoEntryForNotifications() = runTest {
        open { project("garden", "Garden for the street", notify = null) }
        hold("garden")
        press("menu-1 selected")
        tag("selected-RENAME").assertExists()
        tag("selected-NOTICES").assertDoesNotExist()
    }
}
