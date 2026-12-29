package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.MISSION_EDITS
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
}
