package io.github.wilsonwan.whaleshark

import android.text.format.DateFormat
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.MESSAGE_KEYS
import io.github.wilsonwan.whaleshark.saved.Settings
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.time.ZoneId
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

class SessionChangesTest : ShellFixture() {
    private fun TestScope.settle() {
        compose.waitForIdle()
        testScheduler.runCurrent()
        compose.waitForIdle()
    }

    private fun TestScope.openFiles(entry: String = "session-changes") {
        tap("session-s1")
        settle()
        tap("menu-New session")
        tap(entry)
        repeat(4) { settle() }
    }

    private fun openMenu() {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("changes-page")))
            .performClick()
    }

    private fun TestScope.menu(entry: String) {
        openMenu()
        tap(entry)
        settle()
    }

    /** Waits for what is read and coloured beside the main thread. */
    private fun TestScope.awaitNode(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty()
        }
        return compose.onNode(matcher)
    }

    private fun TestScope.awaitFile(index: Int, words: String) =
        awaitNode(hasTestTag("change-$index") and hasContentDescription(words))

    private fun line(words: String) = hasContentDescription(words)

    private suspend fun TestScope.oneFile() =
        openList().also { fake ->
            val files = fake.files
            files.status = files.status(files.changed("src/cart.ts"))
            files.diffs["unstaged:src/cart.ts"] =
                files.diff("src/cart.ts", listOf("const a = 1;", "return a;"), listOf("return 0;"))
        }

    private fun TestScope.write(line: String, text: String) {
        awaitNode(line(line)).performClick()
        settle()
        tag("comment-field").performTextInput(text)
        tap("comment-add")
        settle()
    }

    private suspend fun TestScope.withCommits(): FakeMachine {
        val fake = machineWithCommits()
        openList(fake)
        openFiles()
        return fake
    }

    private suspend fun TestScope.finishTurn(fake: FakeMachine) {
        fake.change(FakeMachine.session("s1").sessionData { put("state", "working") })
        repeat(3) { settle() }
        fake.change(FakeMachine.session("s1"))
        repeat(3) { settle() }
    }

    @Test
    fun anAutomaticAdvanceRefreshesTheOpenChanges() = runTest {
        val fake = oneFile()
        openFiles()
        val before = fake.params("git.status").size
        fake.change(
            FakeMachine.project().sessionData {
                putJsonObject("gitAutoPullStatus") {
                    put("state", "updated")
                    put("branch", "trunk")
                }
            }
        )
        repeat(4) { settle() }
        assertEquals(before + 1, fake.params("git.status").size)
    }

    @Test
    fun anUnchangedFileAndADiffReopenAndSendTogether() = runTest {
        val fake = oneFile()
        fake.features += MESSAGE_KEYS
        fake.restart()
        repeat(3) { settle() }
        val files = fake.files
        files.list = { files.listing("", listOf("fee.ts")) }
        files.read = { files.page("1\n2\n3\n4\nfee\nrate", size = 16) }
        files.diffs["unstaged:src/cart.ts"] =
            files.diff("src/cart.ts", listOf("1", "2", "3", "4", "subtotal", "  **tax**", "total"))
        openFiles("session-files")
        tap("entry-0")
        repeat(3) { settle() }
        tag("file-lines").performScrollToIndex(4)
        tag("line-number-5").performSemanticsAction(SemanticsActions.OnLongClick)
        tap("line-number-6")
        tap("range-comment")
        settle()
        tag("comment-field").performTextInput("Check rates")
        tap("comment-add")
        settle()
        tap("back")
        tap("back")
        settle()
        tap("menu-New session")
        tap("session-changes")
        val list = awaitNode(hasTestTag("changes"))
        val last = line("Line 7, added: total")
        awaitFile(0, "cart.ts, Changed, in src, 7 added")
        tap("comments-list")
        tap("waiting-1")
        awaitNode(hasTestTag("comment-field")).assert(hasText("Check rates"))
        compose.onNodeWithText("Original lines unavailable", substring = true).assertDoesNotExist()
        tap("comment-cancel")
        settle()
        list.performScrollToNode(last)
        compose.onNode(last).performSemanticsAction(SemanticsActions.OnLongClick)
        val first = line("Line 5, added: subtotal")
        list.performScrollToNode(first)
        compose.onNode(first).performClick()
        compose.onNodeWithText("Lines 5–7 · 3 lines").assertExists()
        tap("range-comment")
        settle()
        tag("comment-field").performTextInput("Round")
        tap("comment-add")
        settle()
        list.performScrollToNode(hasTestTag("comment-2"))
        tag("comment-2").assertTextContains("lines 5–7")
        assertTrue(
            tag("comment-2").fetchSemanticsNode().boundsInRoot.top >=
                compose.onNode(last).fetchSemanticsNode().boundsInRoot.bottom
        )
        tap("comment-fold-2")
        tag("comment-2").assert(!hasText("Round"))
        tap("comment-fold-2")
        tap("comment-2")
        settle()
        tag("comment-field").performTextInput(" tax")
        tap("comment-add")
        settle()
        tap("back")
        settle()
        tap("back")
        settle()
        openFiles()
        awaitTag("comments-send")
        fake.failNext("sessions.send", "failed", "Try later.")
        tap("comments-send")
        repeat(3) { settle() }
        tag("comments-send").assertTextEquals("Send 2 comments").performClick()
        repeat(3) { settle() }
        val expected =
            "fee.ts, lines 5–6\n> fee\n> rate\n\nCheck rates\n\n" +
                "src/cart.ts, lines 5–7\n> subtotal\n>   **tax**\n> total\n\nRound tax"
        val sends = fake.params("sessions.send")
        assertEquals(
            listOf(expected, expected),
            sends.map { it.getValue("text").jsonPrimitive.content },
        )
        assertNotNull(sends.first()["key"])
        assertEquals(sends.first()["key"], sends.last()["key"])
        awaitNode(hasText(expected)).assertExists()
        tap("back")
        settle()
        tap("session-s1")
        awaitNode(hasText(expected)).assertExists()
    }

    @Test
    fun openingADiffCommentFromFilesDoesNotReportChangedLines() = runTest {
        oneFile()
        openFiles()
        write("Line 1, added: const a = 1;", "Check this")
        tap("back")
        settle()
        tap("menu-New session")
        tap("session-files")
        awaitNode(hasTestTag("comments-list")).performClick()
        tap("waiting-1")
        awaitNode(hasTestTag("comment-field")).assert(hasText("Check this"))
        compose.onNodeWithText("1  const a = 1;").assertExists()
        compose.onNodeWithText("Original lines unavailable", substring = true).assertDoesNotExist()
    }

    @Test
    fun losingTheFirstLineKeepsTheRangeForEditingAndUndo() = runTest {
        val files = oneFile().files
        openFiles()
        awaitNode(line("Line 1, added: const a = 1;"))
            .performSemanticsAction(SemanticsActions.OnLongClick)
        compose.onNode(line("Line 1, removed: return 0;")).performClick()
        compose.onNodeWithText("Choose lines on one side", substring = true).assertExists()
        compose.onNode(line("Line 2, added: return a;")).performClick()
        tap("range-comment")
        settle()
        tag("comment-field").performTextInput("Why?")
        tap("comment-add")
        settle()
        files.diffs["unstaged:src/cart.ts"] =
            files.diff("src/cart.ts", listOf("let a = 2;", "return a;"))
        menu("git-refresh")
        awaitNode(hasText("Original lines unavailable", substring = true))
        tap("comment-1")
        settle()
        compose.onNodeWithText("1  const a = 1;\n2  return a;").assertExists()
        tap("comment-remove")
        settle()
        tap("comment-undo")
        settle()
        tag("comment-1").assertTextContains("Why?")
    }

    @Test fun refreshingDropsCommitsThatReachedTheBase() = runTest { refreshCommits(false) }

    @Test fun refreshingDropsOlderPagesWhenTheOverlapChanged() = runTest { refreshCommits(true) }

    private suspend fun TestScope.refreshCommits(more: Boolean) {
        val fake = withCommits()
        fake.files.commits = { params ->
            if (params.getValue("offset").jsonPrimitive.int == 0)
                commitPage(more, "c" to "Latest", "b" to "Previous", "a" to "First")
            else commitPage(false, "f" to "Oldest")
        }
        menu("changes-commits")
        awaitNode(hasText("First"))
        if (more) {
            awaitNode(hasTestTag("more-commits")).performClick()
            awaitNode(hasText("Oldest"))
        }
        fake.files.commits = {
            if (more) commitPage(true, "c" to "Latest", "d" to "Other", "e" to "Earlier")
            else commitPage(false, "c" to "Latest")
        }
        finishTurn(fake)
        compose.onNodeWithText("Latest").assertExists()
        compose.onNodeWithText("Previous").assertDoesNotExist()
        compose.onNodeWithText("First").assertDoesNotExist()
        compose.onNodeWithText("Oldest").assertDoesNotExist()
    }

    @Test
    fun aRecreatedFileShowsBothSidesOnce() = runTest {
        val fake = openList()
        val files = fake.files
        files.status =
            files.status(
                files.changed("a", staged = "deleted", unstaged = null),
                files.untracked("a"),
            )
        files.diffs["staged:a"] = files.diff("a", emptyList(), listOf("before"))
        files.diffs["unstaged:a"] = files.diff("a", listOf("after"))
        openFiles()
        awaitFile(0, "a, Changed, 1 added, 1 removed")
        awaitNode(line("Line 1, removed: before")).assertIsDisplayed()
        awaitNode(line("Line 1, added: after")).assertIsDisplayed()
        tag("change-1").assertDoesNotExist()
        assertEquals(2, fake.params("git.diff").size)
        write("Line 1, removed: before", "Keep this?")
        tag("comment-1").assertTextContains("Keep this?")
    }

    @Test
    fun aStagedCopyRequestsOnlyItsDestination() = runTest {
        val fake = openList()
        val files = fake.files
        val copy =
            JsonObject(
                files.changed("b", staged = "copied", unstaged = null) +
                    ("oldPath" to JsonPrimitive("a"))
            )
        files.status = files.status(copy)
        files.diffs["staged:b"] = files.diff("b", listOf("original"))
        openFiles()
        awaitNode(hasTestTag("change-0"))
        val request = fake.params("git.diff").single()
        assertEquals(JsonPrimitive("b"), request["path"])
        assertFalse("oldPath" in request)
    }

    @Test
    fun showMoreWaitsForTheCommitListToRefresh() = runTest {
        val fake = withCommits()
        menu("changes-commits")
        awaitNode(hasTestTag("more-commits"))
        val reply = fake.hold("git.commits")
        finishTurn(fake)
        tag("more-commits").assertDoesNotExist()
        reply.complete(Unit)
        awaitNode(hasTestTag("more-commits"))
    }

    @Test
    fun aFinishedTurnRefreshesTheListButNotAnOpenCommit() = runTest {
        val fake = withCommits()
        menu("changes-commits")
        awaitNode(hasTestTag("more-commits")).performClick()
        awaitNode(hasText("Previous"))
        fake.files.commits = { params ->
            if (params.getValue("offset").jsonPrimitive.int == 0)
                commitPage(true, "e" to "Extra", "b" to "Latest")
            else commitPage(false, "a" to "Previous")
        }
        finishTurn(fake)
        awaitNode(hasText("Extra"))
        compose.onNodeWithText("Previous").assertExists()
        tag("more-commits").assertDoesNotExist()
        var first = commitPage(true, "c" to "Changed")
        fake.files.commits = { params ->
            if (params.getValue("offset").jsonPrimitive.int == 0) first
            else commitPage(false, "b" to "Older")
        }
        finishTurn(fake)
        awaitNode(hasText("Changed"))
        compose.onNodeWithText("Previous").assertDoesNotExist()
        tag("more-commits").performClick()
        awaitNode(hasText("Older"))
        compose.onNodeWithText("Changed").performClick()
        awaitNode(line("Line 1, added: saved"))
        val calls = fake.params("git.commits").size
        first = commitPage(true, "f" to "Fresh", "c" to "Changed")
        finishTurn(fake)
        assertEquals(calls, fake.params("git.commits").size)
        compose.onNode(line("Line 1, added: saved")).assertExists()
        systemBack()
        awaitNode(hasText("Fresh"))
        compose.onNodeWithText("Older").assertExists()
    }

    @Test
    fun returningToTheCommitListShowsAFailedCommentSave() = runTest {
        val phone = CommentStorage(app)
        commentStore = KeptComments(backgroundScope, phone, StandardTestDispatcher(testScheduler))
        withCommits()
        menu("changes-commits")
        awaitNode(hasText("Latest")).performClick()
        awaitNode(line("Line 1, added: saved")).performClick()
        settle()
        phone.full = true
        tag("comment-field").performTextInput("Check this.")
        systemBack()
        settle()
        compose.onNodeWithText("Latest").assertExists()
        compose.onNodeWithText("Could not save comment changes on this device.").assertExists()
        phone.full = false
        tap("comments-retry")
        settle()
        tag("comments-retry").assertDoesNotExist()
        val reopened = KeptComments(backgroundScope, app).also { it.load() }
        assertEquals("Check this.", reopened.on("m", "s1").single().text)
    }

    @Test
    fun refreshingRechecksTheSecondPageWhenTheFirstStillMatches() = runTest {
        val fake = withCommits()
        var merged = false
        fake.files.commits = { params ->
            when {
                params.getValue("offset").jsonPrimitive.int == 0 ->
                    commitPage(true, "d" to "Latest", "c" to "Second")
                merged -> commitPage(false, "b" to "Third")
                else -> commitPage(false, "b" to "Third", "a" to "Merged")
            }
        }
        menu("changes-commits")
        awaitNode(hasTestTag("more-commits")).performClick()
        awaitNode(hasText("Merged"))
        merged = true
        finishTurn(fake)
        compose.onNodeWithText("Third").assertExists()
        compose.onNodeWithText("Merged").assertDoesNotExist()
        tag("more-commits").assertDoesNotExist()
    }

    @Test
    fun aWorkingTreeCommentStaysAvailableInACommitAndWhileRereading() = runTest {
        val fake = withCommits()
        write("Line 1, added: working", "Check this")
        fun checkComment() {
            awaitNode(hasTestTag("comments-list")).performClick()
            tap("waiting-1")
            awaitNode(hasTestTag("comment-field")).assert(hasText("Check this"))
            compose.onNodeWithText("1  working").assertExists()
            compose
                .onNodeWithText("Original lines unavailable", substring = true)
                .assertDoesNotExist()
            tap("comment-cancel")
            settle()
        }
        menu("changes-commits")
        awaitNode(hasText("Latest")).performClick()
        awaitNode(line("Line 1, added: saved"))
        compose.onNodeWithText("Original lines unavailable", substring = true).assertDoesNotExist()
        checkComment()
        val reply = fake.hold("git.diff")
        menu("changes-working")
        compose.onNode(line("Line 1, added: working")).assertDoesNotExist()
        checkComment()
        reply.complete(Unit)
        awaitNode(hasTestTag("comment-1")).assertTextContains("Check this")
    }

    @Test
    fun leavingACommitSavesTheOpenComment() = runTest {
        withCommits()
        menu("changes-commits")
        awaitNode(hasText("Latest")).performClick()
        awaitNode(line("Line 1, added: saved")).performClick()
        settle()
        tag("comment-field").performTextInput("Check this.")
        menu("changes-working")
        awaitNode(line("Line 1, added: working"))
        tag("comments-send").assertTextEquals("Send 1 comment")
        tag("comment-1").assertTextContains("Check this.")
    }

    @Test
    fun aFinishedTurnKeepsTheBaseFileFoldedWhileRefreshingItsLines() = runTest {
        val fake = machineWithCommits()
        fake.features += "git-branch-review"
        fake.files.diffs["base:docs/note"] = fake.files.diff("docs/note", listOf("before"))
        openList(fake)
        openFiles()
        menu("changes-base")
        awaitFile(0, "note, Changed, in docs, 1 added").performClick()
        folds(0, true)

        val calls = fake.params("git.baseFiles").size
        val reply = fake.hold("git.baseFiles")
        fake.files.diffs["base:docs/note"] = fake.files.diff("docs/note", listOf("after", "next"))
        finishTurn(fake)
        assertEquals(calls + 1, fake.params("git.baseFiles").size)
        folds(0, true).assert(hasContentDescription("note, Changed, in docs, 1 added"))

        reply.complete(Unit)
        awaitFile(0, "note, Changed, in docs, 2 added")
        folds(0, true).performClick()
        awaitNode(line("Line 1, added: after")).assertExists()
    }

    @Test
    fun comparisonJumpsToTheEighthFileAndKeepsItsBaseAndCommitPages() = runTest {
        val fake = machineWithCommits()
        fake.features += "git-branch-review"
        fake.files.commits = { params ->
            val first = params.getValue("offset").jsonPrimitive.int == 0
            val page =
                if (first) commitPage(true, "b" to "Latest")
                else commitPage(false, "a" to "Previous")
            buildJsonObject {
                for ((key, value) in page) put(key, value)
                put("base", "stable")
                put("scope", "branch")
            }
        }
        val paths = (1..10).map { "docs/part-$it" }
        for (path in paths) fake.files.diffs["base:$path"] =
            fake.files.diff(path, listOf("Body $path"))
        fake.answers("git.branches") {
            buildJsonObject {
                putJsonArray("branches") {
                    addJsonObject {
                        put("name", "stable")
                        put("remote", JsonNull)
                        put("inUse", true)
                    }
                    addJsonObject {
                        put("name", "stable")
                        put("remote", "origin")
                        put("inUse", false)
                    }
                }
            }
        }
        fake.answers("git.baseFiles") { params ->
            val commit = params["commit"]
            buildJsonObject {
                put(
                    "base",
                    commit
                        ?: JsonPrimitive(
                            if (params["comparison"] is JsonObject) "stable" else "main"
                        ),
                )
                if (commit != null)
                    putJsonObject("details") {
                        put("message", "Previous\n\nA second paragraph")
                        put("author", "Ada")
                        put("authoredAt", 1700000000000L)
                    }
                putJsonArray("files") {
                    for (path in if (commit != null) listOf("docs/note") else paths) addJsonObject {
                        put("path", path)
                        put("change", "modified")
                    }
                }
                put("more", false)
            }
        }
        openList(fake)
        openFiles()
        menu("changes-base")
        awaitNode(hasText("Base · Automatic · main"))
        assertEquals(JsonPrimitive("auto"), fake.params("git.baseFiles").last()["comparison"])
        tap("review-base")
        awaitNode(hasTestTag("review-search")).performTextInput("sta")
        awaitNode(hasTestTag("review-origin/stable"))
        tag("review-stable").performClick()
        awaitNode(hasText("Base · stable"))
        val choice = buildJsonObject {
            put("name", "stable")
            put("remote", JsonNull)
        }
        assertEquals(JsonPrimitive(true), fake.params("git.branches").last()["forComparison"])
        assertEquals(choice, fake.params("git.baseFiles").last()["comparison"])
        awaitFile(0, "part-1, Changed, in docs, 1 added")
        assertEquals(choice, fake.params("git.diff").last()["comparison"])
        assertEquals(JsonPrimitive("base"), fake.params("git.diff").last()["side"])
        tag("git-next").assertDoesNotExist()
        menu("fold-all")
        tap("jump-to-file")
        awaitNode(hasTestTag("jump-7")).performClick()
        awaitNode(line("Line 1, added: Body docs/part-8")).assertIsDisplayed()
        tag("jump-7").assertDoesNotExist()
        tag("change-7").assertIsDisplayed()
        menu("changes-commits")
        awaitNode(hasText("Commits outside stable"))
        awaitNode(hasTestTag("more-commits")).performClick()
        awaitNode(hasText("Previous")).performClick()
        awaitNode(hasText("Previous\n\nA second paragraph"))
        awaitNode(line("Line 1, added: saved"))
        assertEquals(choice, fake.params("git.commits").last()["comparison"])
        assertEquals(JsonPrimitive(true), fake.params("git.baseFiles").last()["details"])
        assertFalse("comparison" in fake.params("git.baseFiles").last())
        tag("git-next").assertDoesNotExist()
        val pages = fake.params("git.commits").size
        systemBack()
        awaitNode(hasText("Previous"))
        assertEquals(pages, fake.params("git.commits").size)
        tag("more-commits").assertDoesNotExist()
    }

    @Test
    fun savedTurnsIncludeCommandsAndStaySeparateFromTheWorkingTree() = runTest {
        val fake = machineWithCommits()
        fake.features = fake.features + "git-turn-changes"
        val paths = listOf("src/command.ts", "src/open.ts", "src/saved.ts")
        fake.files.turns = { params ->
            val selected = params["turn"]?.jsonPrimitive?.int ?: 5
            buildJsonObject {
                putJsonArray("turns") {
                    for (number in 3 downTo 1) addJsonObject {
                        put("turn", number * 2 - 1)
                        put("number", number)
                        put("at", 1700000000000L + number)
                    }
                }
                put("selected", selected)
                put("state", if (selected == 1) "unavailable" else "ready")
                put("more", false)
                putJsonArray("files") {
                    if (selected == 3)
                        for (path in paths) addJsonObject {
                            put("path", path)
                            put("change", "added")
                            put("uncertain", true)
                        }
                }
            }
        }
        fake.files.turnDiff = { params ->
            val path = params.getValue("path").jsonPrimitive.content
            val lines = if (path == paths.first()) 60 else 1
            fake.files.diff(path, List(lines) { "command $it" })
        }
        openList(fake)
        openFiles()
        menu("changes-last")
        awaitNode(hasText("No files changed during this turn."))
        menu("changes-turns")
        awaitNode(hasTestTag("turn-3")).performClick()
        awaitNode(hasText("Someone else may have changed files marked uncertain during this turn."))
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            fake.params("git.turnDiff").size == 3
        }
        val calls = fake.params("git.turnDiff")
        assertEquals(paths, calls.map { it.getValue("path").jsonPrimitive.content }.sorted())
        assertTrue(calls.all { it.getValue("turn").jsonPrimitive.int == 3 })
        awaitNode(hasText("+62"))
        tag("git-message").assertDoesNotExist()
        finishTurn(fake)
        assertEquals(3, fake.params("git.turnDiff").size)
        systemBack()
        awaitNode(hasTestTag("turn-1")).performClick()
        awaitNode(hasText("This comparison was not saved or is no longer available."))
    }

    @Test
    fun commitsAreReadOnlyAndPageOnTheSessionComputer() = runTest {
        val fake = withCommits()
        val id = "a".repeat(40)
        awaitNode(hasTestTag("git-next"))
        menu("changes-commits")
        awaitNode(hasText("Latest"))
        val time = TimeWords(ZoneId.systemDefault(), DateFormat.is24HourFormat(compose.activity))
        val at = 1700000000000L
        compose
            .onNodeWithText("bbbbbbbb · ${ago(at, System.currentTimeMillis())}")
            .assert(hasContentDescription("bbbbbbbb · ${time.dated(at)}"))
        tag("git-next").assertDoesNotExist()
        tap("more-commits")
        awaitNode(hasText("Previous")).performClick()
        awaitNode(line("Line 1, added: saved"))
        assertEquals(id, fake.params("git.diff").last().getValue("commit").jsonPrimitive.content)
        assertFalse("details" in fake.params("git.baseFiles").last())
        assertFalse("comparison" in fake.params("git.commits").last())
        assertEquals(
            id,
            fake.params("git.baseFiles").last().getValue("commit").jsonPrimitive.content,
        )
        tag("git-next").assertDoesNotExist()
        tag("git-message").assertDoesNotExist()
        openMenu()
        tag("changes-last").assertDoesNotExist()
        tag("changes-turns").assertDoesNotExist()
        tag("git-push").assertDoesNotExist()
        tag("git-fetch").assertDoesNotExist()
        tap("changes-working")
        settle()
        awaitNode(hasTestTag("git-next"))
        tag("git-message").assertExists()
        openMenu()
        tag("git-push").assertExists()
        tag("git-fetch").assertExists()
    }

    @Test
    fun theSameFileCanBeSeenSeparatelyInTwoCommits() = runTest {
        withCommits()
        menu("changes-commits")
        awaitNode(hasTestTag("more-commits")).performClick()
        for (title in listOf("Previous", "Latest")) {
            awaitNode(hasText(title)).performClick()
            awaitNode(hasTestTag("seen-0")).assertIsOff().performClick()
            settle()
            tag("seen-0").assertIsOn()
            menu("changes-commits")
        }
        awaitNode(hasText("Previous")).performClick()
        awaitNode(hasTestTag("seen-0")).assertIsOn()
    }

    @Test
    fun noCommitChoiceOnAnOlderServer() = runTest {
        oneFile()
        openFiles()
        openMenu()
        tag("changes-commits").assertDoesNotExist()
    }

    @Test
    fun allFilesAreOnOnePageWithTheirLines() = runTest {
        val fake = openList()
        val files = fake.files
        files.status =
            files.status(
                files.changed("docs/note"),
                files.untracked("new.txt"),
                files.changed("changes", staged = "modified"),
            )
        files.diffs["unstaged:docs/note"] =
            files.diff("docs/note", listOf("new", "two"), listOf("old"))
        files.diffs["unstaged:new.txt"] = files.diff("new.txt", listOf("x"))
        files.diffs["staged:changes"] = files.diff("changes", listOf("a"), listOf("b"))
        files.diffs["unstaged:changes"] = files.diff("changes", listOf("c"))
        openFiles()
        awaitFile(0, "note, Changed, in docs, 2 added, 1 removed")
        compose.onNodeWithText("3 files changed").assertExists()
        awaitNode(hasContentDescription("5 added, 2 removed"))
        compose.onNode(line("Line 1, removed: old")).assertExists()
        compose.onNode(line("Line 2, added: two")).assertExists()
        tag("changes").performScrollToNode(line("Line 1, added: x"))
        awaitFile(1, "new.txt, New, 1 added")
        compose.onNodeWithText("+1", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("−0", useUnmergedTree = true).assertDoesNotExist()
        tag("changes").performScrollToNode(hasText("Not staged"))
        tag("changes").performScrollToNode(line("Line 1, added: c"))
        assertEquals(1, fake.params("git.status").size)
    }

    @Test
    fun aFileFoldsAndAllDo() = runTest {
        oneFile()
        openFiles()
        awaitNode(line("Line 1, added: const a = 1;"))
        val folded = { state: String ->
            SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, state)
        }
        tag("change-0").assert(folded("Unfolded")).performClick()
        tag("change-0").assert(folded("Folded"))
        compose.onNode(line("Line 1, added: const a = 1;")).assertDoesNotExist()
        menu("fold-all")
        compose.onNode(line("Line 1, added: const a = 1;")).assertExists()
        menu("fold-all")
        tag("change-0").assert(folded("Folded"))
    }

    private fun folds(index: Int, folded: Boolean) =
        tag("change-$index")
            .assert(
                SemanticsMatcher.expectValue(
                    SemanticsProperties.StateDescription,
                    if (folded) "Folded" else "Unfolded",
                )
            )

    private fun starts(start: String) {
        compose.runOnIdle { app.shared[Settings.changesStart] = start }
        compose.waitForIdle()
    }

    private suspend fun TestScope.openStarts(start: String, lines: Int = 1000) {
        compose.runOnIdle { app.shared[Settings.changesStart] = start }
        val files = openList().files
        files.status = files.status(files.changed("small"), files.changed("large"))
        files.diffs["unstaged:small"] = files.diff("small", listOf("new"), listOf("old"))
        files.diffs["unstaged:large"] = files.diff("large", List(lines) { "line $it" })
        openFiles()
        awaitFile(0, "small, Changed, 1 added, 1 removed")
        if (start == "folded") awaitFile(1, "large, Changed, ${"%,d".format(lines)} added")
    }

    @Test
    fun onItsOwnAFileUpTo1000LinesStartsOpen() = runTest {
        openStarts("auto")
        folds(0, false)
        tag("changes").performScrollToNode(hasTestTag("change-1"))
        folds(1, false)
    }

    @Test
    fun onItsOwnAFileAbove1000LinesStartsFolded() = runTest {
        openStarts("auto", 1001)
        folds(0, false)
        tag("changes").performScrollToNode(hasTestTag("change-1"))
        folds(1, true)
    }

    @Test
    fun withOpenAlsoALongFileStartsOpen() = runTest {
        openStarts("open", 1001)
        folds(0, false)
        tag("changes").performScrollToNode(hasTestTag("change-1"))
        folds(1, false)
    }

    @Test
    fun withFoldedEveryFileStartsFoldedAndShowsItsCounts() = runTest {
        openStarts("folded", 3)
        folds(0, true)
        folds(1, true)
        tag("seen-0").performClick().assertIsOn()
        folds(0, true)
        starts("open")
        folds(0, true)
        folds(1, false)
    }

    @Test
    fun aFileFoldedByHandStaysWhenTheSettingChanges() = runTest {
        openStarts("folded", 3)
        tag("change-0").performClick()
        folds(0, false)
        starts("open")
        folds(1, false)
        tag("change-0").performClick()
        starts("folded")
        starts("open")
        folds(0, true)
        menu("fold-all")
        starts("open")
        folds(0, true)
        folds(1, true)
    }

    @Test
    fun theFilesOfACommitStartAsChosenToo() = runTest {
        compose.runOnIdle { app.shared[Settings.changesStart] = "folded" }
        withCommits()
        menu("changes-commits")
        awaitNode(hasText("Latest")).performClick()
        awaitFile(0, "note, Changed, in docs, 1 added")
        folds(0, true)
        starts("auto")
        folds(0, false)
    }

    private suspend fun TestScope.startSavingComments() {
        oneFile()
        openFiles()
        write("Line 2, added: return a;", "Name it.")
        openMenu()
        tap("comments-add")
        compose.waitForIdle()
    }

    @Test
    fun savingCommentsDoesNotLeaveTheConversationAfterBack() = runTest {
        startSavingComments()
        systemBack()
        awaitTag("conversation")
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            app.drafts[DraftKey("m", "s1")].excerpts.isNotEmpty()
        }
        settle()
        tag("conversation").assertExists()
        compose.onNodeWithContentDescription("From 1 comment: ", substring = true).assertExists()
    }

    @Test
    fun lineDictationLeavesTheMessageAloneAndWaitsForWordsBeforeSaving() = runTest {
        shadowOf(app).grantPermissions(android.Manifest.permission.RECORD_AUDIO)
        val fake = oneFile()
        fake.drop()
        fake.features = fake.features + "dictation"
        fake.connect()
        settle()
        val sessions = checkNotNull(shell.machines.value!!.single().sessions)
        sessions.microphone = TestMicrophone()
        val key = DraftKey(sessions.machineId, "s1")
        sessions.drafts[key] = Draft("Separate")
        openFiles()
        awaitNode(line("Line 2, added: return a;")).performClick()
        settle()
        val field = tag("comment-field")
        field.performTextInput("Check")
        field.pressDictate()
        settle()
        fake.piece("later")
        settle()
        field.assertTextContains("Check later").performKeyInput { pressKey(Key.Escape) }
        settle()
        field.assertTextContains("Check")
        field.pressDictate()
        settle()
        tap("comment-add")
        settle()
        field.performTextInput(" this")
        fake.piece("line")
        fake.ended()
        settle()
        tag("comment-1").assertTextContains("Check this line").performClick()
        settle()
        field.pressDictate()
        settle()
        tap("comment-add")
        settle()
        fake.piece("again")
        fake.ended()
        settle()
        tag("comment-1").assertTextContains("Check this line again")
        tag("comments-send").assertTextEquals("Send 1 comment")
        assertEquals("Separate", sessions.drafts[key].text)
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun waitingCommentsCannotBeEditedDuringSend() = runTest {
        val fake = oneFile()
        openFiles()
        write("Line 2, added: return a;", "Ready")
        val reply = fake.hold("sessions.send")
        tap("comments-send")
        settle()
        tag("comments-send").assertTextEquals("Sending…")
        tag("comment-1").assertIsNotEnabled()
        reply.complete(Unit)
        awaitNode(hasTestTag("conversation")).assertExists()
    }

    @Test
    fun anOpenDraftBlocksAddingCommentsToAMessage() = runTest {
        oneFile()
        openFiles()
        write("Line 2, added: return a;", "Ready")
        awaitNode(line("Line 1, removed: return 0;")).performClick()
        settle()
        tag("comment-field").performTextInput("Draft")
        openMenu()
        tag("comments-add").assertIsNotEnabled()
    }

    @Test
    fun savingCommentsShowsSavingAndDisablesBothActions() = runTest {
        startSavingComments()
        tag("comments-send").assertTextEquals("Saving…").assertIsNotEnabled()
        tag("comment-1").assertIsNotEnabled()
        openMenu()
        tag("comments-add").assertIsNotEnabled()
    }

    @Test
    fun commentsCanGoIntoTheMessageBox() = runTest {
        val fake = oneFile()
        openFiles()
        write("Line 2, added: return a;", "Name it.")
        val file =
            app.noBackupFilesDir.resolve("drafts").resolve(draftFileName(DraftKey("m", "s1")))
        assertTrue(file.mkdirs())
        menu("comments-add")
        tag("changes-page").assertExists()
        awaitNode(hasText("Could not save the message on this device.")).assertIsDisplayed()
        tag("comments-send").assertTextEquals("Send 1 comment")
        assertTrue(file.delete())
        menu("comments-add")
        awaitNode(hasContentDescription("From 1 comment: ", substring = true)).assertExists()
        tag("changes-page").assertDoesNotExist()
        assertTrue(fake.params("sessions.send").isEmpty())
    }

    @Test
    fun aTransferredRangeCanBeSentWithoutTyping() = runTest {
        val fake = oneFile()
        openFiles()
        awaitNode(line("Line 1, added: const a = 1;"))
            .performSemanticsAction(SemanticsActions.OnLongClick)
        compose.onNode(line("Line 2, added: return a;")).performClick()
        tap("range-comment")
        settle()
        tag("comment-field").performTextInput("Use a name")
        tap("comment-add")
        settle()
        tap("waiting-add")
        awaitNode(hasContentDescription("From 1 comment: ", substring = true))
        tag("send").assertIsEnabled().performClick()
        repeat(4) { settle() }
        val sent = fake.params("sessions.send").single().getValue("text").jsonPrimitive.content
        assertEquals("src/cart.ts, lines 1–2\n> const a = 1;\n> return a;\n\nUse a name", sent)
    }

    @Test
    fun aCommentThatIsChangedGoesOnAtItsEnd() = runTest {
        oneFile()
        openFiles()
        write("Line 2, added: return a;", "Name it")
        tap("comment-1")
        settle()
        tag("comment-field").performTextInput(" better")
        tag("comment-field").assert(hasText("Name it better"))
    }

    @Test
    fun retryingCommentsAfterALostReplyDoesNotQueueAnotherCopy() = runTest {
        sendAfterLostReply(queued = 0) {}
    }

    @Test
    fun replacingACommentAfterReopeningSendsANewMessage() = runTest {
        sendAfterLostReply(queued = 1) {
            val last = waiting.last()
            remove(last)
            start(last.path, last.place)
            open!!.text = last.text
        }
    }

    @Test
    fun undoAfterReopeningRestoresTheOrderWithoutTheOldKey() = runTest {
        sendAfterLostReply(queued = 1) {
            remove(waiting.first())
            undo()
        }
    }

    private suspend fun TestScope.sendAfterLostReply(
        queued: Int,
        change: ReviewComments.() -> Unit,
    ) {
        val worker = StandardTestDispatcher(testScheduler)
        val phone = CommentStorage(app)
        commentStore = KeptComments(backgroundScope, phone, worker)
        val fake = oneFile()
        fake.features += MESSAGE_KEYS
        fake.setQueue("s1", emptyList())
        fake.restart()
        repeat(3) { settle() }
        openFiles()
        write("Line 1, added: const a = 1;", "Name it")
        write("Line 1, removed: return 0;", "Why?")
        phone.full = true
        tap("comments-send")
        repeat(3) { settle() }
        assertTrue(fake.params("sessions.send").isEmpty())
        phone.full = false
        val reply = fake.hold("sessions.send")
        tap("comments-send")
        repeat(3) { settle() }
        fake.drop()
        repeat(3) { settle() }
        reply.complete(Unit)
        fake.connect()
        repeat(3) { settle() }
        val reopened = KeptComments(backgroundScope, app, worker).also { it.load() }
        val machine =
            MachineSessions(
                fake,
                "m",
                backgroundScope,
                MutableStateFlow(null),
                worker,
                comments = reopened,
            )
        repeat(3) { settle() }
        val comments = ReviewComments(machine, "s1", null)
        comments.change()
        comments.send(waitForEnd = false) {}
        repeat(3) { settle() }
        val sends = fake.params("sessions.send")
        assertEquals(2, sends.size)
        assertEquals(sends.first().getValue("text"), sends.last().getValue("text"))
        assertEquals(queued, fake.waiting("s1").size)
        assertTrue(comments.waiting.isEmpty())
        val sent = KeptComments(backgroundScope, app, worker).also { it.load() }
        assertTrue(sent.on("m", "s1").isEmpty())
    }

    @Test
    fun commentsWaitAndGoToTheSessionTogether() = runTest {
        val fake = oneFile()
        openFiles()
        write("Line 2, added: return a;", "Name it.")
        tag("comments-send").assertTextEquals("Send 1 comment")
        tag("git-next").assertDoesNotExist()
        write("Line 1, removed: return 0;", "Why?")
        assertTrue(fake.params("sessions.send").isEmpty())
        tag("comment-1").assertTextContains("Name it.").performClick()
        settle()
        tag("comments-send").assertDoesNotExist()
        tag("comment-field").performTextReplacement("Name it better.")
        tap("comment-add")
        settle()

        fake.failNext("sessions.send", "failed", "The disk is full.")
        tap("comments-send")
        repeat(3) { settle() }
        compose.onNodeWithText("The disk is full.").assertExists()
        tag("comments-send").assertTextEquals("Send 2 comments").performClick()
        repeat(3) { settle() }
        assertEquals(
            "src/cart.ts, removed line 1\n> return 0;\n\nWhy?\n\n" +
                "src/cart.ts, line 2\n> return a;\n\nName it better.",
            fake.params("sessions.send").last().getValue("text").jsonPrimitive.content,
        )
        awaitTag("conversation")
        tag("changes-page").assertDoesNotExist()
        tap("menu-New session")
        tap("session-changes")
        settle()
        tag("comments-send").assertDoesNotExist()
        tag("git-next").assertExists()
    }

    @Test
    fun aRemovedCommentComesBackWithUndo() = runTest {
        oneFile()
        openFiles()
        write("Line 2, added: return a;", "Name it.")
        tap("comment-1")
        settle()
        tap("comment-remove")
        settle()
        tag("comments-send").assertDoesNotExist()
        tap("comment-undo")
        settle()
        tag("comments-send").assertExists()
        tag("comment-1").assertTextContains("Name it.")
    }

    @Test
    fun aQueuedCommentStaysVisibleWhenTheDiffFails() = runTest {
        val fake = oneFile()
        openFiles()
        write("Line 2, added: return a;", "Name it.")
        fun recover(start: () -> Unit) {
            fake.failNext("git.diff", "failed", "Git is busy.")
            menu("git-refresh")
            awaitNode(hasTestTag("change-retry"))
            compose.onNode(line("Line 2, added: return a;")).assertExists()
            tag("change-0")
                .assert(hasContentDescription("cart.ts, Changed, in src, 2 added, 1 removed"))
            tag("seen-0").assertDoesNotExist()
            tag("comments-send").assertTextEquals("Send 1 comment")
            tag("comment-1")
                .assertTextContains("Name it.")
                .assertTextContains("src/cart.ts, line 2")
            val reads = fake.params("git.diff").size
            val reply = fake.hold("git.diff")
            start()
            repeat(3) { settle() }
            assertEquals(reads + 1, fake.params("git.diff").size)
            tag("comment-1").assertTextContains("Name it.")
            reply.complete(Unit)
            awaitNode(hasTestTag("seen-0"))
            tag("change-retry").assertDoesNotExist()
            tag("comment-1").assertTextContains("Name it.")
        }
        recover { tap("change-retry") }
        recover { menu("git-refresh") }
    }

    @Test
    fun aCommentStaysWhenItsLineOrItsFileIsGone() = runTest {
        val fake = oneFile()
        val files = fake.files
        openFiles()
        write("Line 2, added: return a;", "Name it.")
        files.diffs["unstaged:src/cart.ts"] = files.diff("src/cart.ts", listOf("const a = 1;"))
        menu("git-refresh")
        awaitFile(0, "cart.ts, Changed, in src, 1 added")
        tag("comment-1").assertTextContains("src/cart.ts, line 2")
        files.status = files.status(files.changed("other"))
        menu("git-refresh")
        tag("comment-1").assertTextContains("src/cart.ts, line 2")
        tag("comments-send").assertExists()
    }

    @Test
    fun aDraftCanBeCancelledAfterItsFileDisappears() = runTest {
        val files = oneFile().files
        openFiles()
        write("Line 2, added: return a;", "Ready")
        awaitNode(line("Line 1, removed: return 0;")).performClick()
        settle()
        tag("comment-field").performTextInput("Draft")
        files.status = files.status()
        menu("git-refresh")
        awaitNode(hasText("No changes"))
        tag("comment-field").assert(hasText("Draft"))
        tap("comment-cancel")
        settle()
        tag("comments-send").assertTextEquals("Send 1 comment").assertIsEnabled()
    }

    @Test
    fun aConflictReplacesTheOldLinesCountsAndSeenControl() = runTest {
        val files = oneFile().files
        openFiles()
        write("Line 2, added: return a;", "Keep this")
        awaitTag("seen-0")
        files.status = files.status(files.conflicted("src/cart.ts"), operation = "merge")
        menu("git-refresh")
        repeat(4) { settle() }
        tag("change-0").assertContentDescriptionEquals("cart.ts, Conflict, in src")
        compose.onNode(line("Line 2, added: return a;")).assertDoesNotExist()
        tag("seen-0").assertDoesNotExist()
        tag("comment-1").assertTextContains("src/cart.ts, line 2")
    }

    @Test
    fun aSeenFileStaysFoldedUntilItChanges() = runTest {
        val files = oneFile().files
        openFiles()
        awaitNode(line("Line 1, added: const a = 1;"))
        awaitTag("seen-0")
        tag("seen-0").assertContentDescriptionEquals("Seen, cart.ts").assertIsOff().performClick()
        settle()
        tag("seen-0").assertIsOn()
        compose.onNode(line("Line 1, added: const a = 1;")).assertDoesNotExist()
        menu("git-refresh")
        repeat(4) { settle() }
        tag("seen-0").assertIsOn()

        files.diffs["unstaged:src/cart.ts"] = files.diff("src/cart.ts", listOf("const a = 2;"))
        menu("git-refresh")
        awaitNode(line("Line 1, added: const a = 2;"))
        tag("seen-0").assertIsOff()
    }

    @Test
    fun aFailedRefreshOffersRetryForASeenFile() = runTest {
        val fake = oneFile()
        val files = fake.files
        openFiles()
        awaitNode(hasTestTag("seen-0")).performClick()
        settle()
        tag("seen-0").assertIsOn()

        files.status = files.status(files.changed("src/cart.ts"), branch = "topic")
        fun retry(): SemanticsNodeInteraction {
            fake.failNext("git.diff", "failed", "Git is busy.")
            menu("git-refresh")
            awaitNode(hasTestTag("change-retry"))
            tag("seen-0").assertDoesNotExist()
            tap("change-retry")
            return awaitNode(hasTestTag("seen-0"))
        }
        retry().assertIsOn()
        files.diffs["unstaged:src/cart.ts"] = files.diff("src/cart.ts", listOf("const a = 2;"))
        retry().assertIsOff()
        awaitNode(line("Line 1, added: const a = 2;"))
    }

    @Test
    fun aSeenFileCanBeOpenedAndTakenBack() = runTest {
        oneFile()
        openFiles()
        awaitNode(line("Line 1, added: const a = 1;"))
        awaitTag("seen-0")
        tap("seen-0")
        settle()
        tap("change-0")
        settle()
        compose.onNode(line("Line 1, added: const a = 1;")).assertExists()
        tag("seen-0").assertIsOn().performClick()
        settle()
        tag("seen-0").assertIsOff()
        compose.onNode(line("Line 1, added: const a = 1;")).assertExists()
    }

    @Test
    fun aFileWithNoLinesToShowCannotBeMarked() = runTest {
        val files = openList().files
        files.status = files.status(files.changed("image.png"))
        files.diffs["unstaged:image.png"] = buildJsonObject {
            putJsonObject("diff") {
                put("change", "modified")
                put("path", "image.png")
                put("binary", true)
                put("linesOmitted", 0)
            }
            put("shown", "binary")
            put("added", JsonNull)
            put("removed", JsonNull)
        }
        openFiles()
        awaitFile(0, "image.png, Changed")
        repeat(4) { settle() }
        tag("seen-0").assertDoesNotExist()
    }

    @Test
    fun aFileThatCannotBeReadSaysWhyAndIsReadAgain() = runTest {
        val fake = oneFile()
        fake.failNext("git.diff", "failed", "Git is busy.")
        openFiles()
        awaitNode(hasText("Git is busy."))
        tap("change-0")
        tap("change-retry")
        tap("change-0")
        awaitFile(0, "cart.ts, Changed, in src, 2 added, 1 removed")
        compose.onNodeWithText("Git is busy.").assertDoesNotExist()
    }

    @Test
    fun ofManyFilesOnlyTheShownOnesAreRead() = runTest {
        val fake = openList()
        val files = fake.files
        val paths = List(300) { "file$it" }
        files.status = files.status(*paths.map { files.changed(it) }.toTypedArray())
        for (path in paths) files.diffs["unstaged:$path"] = files.diff(path, listOf("a"))
        openFiles()
        awaitFile(0, "file0, Changed, 1 added")
        val first = fake.params("git.diff").size
        assertTrue("$first files were read", first in 1..25)
        tag("changes").performScrollToKey("file file250")
        awaitFile(250, "file250, Changed, 1 added")
        val read = fake.params("git.diff")
        assertTrue("${read.size} files were read", read.size <= 50)
        tag("changes").performScrollToKey("file file0")
        repeat(8) { settle() }
        val asked = fake.params("git.diff").map { it["path"] }
        assertEquals("A file was read twice", asked.distinct(), asked)
    }

    @Test
    fun theFilesShowWhatChanged() = runTest {
        val fake = openList()
        val files = fake.files
        files.status =
            files.status(
                files.changed("docs/note"),
                files.untracked("image.PNG"),
                files.changed("changes"),
            )
        openFiles("session-files")
        awaitTag("entry-0")
        tag("entry-0").assert(hasContentDescription("docs, Folder"))
        tag("entry-4").assert(hasContentDescription("changes, Changed"))
        tag("entry-7").assert(hasContentDescription("image.PNG, New"))
        tag("entry-1").assert(hasContentDescription("many, Folder"))
        assertTrue(fake.params("git.diff").isEmpty())
    }

    @Test
    fun startGitReadsTheSessionAgain() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = fake.features + "git-init"
        fake.files.status = null
        fake.answers("git.init") {
            fake.files.status = fake.files.status(fake.files.untracked("new.txt"))
            fake.files.diffs["unstaged:new.txt"] = fake.files.diff("new.txt", listOf("x"))
            buildJsonObject {}
        }
        openList(fake)
        openFiles()
        tap("start-git")
        repeat(4) { settle() }
        val params = fake.params("git.init").single()
        assertEquals("s1", params["target"]!!.jsonObject["session"]!!.jsonPrimitive.content)
        awaitFile(0, "new.txt, New, 1 added")
        tag("start-git").assertDoesNotExist()
    }

    @Test
    fun aReplacementOnAnotherPageKeepsTheDeletion() = runTest {
        val fake = openList()
        val files = fake.files
        val deletion = files.changed("a", staged = "deleted", unstaged = null)
        fake.answers("git.status") { params ->
            if ("after" in params) files.status(files.untracked("a"))
            else
                buildJsonObject {
                    for ((key, value) in files.status(deletion)) put(key, value)
                    putJsonObject("next") {
                        put("group", 1)
                        put("path", "a")
                    }
                }
        }
        files.diffs["staged:a"] = files.diff("a", emptyList(), listOf("before"))
        files.diffs["unstaged:a"] = files.diff("a", listOf("after"))
        openFiles()
        tap("more-changes")
        awaitFile(0, "a, Changed, 1 added, 1 removed")
        tag("change-1").assertDoesNotExist()
    }

    @Test
    fun loadMoreChanges() = runTest {
        val fake = openList()
        val files = fake.files
        fake.answers("git.status") { params ->
            if ("after" in params) files.status(files.untracked("b"))
            else
                buildJsonObject {
                    for ((key, value) in files.status(files.untracked("a"))) put(key, value)
                    putJsonObject("next") {
                        put("group", 3)
                        put("path", "a")
                    }
                }
        }
        for (name in listOf("a", "b")) files.diffs["unstaged:$name"] = files.diff(name, listOf("x"))
        openFiles()
        tag("changes").performScrollToNode(hasTestTag("more-changes"))
        tap("more-changes")
        repeat(4) { settle() }
        awaitFile(1, "b, New, 1 added")
        assertEquals(
            "a",
            fake.params("git.status").last()["after"]!!.jsonObject["path"]!!.jsonPrimitive.content,
        )
        tag("more-changes").assertDoesNotExist()
    }

    @Test
    fun aGitDirectoryDoesNotOfferGit() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = fake.features + "git-init"
        fake.files.status = buildJsonObject {
            put("folder", "/work/app/.git")
            put("repository", JsonNull)
            put("gitDirectory", true)
        }
        openList(fake)
        openFiles()
        compose
            .onNodeWithText(
                "This is Git’s own folder. Choose the folder that contains your project files."
            )
            .assertExists()
        tag("start-git").assertDoesNotExist()
    }

    @Test
    fun aFolderInsideARepositorySaysSo() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features = fake.features + "git-init"
        fake.files.status = fake.files.status(folder = "/work/app/sub")
        openList(fake)
        openFiles()
        compose.onNodeWithText(INSIDE_REPOSITORY).assertExists()
        tag("start-git").assertDoesNotExist()
    }

    @Test
    fun aFolderOutsideGitSaysSo() = runTest {
        val fake = openList()
        fake.files.status = null
        openFiles()
        compose.onNodeWithText("This session's folder is not in a Git repository.").assertExists()
        tag("start-git").assertDoesNotExist()
    }
}

internal fun TestScope.machineWithCommits(): FakeMachine {
    val fake =
        FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
    fake.features = fake.features + "git-commits"
    fake.files.ahead = true
    fake.files.commits = { params ->
        if (params.getValue("offset").jsonPrimitive.int == 0) commitPage(true, "b" to "Latest")
        else commitPage(false, "a" to "Previous")
    }
    fake.files.diffs["commit:docs/note"] = fake.files.diff("docs/note", listOf("saved"))
    fake.files.status = fake.files.status(fake.files.changed("local"))
    fake.files.diffs["unstaged:local"] = fake.files.diff("local", listOf("working"))
    return fake
}

private fun commitPage(more: Boolean, vararg entries: Pair<String, String>) = buildJsonObject {
    put("base", "origin/main")
    putJsonArray("commits") {
        for ((id, subject) in entries) addJsonObject {
            put("id", id.repeat(40))
            put("subject", subject)
            put("at", 1700000000000L)
        }
    }
    put("more", more)
}
