package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ArchivePaneTest : ConversationFixture() {
    private fun tag(value: String) = compose.onNodeWithTag(value)

    private fun TestScope.tap(value: String) {
        await(hasTestTag(value))
        tag(value).performClick()
        settle()
    }

    private suspend fun TestScope.browse(fake: FakeMachine) {
        val app = compose.activity.application as ScriptedApp
        await(hasTestTag("add"))
        fake.connect()
        app.sessions = { connection, project ->
            MachineSessions(
                    fake,
                    "office",
                    backgroundScope,
                    project,
                    StandardTestDispatcher(testScheduler),
                    machineId = connection.entry.id,
                )
                .also { sessions = it }
        }
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        app.shell.load()
        tap("search")
        tap("project-p")
        tap("session-search-close")
        tap("side-sheet-open")
        tap("manage-archives")
    }

    @Test
    fun exactIssueLeadsNewerArchiveTitlesAndShowsItsName() = runTest {
        val newer =
            FakeMachine.session("newer").sessionData {
                put("title", "Release 142")
                put("archivedAt", 2)
            }
        val linked =
            FakeMachine.session("linked").sessionData {
                put("title", "Review 142")
                put("archivedAt", 1)
                put(
                    "search",
                    Json.parseToJsonElement(
                        """{"links":[{"number":142,"title":"Refresh tokens"}]}"""
                    ),
                )
            }
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), newer, linked))
        fake.features += "session-search"
        browse(fake)
        tap("archive-search")
        tag("archive-query").performTextReplacement("142")
        settle()
        await(hasTestTag("session-linked"))
        fun top(id: String) = tag("session-$id").fetchSemanticsNode().boundsInRoot.top
        assertTrue(top("linked") < top("newer"))
        compose
            .onNodeWithText("#142 Refresh tokens", substring = true, useUnmergedTree = true)
            .assertIsDisplayed()
    }

    @Test
    fun selectTheLoadedArchivedRowsAndUndoTheUnarchiveTogether() = runTest {
        val rows =
            (1..55).map { index ->
                FakeMachine.session("s${index.toString().padStart(2, '0')}").sessionData {
                    put("archivedAt", 1)
                }
            }
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project()) + rows)
        browse(fake)
        await(hasTestTag("session-s55"))
        tap("select-sessions")
        tap("selection-all")
        await(hasText("50 selected"))
        assertEquals(1, fake.params("sessions.archived").size)
        tag("selection-archive").assertIsNotEnabled()
        tap("selection-close")
        compose.more("s55")
        tap("menu-Select")
        tap("session-s54")
        tap("selection-more")
        tap("selection-UNARCHIVE")
        repeat(2) { settle() }
        await(hasText("2 sessions unarchived"))
        assertEquals(
            listOf("s55", "s54"),
            fake.params("sessions.archive").map { it.getValue("session").jsonPrimitive.content },
        )
        tap("undo")
        repeat(2) { settle() }
        tag("archived-list").performScrollToIndex(0)
        await(hasTestTag("session-s55"))
        await(hasTestTag("session-s54"))
        assertEquals(
            listOf(false, false, true, true),
            fake.params("sessions.archive").map { it.getValue("archived").jsonPrimitive.boolean },
        )
        tag("undo").assertDoesNotExist()
    }

    @Test
    fun scrollThroughReleasedRowsAndBack() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project()) +
                    (1..501).map { index ->
                        FakeMachine.session("s$index").sessionData { put("archivedAt", index) }
                    },
            )
        browse(fake)
        val list = tag("archived-list")
        repeat(10) { page ->
            list.performScrollToKey("s${452 - page * 50}")
            settle()
        }
        list.performScrollToKey("s1")
        await(hasTestTag("session-s1"))
        assertEquals(11, fake.params("sessions.archived").size)
        list.performScrollToIndex(0)
        tap("newer")
        list.performScrollToIndex(0)
        await(hasTestTag("session-s501"))
        assertEquals(12, fake.params("sessions.archived").size)
    }

    @Test
    fun openFromSearchMarkReadKeepDraftAndSend() = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s").sessionData {
                        put("title", "Needle")
                        put("archivedAt", 1)
                        put("unread", true)
                    },
                ),
            )
        browse(fake)
        tap("archive-search")
        tag("archive-query").performTextReplacement("absent")
        settle()
        await(hasText("No matches."))
        tag("archive-query").performTextReplacement("Demo needle")
        settle()
        tap("session-s")
        await(hasText("This session is archived."))
        await(hasText("No messages yet."))
        tag("unarchive").assertIsEnabled()
        assertEquals(1, fake.params("sessions.markRead").size)
        assertEquals(1, fake.params("timeline.subscribe").size)
        tag("message").performTextReplacement("hello")
        fake.directory.subscribe(null)
        settle()
        await(hasTestTag("message"))
        tag("message").assertTextContains("hello")
        assertEquals(1, fake.params("timeline.subscribe").size)
        tap("back")
        tag("archive-query").assertTextContains("Demo needle")
        compose.more("s")
        tap("menu-Rename")
        tag("session-title").performTextReplacement("Needle again")
        tap("save-title")
        tap("session-s")
        await(hasText("Needle again"))
        tag("message").assertTextContains("hello")
        tap("send")
        compose.awaitNodes(hasText("This session is archived."), 0)
        assertEquals(1, fake.params("sessions.send").size)
        assertTrue(fake.params("sessions.archive").isEmpty())
        tap("back")
        await(hasText("No matches."))
        tap("archive-query-close")
        settle()
        await(hasText("No archived sessions."))
        tap("back")
        tag("chip-project").assertContentDescriptionEquals("Remove filter: Demo")
        await(hasTestTag("session-s"))
    }

    @Test
    fun archiveElsewhereAndUnarchiveInConversation() = runTest {
        val fake = open(1)
        await(hasText("message 1"))
        tag("message").performTextReplacement("draft")
        fake.archive("s")
        settle()
        await(hasText("This session is archived."))
        fake.drop()
        settle()
        tag("unarchive").assertIsNotEnabled()
        fake.connect()
        settle()
        tap("unarchive")
        compose.awaitNodes(hasText("This session is archived."), 0)
        tag("message").assertTextContains("draft")
        assertEquals(JsonPrimitive(false), fake.params("sessions.archive").single()["archived"])
    }
}
