package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class ForgeScreenTest : ShellFixture() {
    private suspend fun TestScope.browser(): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.project("a/b", "Other"),
                    FakeMachine.session("s").sessionData {
                        put("archivedAt", 1)
                        put("state", "done")
                    },
                ),
            )
        fake.connect()
        supply(fake)
        openSavedMachine()
        tap("open-m")
        testScheduler.runCurrent()
        tap("menu-office")
        tap("menu-Forge")
        awaitTag("forge-project-a/b")
        tap("forge-project-a/b")
        testScheduler.runCurrent()
        awaitTag("forge-rows")
        return fake
    }

    @Test
    @Config(qualifiers = "w599dp-h900dp")
    fun searchReadRotateAndReplace() = runTest {
        val fake = browser()
        val sessions = shell.machines.value!!.single().sessions!!
        sessions.newSession.edit("old")
        tap("forge-ISSUES")
        testScheduler.runCurrent()
        tag("forge-search").performTextReplacement("  needle ")
        tag("forge-search").performImeAction()
        testScheduler.runCurrent()
        awaitTag("forge-row-41")
        assertEquals(
            JsonPrimitive("  needle "),
            fake.params("forge.issues").last().getValue("filter").jsonObject["query"],
        )
        assertControls()
        tap("forge-row-41")
        testScheduler.runCurrent()
        awaitTag("forge-title")
        tag("forge-list").assertDoesNotExist()
        tag("forge-title").assertIsFocused()
        RuntimeEnvironment.setQualifiers("w600dp-h900dp")
        compose.activityRule.scenario.recreate()
        awaitTag("forge-title")
        tag("forge-list").assertExists()
        assertEquals(1, fake.params("forge.issue").size)
        tag("forge-detail").performScrollToNode(hasTestTag("expand-note_0"))
        tap("expand-note_0")
        testScheduler.runCurrent()
        tag("expand-note_0").assertDoesNotExist()
        tag("forge-detail").performScrollToIndex(0)
        tap("forge-url")
        tap("cancel-link")
        tap("forge-start")
        testScheduler.runCurrent()
        tap("cancel")
        assertEquals("old", sessions.newSession.input.draft.text)
        tap("forge-start")
        testScheduler.runCurrent()
        tap("confirm")
        testScheduler.runCurrent()
        awaitTag("new-session-pane")
        tag("message").assertTextContains("~~~forge-quote", substring = true)
        tag("message").performTextReplacement("edited")
        assertEquals("edited", sessions.newSession.input.draft.text)
        assertEquals(
            "a/b",
            sessions.newSession
                .choices(
                    fake.directory.snapshot.value,
                    fake.directory.snapshot.value.sessionList("p"),
                )
                .project
                ?.id,
        )
        assertTrue(fake.params("sessions.start").isEmpty())
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun filtersSummaryAndBack() = runTest {
        val fake = browser()
        tap("forge-filters")
        testScheduler.runCurrent()
        tap("author-me")
        tap("apply-filters")
        testScheduler.runCurrent()
        assertEquals(
            JsonPrimitive("@me"),
            fake.params("forge.pullRequests").last().getValue("filter").jsonObject["author"],
        )
        tap("forge-RUNS")
        testScheduler.runCurrent()
        tag("forge-search").assertDoesNotExist()
        tap("forge-row-1001")
        tag("forge-title").assertExists()
        tap("back")
        tag("forge-row-1001").assertIsFocused()
        tap("back")
        tag("forge-project-a/b").assertTextContains("Last opened", substring = true)
        tap("back")
        tag("machine").assertExists()
    }

    @Test
    fun firstLinkLooksUpArchivedSession() = runTest {
        val fake = browser()
        fake.forge.linked = listOf("s", "wrong")
        val row = fake.forge.example("pullRequests")["items"]!!.jsonArray.first().jsonObject
        tap("forge-row-${row["number"]!!.jsonPrimitive.content}")
        tap("forge-linked")
        testScheduler.runCurrent()
        awaitTag("conversation")
        assertEquals("s", shell.machines.value!!.single().sessions!!.selected.value)
        assertEquals(1, fake.params("sessions.get").size)
    }

    @Test
    fun offlineAndRetryKeepTheCurrentPage() = runTest {
        val fake = browser()
        tap("forge-ISSUES")
        testScheduler.runCurrent()
        fake.failNext("forge.issues", "unknown_method", "Not available")
        tap("forge-refresh")
        testScheduler.runCurrent()
        compose.onNodeWithText("Not available Update the server.").assertExists()
        tag("forge-row-41").assertExists()
        tap("retry-LIST")
        testScheduler.runCurrent()
        tag("retry-LIST").assertDoesNotExist()
        fake.drop()
        testScheduler.runCurrent()
        tag("forge-row-41").assertIsNotEnabled()
        tag("forge-refresh").assertIsNotEnabled()
        fake.connect()
        testScheduler.runCurrent()
        assertEquals(3, fake.params("forge.issues").size)
        tap("forge-refresh")
        testScheduler.runCurrent()
        tag("forge-row-41").assertIsEnabled()
        assertEquals(JsonPrimitive(true), fake.params("forge.issues").last()["refresh"])
    }

    @Test
    fun runFiltersAndPaging() = runTest {
        val fake = browser()
        tap("forge-RUNS")
        testScheduler.runCurrent()
        tap("forge-filters")
        tag("field-Branch").performTextReplacement("release/v1")
        tag("field-Pull request number").performTextReplacement("41")
        tag("apply-filters").assertIsNotEnabled()
        tag("field-Branch").performTextClearance()
        tag("field-Event").performTextReplacement("push")
        tag("filter-Status-failed").performScrollTo().performClick()
        tag("field-Actor").performScrollTo().performTextReplacement("river")
        fake.forge.enqueue(
            "runs",
            fake.forge.example("runs").changed {
                put("next", "opaque")
                put("unreadable", 2)
            },
        )
        tap("apply-filters")
        testScheduler.runCurrent()
        compose.onNodeWithText("2 unreadable").assertExists()
        tap("forge-more")
        testScheduler.runCurrent()
        val calls = fake.params("forge.runs")
        assertEquals(calls[1].changed { put("cursor", "opaque") }, calls[2])
        assertEquals(
            buildJsonObject {
                put("pullRequest", 41)
                put("event", "push")
                put("actor", "river")
                put("status", "failed")
            },
            calls[1]["filter"],
        )
    }
}
