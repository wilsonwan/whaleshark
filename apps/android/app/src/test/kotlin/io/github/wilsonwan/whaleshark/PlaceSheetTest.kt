package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PlaceSheetTest : ShellFixture() {
    companion object {
        internal fun bases(byDefault: Boolean, default: JsonObject = remote("main")) =
            buildJsonObject {
                putJsonObject("current") {
                    put("branch", "main")
                    put("commit", "4f2a9c1")
                }
                putJsonArray("local") {
                    for (name in listOf("main", "faster-search")) addJsonObject {
                        put("branch", name)
                    }
                }
                putJsonArray("remote") {
                    for (name in listOf("main", "release")) addJsonObject {
                        put("remote", "origin")
                        put("branch", name)
                    }
                }
                put("default", default)
                put("truncated", false)
                put("omitted", 0)
                putJsonObject("defaults") {
                    put("copyIgnored", JsonArray(emptyList()))
                    put("worktreeByDefault", byDefault)
                    put("defaultBase", JsonNull)
                }
            }

        internal fun remote(branch: String, fetch: Boolean = true) = buildJsonObject {
            put("kind", "remote")
            put("remote", "origin")
            put("branch", branch)
            put("fetch", fetch)
        }
    }

    private suspend fun TestScope.openBox(offered: JsonObject?): FakeMachine {
        val fake = openList()
        offered?.let { fake.bases["p"] = it }
        tap("new-session")
        testScheduler.runCurrent()
        tag("message").performTextReplacement("go")
        return fake
    }

    private fun FakeMachine.startedFrom() =
        params("sessions.start").last()["worktree"]?.jsonObject?.get("base")

    @Test
    fun aWorktreeNeedsTheFirstCommit() = runTest {
        openBox(
            buildJsonObject {
                for ((field, value) in bases(false)) put(field, value)
                putJsonObject("current") {
                    put("branch", "main")
                    put("commit", JsonNull)
                }
                putJsonArray("local") {}
                putJsonArray("remote") {}
                putJsonObject("default") { put("kind", "current") }
            }
        )
        tap("new-place")
        tap("place-worktree")
        compose.onNodeWithText(FIRST_COMMIT).assertExists()
    }

    @Test
    fun theChosenBranchNamesTheChipAndStartsTheWorktree() = runTest {
        val fake = openBox(bases(byDefault = false))
        tag("new-place").assertContentDescriptionEquals("Where to work: Folder")
        tap("new-place")
        compose.onNodeWithText("checked out there: main.", substring = true).assertExists()
        tap("place-worktree")
        tag("base-origin/main").assertIsSelected().assertTextContains("Default")
        tag("base-main").assertTextContains("Current")
        tag("base-search").performTextReplacement("REL")
        tag("base-main").assertDoesNotExist()
        tap("base-origin/release")
        tag("new-place")
            .assertContentDescriptionEquals("Where to work: new worktree from origin/release")
        val held = fake.hold("sessions.start")
        tap("start")
        testScheduler.runCurrent()
        compose.onNodeWithText("Creating the worktree").assertExists()
        held.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(remote("release"), fake.startedFrom())
    }

    @Test
    fun theServersDefaultIsTakenAndTheProjectFolderCanBeChosenInstead() = runTest {
        val fake = openBox(bases(byDefault = true))
        tag("new-place")
            .assertContentDescriptionEquals("Where to work: new worktree from origin/main")
        tap("new-place")
        tap("place-folder")
        dismissSheet("Where to work")
        tap("start")
        testScheduler.runCurrent()
        assertNull(fake.startedFrom())
    }

    @Test
    fun aFailedFetchKeepsTheTextAndCanStartWithoutFetching() = runTest {
        val fake = openBox(bases(byDefault = true))
        fake.failNext("sessions.start", "fetch_failed", "Could not fetch origin/main")
        tap("start")
        testScheduler.runCurrent()
        tag("message").assertTextContains("go")
        compose.onNodeWithText("Could not fetch origin/main").assertExists()
        assertEquals(remote("main"), fake.startedFrom())
        testScheduler.runCurrent()
        tag("start-unfetched").assertIsEnabled().performClick()
        testScheduler.runCurrent()
        assertEquals(remote("main", fetch = false), fake.startedFrom())
        awaitTag("conversation")
    }

    @Test
    fun automationUsesThePhonesFetchSettingForOfferedAndChosenBranches() = runTest {
        compose.runOnIdle { app.phone.fetchBeforeWorktree(false) }
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s")))
        fake.automations(fake.schedules.add("report"))
        fake.bases["p"] = bases(byDefault = true)
        fake.connect()
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        tap("place-AUTOMATIONS")
        flush()
        tap("automation-new")
        tag("automation-blank").performScrollTo().performClick()
        repeat(4) { flush() }
        tag("automation-message").performScrollTo().performTextReplacement("Check the build")
        tag("automation-more").performScrollTo().performClick()
        tag("automation-fetch").performScrollTo().assertIsOff()
        tag("new-place").performScrollTo().performClick()
        tap("base-origin/release")
        tag("automation-fetch").performScrollTo().assertIsOff().performClick()
        tap("automation-save")
        repeat(4) { flush() }
        val target = fake.params("schedules.create").single().getValue("target").jsonObject
        assertEquals(remote("release"), target.getValue("worktree").jsonObject["base"])
    }

    @Test
    fun thePhonesFetchSettingDecidesTheFirstTry() = runTest {
        compose.runOnIdle { app.phone.fetchBeforeWorktree(false) }
        val fake = openBox(bases(byDefault = true))
        tap("start")
        testScheduler.runCurrent()
        assertEquals(remote("main", fetch = false), fake.startedFrom())
    }

    @Test
    fun aFolderOutsideARepositoryStartsThereAndSaysWhy() = runTest {
        val fake = openBox(null)
        tag("start").assertIsEnabled()
        tap("new-place")
        tap("place-worktree")
        compose
            .onNodeWithText(
                "This folder does not use Git, which a new worktree needs. Sessions work in the folder itself."
            )
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion))
        tag("place-retry").assertDoesNotExist()
        dismissSheet("Where to work")
        tag("start")
            .assertIsNotEnabled()
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    "Choose where to work.",
                )
            )
        tap("new-place")
        tap("place-folder")
        dismissSheet("Where to work")
        tap("start")
        testScheduler.runCurrent()
        assertNull(fake.startedFrom())
    }
}
