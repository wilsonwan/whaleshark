package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_EDITS
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Test
import org.robolectric.annotation.Config

@Config(qualifiers = "w400dp-h900dp")
class ThreadUndoTest : LibraryFixture() {
    private fun TestScope.resolvePoem() {
        go("overview-THREADS")
        hold(scrolledTo("thread-${id("poem")}"))
        go("thread-RESOLVE")
    }

    private fun TestScope.removeNotes() {
        go("overview-FILES")
        hold("file-notes.txt")
        go("library-remove")
    }

    private fun scrolledTo(name: String) = name.also { scrollTo(it).assertExists() }

    @Test
    fun theLineOfAFileAndOfAThreadTakeEachOthersPlace() = runTest {
        library.file("notes.txt")
        open { features += MISSION_THREAD_EDITS }
        files()
        removeNotes()
        tag("library-undo-line").assertExists()
        resolvePoem()
        tag("undo-line").assertExists()
        tag("library-undo-line").assertDoesNotExist()
        go("undo")
        tag("undo-line").assertDoesNotExist()
        tag("library-undo-line").assertDoesNotExist()
    }

    @Test
    fun aRemovedFileTakesThePlaceOfAResolvedThread() = runTest {
        library.file("notes.txt")
        open { features += MISSION_THREAD_EDITS }
        overview()
        resolvePoem()
        tag("undo-line").assertExists()
        removeNotes()
        tag("library-undo-line").assertExists()
        tag("undo-line").assertDoesNotExist()
        go("library-undo")
        tag("library-undo-line").assertDoesNotExist()
        tag("undo-line").assertDoesNotExist()
    }
}
