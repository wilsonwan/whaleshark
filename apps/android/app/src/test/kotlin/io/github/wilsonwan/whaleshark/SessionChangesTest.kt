package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import kotlinx.coroutines.test.*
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
        settle()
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
        tag("change-1").assert(hasContentDescription("image.PNG, New, 1 added, 0 removed"))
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
