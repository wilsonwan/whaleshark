package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onNodeWithText
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.runTest
import org.junit.Test

class EmptyPagesTest : ShellFixture() {
    @Test
    fun botsLeadsToTheAutomations() {
        tap("place-BOTS")
        compose.onNodeWithText("Bots are not here yet.", substring = true).assertIsDisplayed()
        tap("bots-automations")
        tag("place-AUTOMATIONS").assertIsSelected()
    }

    @Test
    fun forgeWithoutAProjectSaysWhatItIsForAndAddsOne() = runTest {
        val fake = FakeMachine(backgroundScope, emptyList())
        fake.connect()
        supply(fake)
        openSavedMachine()
        flush()
        tap("place-FORGE")
        flush()
        awaitTag("forge-add")
        compose.onNodeWithText(FORGE_IS_FOR).assertIsDisplayed()
        tag("forge-add").assertTextEquals("Add a project")
        tap("forge-add")
        flush()
        awaitTag("projects")
    }

    @Test
    fun forgeWithNothingOnGitHubOffersAProjectFromThere() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()))
        fake.failNext("forge.pullRequests", "no_remote", "This repository has no remote.")
        fake.connect()
        supply(fake)
        openSavedMachine()
        flush()
        tap("place-FORGE")
        flush()
        awaitTag("forge-add")
        compose.onNodeWithText("$FORGE_IS_FOR None of them is there yet.").assertIsDisplayed()
        tag("forge-add").assertTextEquals("Add one from GitHub")
        compose.onNodeWithText("left out", substring = true).assertDoesNotExist()
    }
}
