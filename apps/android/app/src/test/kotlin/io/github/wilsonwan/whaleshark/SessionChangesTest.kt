package io.github.wilsonwan.whaleshark

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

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

    private fun TestScope.menu(entry: String) {
        compose
            .onNode(hasContentDescription("Menu") and hasAnyAncestor(hasTestTag("changes-page")))
            .performClick()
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

    @Test
    fun commentsCanGoIntoTheMessageBox() = runTest {
        val fake = oneFile()
        openFiles()
        write("Line 2, added: return a;", "Name it.")
        menu("comments-add")
        repeat(3) { settle() }
        tag("changes-page").assertDoesNotExist()
        compose.onNodeWithContentDescription("From 1 comment: ", substring = true).assertExists()
        assertTrue(fake.params("sessions.send").isEmpty())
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
        tap("change-retry")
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
    fun aFolderOutsideGitSaysSo() = runTest {
        val fake = openList()
        fake.files.status = null
        openFiles()
        compose.onNodeWithText("This session's folder is not in a Git repository.").assertExists()
    }
}
