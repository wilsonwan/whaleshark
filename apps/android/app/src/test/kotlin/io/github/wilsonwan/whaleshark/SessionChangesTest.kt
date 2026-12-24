package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

class SessionChangesTest : ShellFixture() {
    private fun TestScope.settle() {
        compose.waitForIdle()
        testScheduler.runCurrent()
        compose.waitForIdle()
    }

    /** Each shown row asks for its own count, a few rows at a time. */
    private fun TestScope.settleCounts() = repeat(8) { settle() }

    private fun TestScope.openFiles(entry: String = "session-changes") {
        tap("session-s1")
        settle()
        tap("menu-New session")
        tap(entry)
        settleCounts()
    }

    @Test
    fun changesCountLinesOpenDiffsAndMarkTheTree() = runTest {
        val fake = openList()
        val files = fake.files
        files.status =
            files.status(
                files.changed("docs/note"),
                files.untracked("image.PNG"),
                files.changed("changes", staged = "modified"),
            )
        files.diffs["unstaged:docs/note"] =
            files.diff("docs/note", listOf("new", "two"), listOf("old"))
        files.diffs["unstaged:image.PNG"] = files.diff("image.PNG", listOf("x"))
        files.diffs["staged:changes"] = files.diff("changes", listOf("a"), listOf("b"))
        files.diffs["unstaged:changes"] = files.diff("changes", listOf("c"))
        openFiles()
        tag("tab-changes").assertIsSelected()
        tag("change-0").assert(hasContentDescription("note, Changed, in docs, 2 added, 1 removed"))
        tag("change-1").assert(hasContentDescription("image.PNG, New, 1 added"))
        tag("change-2").assert(hasContentDescription("changes, Changed, 2 added, 1 removed"))
        tap("change-2")
        settle()
        tag("file-title").assertTextEquals("changes")
        compose.onNodeWithText("Staged").assertExists()
        compose.onNodeWithText("Not staged").assertExists()
        tap("back")
        settle()
        tag("changes").assertIsDisplayed()
        tap("tab-all-files")
        settle()
        awaitTag("entry-0")
        tag("entry-0").assert(hasContentDescription("docs, Changed · Folder"))
        tag("entry-4").assert(hasContentDescription("changes, Changed · 13 B"))
        tag("entry-7").assert(hasContentDescription("image.PNG, New · 13 B"))
        tag("entry-1").assert(hasContentDescription("many, Folder"))
        assertEquals(1, fake.params("git.status").size)
    }

    @Test
    fun theLineCountsOfADiffAreClearOfTheRoundCornerAndSayNoZero() = runTest {
        val files = openList().files
        files.status = files.status(files.changed("docs/note"))
        files.diffs["unstaged:docs/note"] = files.diff("docs/note", listOf("new"))
        openFiles()
        compose.onNodeWithText("+1", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("−0", useUnmergedTree = true).assertDoesNotExist()
        tap("change-0")
        settle()
        val sheet = tag("change-diff").getUnclippedBoundsInRoot().top
        val words = compose.onNodeWithText("1 added").getUnclippedBoundsInRoot().top
        assertTrue("$sheet $words", words - sheet >= 16.dp)
    }

    @Test
    fun onlyTheShownFilesAreCounted() = runTest {
        val fake = openList()
        val files = fake.files
        val paths = List(300) { "file$it" }
        files.status = files.status(*paths.map { files.changed(it) }.toTypedArray())
        for (path in paths) files.diffs["unstaged:$path"] = files.diff(path, listOf("a"))
        openFiles()
        tag("change-0").assert(hasContentDescription("file0, Changed, 1 added"))
        val first = fake.params("git.diff").size
        assertTrue("$first files were counted", first in 1..25)
        tag("changes").performScrollToKey("file250")
        settleCounts()
        tag("change-250").assert(hasContentDescription("file250, Changed, 1 added"))
        val counted = fake.params("git.diff")
        assertTrue("${counted.size} files were counted", counted.size <= 50)
        tag("changes").performScrollToKey("file0")
        settleCounts()
        val asked = fake.params("git.diff").map { it["path"] }
        assertEquals("A file was counted twice", asked.distinct(), asked)
    }

    @Test
    fun filesInTheMenuOpensAllFiles() = runTest {
        val fake = openList()
        fake.files.status = fake.files.status(fake.files.changed("docs/note"))
        openFiles("session-files")
        tag("tab-all-files").assertIsSelected()
        awaitTag("entry-0")
        tap("tab-changes")
        settle()
        tag("change-0").assertExists()
    }

    @Test
    fun aFolderOutsideGitSaysSo() = runTest {
        val fake = openList()
        fake.files.status = null
        openFiles()
        compose.onNodeWithText("This session's folder is not in a Git repository.").assertExists()
        tap("tab-all-files")
        settle()
        awaitTag("entry-0")
        tag("entry-0").assert(hasContentDescription("docs, Folder"))
    }
}
