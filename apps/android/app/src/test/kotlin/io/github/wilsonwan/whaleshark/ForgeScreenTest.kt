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

    @Test
    fun rotationDuringPreparationKeepsTheReplacementQuestion() = runTest {
        val fake = browser()
        val form = shell.machines.value!!.single().sessions!!.newSession
        form.edit("mine")
        tap("forge-ISSUES")
        testScheduler.runCurrent()
        tap("forge-row-41")
        testScheduler.runCurrent()
        val gate = fake.hold("forge.startText")
        tap("forge-start")
        testScheduler.runCurrent()
        compose.activityRule.scenario.recreate()
        awaitTag("forge-title")
        gate.complete(Unit)
        testScheduler.runCurrent()
        compose
            .onNodeWithText("Replace the message you were writing in New session?")
            .assertExists()
        assertEquals("mine", form.input.draft.text)
        tap("confirm")
        testScheduler.runCurrent()
        awaitTag("new-session-pane")
        assertTrue(form.input.draft.text.contains("~~~forge-quote"))
        assertEquals(1, fake.params("forge.startText").size)
        assertTrue(fake.params("sessions.start").isEmpty())
    }

    @Test
    fun chosenLabelShowsTheMarkAndSendsTheOriginal() = runTest {
        val fake = browser()
        val label = "left\u202Eright"
        val choices = fake.forge.example("choices")
        val labels = choices.getValue("labels").jsonObject
        val entry =
            labels.getValue("items").jsonArray.first().jsonObject.changed { put("name", label) }
        fake.forge.enqueue(
            "choices",
            choices.changed {
                put("labels", labels.changed { put("items", JsonArray(listOf(entry))) })
            },
        )
        tap("forge-filters")
        testScheduler.runCurrent()
        tag("suggest-Label 1-0").performScrollTo().performClick()
        tag("field-Label 1").assertTextContains(revealHidden(label).text)
        tap("apply-filters")
        testScheduler.runCurrent()
        assertEquals(
            JsonArray(listOf(JsonPrimitive(label))),
            fake.params("forge.pullRequests").last().getValue("filter").jsonObject["labels"],
        )
    }

    @Test
    @Config(qualifiers = "w500dp-h1200dp")
    fun issueAndCommentsMarkProseCodeAndLinkCaptions() = runTest {
        val fake = browser()
        val mark = '\u202E'
        fake.forge.hostile =
            "body$mark\n\n~~~\ncode$mark\n~~~\n\n[visit$mark](https://example.invalid/path)"
        tap("forge-ISSUES")
        testScheduler.runCurrent()
        tap("forge-row-41")
        testScheduler.runCurrent()
        fun shown(value: String) {
            val expected = revealHidden(value).text
            compose.waitUntil(10000) {
                compose
                    .onAllNodesWithText(value, substring = true)
                    .fetchSemanticsNodes()
                    .isNotEmpty() ||
                    compose
                        .onAllNodesWithText(expected, substring = true)
                        .fetchSemanticsNodes()
                        .isNotEmpty()
            }
            compose.onAllNodesWithText(value, substring = true).assertCountEquals(0)
            compose.onAllNodesWithText(expected, substring = true).onFirst().assertExists()
        }
        shown("body$mark")
        shown("code$mark")
        shown("visit$mark")
        compose
            .onAllNodesWithText(revealHidden("visit$mark").text, substring = true)
            .onFirst()
            .performTouchInput { click(percentOffset(.05f, .5f)) }
        tag("cancel-link").performClick()
        tag("forge-detail").performScrollToNode(hasTestTag("comment-note_0"))
        shown("Comment 0 body$mark")
    }

    @Test
    fun laterSummarySurvivesIncompleteRefresh() = runTest {
        val fake = browser()
        for ((tab, method, id) in
            listOf(Triple("PULLS", "pullRequests", "42"), Triple("RUNS", "runs", "1001"))) {
            if (tab == "RUNS") {
                tap("forge-RUNS")
                testScheduler.runCurrent()
            }
            val page = fake.forge.example(method)
            val first = page.changed {
                put("items", JsonArray(emptyList()))
                put("next", "next")
            }
            fake.forge.enqueue(method, first, page, first, page)
            tap("forge-refresh")
            testScheduler.runCurrent()
            tap("forge-more")
            testScheduler.runCurrent()
            tap("forge-row-$id")
            tap("forge-refresh")
            testScheduler.runCurrent()
            compose.onNodeWithText("This item is no longer in the list.").assertDoesNotExist()
            tag("forge-title").assertExists()
            tap("back")
            tap("forge-more")
            testScheduler.runCurrent()
            tap("forge-row-$id")
            fake.forge.enqueue(
                method,
                first.changed {
                    put("next", JsonNull)
                    put("total", 0)
                },
            )
            tap("forge-refresh")
            testScheduler.runCurrent()
            compose.onNodeWithText("This item is no longer in the list.").assertExists()
            tap("back")
        }
    }

    @Test
    fun machineWithoutSessionsDoesNotOfferForge() = runTest {
        val saved = openSavedMachine()
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(
                listOf(
                    saved.copy(
                        addresses =
                            listOf(
                                io.github.wilsonwan.whaleshark.connection.Address("192.168.1.3", 22)
                            )
                    )
                )
            )
        shell.load()
        tap("open-m")
        assertNull(shell.machines.value!!.single().sessions)
        tap("menu-office")
        tag("menu-Forge").assertDoesNotExist()
    }

    private fun detailTag(name: String) {
        tag("forge-detail").performScrollToNode(hasTestTag(name))
        tap(name)
    }

    @Test
    @Config(qualifiers = "w599dp-h1000dp")
    fun pullTabsLogSearchCopyAndBack() = runTest {
        val fake = browser()
        fake.forge.logSize = 50000
        tap("forge-row-42")
        testScheduler.runCurrent()
        awaitTag("forge-start")
        detailTag("thread-thread-2")
        tag("comment-review_1").assertDoesNotExist()
        detailTag("thread-thread-2")
        tag("forge-detail").performScrollToNode(hasTestTag("comment-review_1"))
        detailTag("pull-Commits")
        tag("forge-detail").performScrollToNode(hasText("aaaaaaaa · Fix login", substring = true))
        detailTag("pull-Checks")
        detailTag("check-0")
        testScheduler.runCurrent()
        assertTrue(fake.params("forge.log").isEmpty())
        detailTag("log-2001")
        testScheduler.runCurrent()
        awaitTag("log-lines")
        tag("log-query").performTextReplacement("failed")
        tag("log-search").assertIsEnabled()
        tap("log-search")
        testScheduler.runCurrent()
        assertEquals(1, fake.params("forge.logSearch").size)
        awaitTag("log-next")
        tap("log-next")
        testScheduler.runCurrent()
        awaitTag("line-1")
        tag("line-1").assertIsFocused()
        tap("log-copy")
        val clipboard = compose.activityRule.scenario
        clipboard.onActivity { activity ->
            val text =
                activity
                    .getSystemService(android.content.ClipboardManager::class.java)
                    .primaryClip!!
                    .getItemAt(0)
                    .text
                    .toString()
            assertTrue(text.startsWith("Output 1"))
            assertFalse(text.contains("Output 200"))
        }
        RuntimeEnvironment.setQualifiers("w800dp-h1000dp")
        compose.activityRule.scenario.recreate()
        awaitTag("log-lines")
        assertEquals(2, fake.params("forge.log").size)
        tap("back")
        awaitTag("log-2001")
        tap("back")
        awaitTag("check-0")
        tap("back")
        awaitTag("forge-row-42")
    }

    @Test
    @Config(qualifiers = "w420dp-h1000dp")
    fun lazyDiffAndUnsentPullProposal() = runTest {
        val fake = browser()
        val form = shell.machines.value!!.single().sessions!!.newSession
        form.edit("mine")
        val result = fake.forge.example("fileDiff")
        val diff = result.getValue("diff").jsonObject
        val hunk = diff.getValue("hunks").jsonArray.first().jsonObject
        val line = hunk.getValue("lines").jsonArray.first().jsonObject
        val large = hunk.changed { put("lines", JsonArray(List(19999) { line })) }
        fake.forge.enqueue(
            "fileDiff",
            result.changed { put("diff", diff.changed { put("hunks", JsonArray(listOf(large))) }) },
        )
        tap("forge-row-42")
        testScheduler.runCurrent()
        detailTag("pull-Files")
        testScheduler.runCurrent()
        assertTrue(fake.params("forge.fileDiff").isEmpty())
        detailTag("file-0")
        testScheduler.runCurrent()
        awaitTag("forge-diff")
        tag("forge-diff").performScrollToIndex(19999)
        compose.onNodeWithContentDescription("19999", substring = true).assertExists()
        compose
            .onAllNodesWithContentDescription("added", substring = true)
            .fetchSemanticsNodes()
            .size
            .let { assertTrue(it in 1..100) }
        tap("back")
        awaitTag("file-0")
        detailTag("forge-start")
        testScheduler.runCurrent()
        compose.activityRule.scenario.recreate()
        awaitTag("confirm")
        tap("confirm")
        testScheduler.runCurrent()
        awaitTag("new-session-pane")
        assertTrue(form.input.draft.text.contains("~~~forge-quote"))
        assertEquals(JsonPrimitive("pullRequest"), fake.params("forge.startText").single()["kind"])
        assertTrue(fake.params("sessions.start").isEmpty())
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    @Config(qualifiers = "w500dp-h1100dp")
    fun unknownBinaryStatusDoesNotPromiseText() = runTest {
        browser()
        tap("forge-row-42")
        testScheduler.runCurrent()
        detailTag("pull-Files")
        testScheduler.runCurrent()
        tag("forge-detail").performScrollToNode(hasTestTag("file-0"))
        tag("file-0").assertTextContains("lib/a", substring = true)
        tag("file-0").assert(!hasText(" · Text", substring = true))
        tag("forge-detail").performScrollToNode(hasTestTag("file-1"))
        tag("file-1").assertTextContains("Binary", substring = true)
    }

    @Test
    @Config(qualifiers = "w500dp-h1200dp")
    fun marksPullFieldsJobNamesPathsAndLogOutput() = runTest {
        val fake = browser()
        val forge = fake.forge
        val control = "\u0001\u202E"
        val title = "pull$control"
        val branch = "branch$control"
        val jobName = "job$control"
        val path = "path\u2028\u202E"
        val output = "output\t\u202E"
        val pull = forge.example("pullRequest")
        val pr = pull.getValue("pullRequest").jsonObject
        forge.enqueue(
            "pullRequest",
            pull.changed {
                put(
                    "pullRequest",
                    pr.changed {
                        put("title", title)
                        put("head", branch)
                    },
                )
            },
        )
        val files = forge.example("changedFiles")
        val file = files.getValue("items").jsonArray.first().jsonObject
        forge.enqueue(
            "changedFiles",
            files.changed { put("items", JsonArray(listOf(file.changed { put("path", path) }))) },
        )
        val response = forge.example("run")
        val run = response.getValue("run").jsonObject
        val job = run.getValue("jobs").jsonArray.first().jsonObject
        val named = job.changed { put("name", jobName) }
        forge.enqueue(
            "run",
            response.changed { put("run", run.changed { put("jobs", JsonArray(listOf(named))) }) },
        )
        val page = forge.example("log")
        val line = page.getValue("lines").jsonArray.first().jsonObject
        forge.enqueue(
            "log",
            page.changed {
                put("lines", JsonArray(listOf(line.changed { put("text", output) })))
                put("total", 1)
            },
        )
        fun marked(tagName: String, original: String, expected: String) {
            val node = tag(tagName)
            node.assertTextContains(expected + "hidden character U+202E", substring = true)
            node.assert(!hasText(original, substring = true))
        }
        tap("forge-row-42")
        testScheduler.runCurrent()
        awaitTag("forge-start")
        marked("forge-title", title, "pull⟨U+0001⟩")
        marked("forge-title", branch, "branch⟨U+0001⟩")
        detailTag("pull-Files")
        testScheduler.runCurrent()
        tag("forge-detail").performScrollToNode(hasTestTag("file-0"))
        marked("file-0", path, "path⟨U+2028⟩")
        detailTag("pull-Checks")
        detailTag("check-0")
        testScheduler.runCurrent()
        tag("forge-detail").performScrollToNode(hasTestTag("log-2001"))
        marked("log-2001", jobName, "job⟨U+0001⟩")
        compose.onAllNodesWithText(jobName, substring = true).assertCountEquals(0)
        tap("log-2001")
        testScheduler.runCurrent()
        awaitTag("line-1")
        marked("line-1", output, "output⟨U+0009⟩")
    }
}
