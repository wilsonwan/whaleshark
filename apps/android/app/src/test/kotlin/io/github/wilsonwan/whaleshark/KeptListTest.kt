package io.github.wilsonwan.whaleshark

import android.content.pm.ShortcutManager
import android.os.Looper
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.File
import java.nio.file.Files
import java.time.Duration
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.robolectric.Shadows.shadowOf

private const val KEY = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"

private fun session(
    title: String,
    line: SessionLine? = null,
    request: SessionRequest? = null,
    archivedAt: Long? = null,
    startedBy: String? = null,
) =
    EntityData.Session(
        "p",
        "claude",
        title,
        if (request == null) SessionState.IDLE else SessionState.NEEDS_YOU,
        1,
        2,
        request,
        mode = null,
        queue = null,
        unread = true,
        pinnedAt = 3,
        snoozedUntil = null,
        line = line,
        archivedAt = archivedAt,
        startedBy = startedBy,
    )

private fun list(vararg sessions: Pair<String, EntityData.Session>) =
    DirectorySnapshot(
        null,
        (listOf("p" to EntityData.Project("Demo", "/home/sam/demo", null)) + sessions)
            .map { (id, data) -> Entity(id, 7, data) }
            .associateBy { it.key },
    )

class KeptListsTest {
    @get:Rule val folder = TemporaryFolder()
    private val lists by lazy { KeptLists { folder.root } }

    private fun files() = File(folder.root, "lists").listFiles().orEmpty()

    @Test
    fun aListIsReadAsItWasWritten() {
        val kept =
            list(
                    "a" to session("First", SessionLine(SessionLineKind.entries.first(), "Done.")),
                    "b" to session("Second", request = SessionRequest("r", "permission", 5, 1)),
                    "c" to session("Later").copy(snoozedUntil = UNTIL_WOKEN),
                )
                .forTheList()
        lists.write("m", kept)
        assertEquals(kept, lists.read("m"))
        assertNull(lists.read("other"))
    }

    @Test
    fun onlyAStarterOnAnotherComputerIsKept() {
        val away = "away-from:8c3d5e7f-1a2b-4c3d-8e9f-a0b1c2d3e4f5:s"
        val kept =
            list("a" to session("First", startedBy = away), "b" to session("B", startedBy = "a"))
                .forTheList()
        lists.write("m", kept)
        val read = lists.read("m")!!.entities.values.mapNotNull { it.data as? EntityData.Session }
        assertEquals(listOf(away, null), read.map { it.startedBy })
    }

    @Test
    fun aListOfTheVersionBeforeIsStillRead() {
        val kept = list("a" to session("First")).forTheList()
        lists.write("m", kept)
        val file = files().single()
        val old = file.readBytes().dropLast(1).toByteArray()
        old[3] = 1
        Files.write(file.toPath(), old)
        assertEquals(kept, lists.read("m"))
    }

    @Test
    fun onlyWhatARowShowsIsKept() {
        lists.write(
            "m",
            list(
                    "a" to session("Use $KEY"),
                    "b" to
                        session(
                            "Asks",
                            SessionLine(SessionLineKind.REQUEST, "Run rm secret.txt?"),
                            SessionRequest("request-id", "permission", 5, 1),
                        ),
                    "c" to session("Put away", archivedAt = 9),
                )
                .forTheList(),
        )
        val kept = files().single().readBytes().decodeToString()
        assertTrue("Asks" in kept)
        for (left in listOf(KEY, "secret.txt", "request-id", "Put away", "/home/sam")) assertFalse(
            left,
            left in kept,
        )
    }

    @Test
    fun aListGoesWithItsConnection() {
        for (id in listOf("a", "b", "c")) lists.write(id, list("s" to session(id)))
        lists.drop("a")
        lists.keepOnly(listOf("b"))
        assertNull(lists.read("a"))
        assertNotNull(lists.read("b"))
        assertNull(lists.read("c"))
        lists.write("a", list()) { false }
        assertEquals(1, files().size)
    }

    @Test
    fun aDamagedOrOversizedFileIsRemoved() {
        lists.write("m", list("s" to session("Kept")))
        val file = files().single()
        val whole = file.readBytes()
        for (bad in listOf(whole.dropLast(3).toByteArray(), whole + 1, ByteArray(3 shl 20))) {
            Files.write(file.toPath(), bad)
            assertNull(lists.read("m"))
            assertFalse(file.exists())
        }
    }

    @Test
    fun aListOverTheLimitLeavesNoFile() {
        lists.write("m", list("s" to session("Old")))
        val text = "x".repeat(60_000)
        lists.write("m", list(*Array(50) { "s$it" to session(text) }))
        assertEquals(0, files().size)
    }
}

class KeptListScreenTest : ShellFixture() {
    private fun TestScope.openWithList(): FakeMachine {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("new")))
        supply(fake)
        KeptLists { app.noBackupFilesDir }.write("m", list("old" to session("From last time")))
        openSavedMachine()
        return fake
    }

    @Test
    fun theLauncherKeepsTheSessionsOfAComputerThatIsOff() = runTest {
        openWithList()
        val manager = app.getSystemService(ShortcutManager::class.java)
        compose.waitUntil(10000) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1))
            manager.dynamicShortcuts.size > 1
        }
        val kept = manager.dynamicShortcuts.single { it.id != "new-session" }
        assertEquals("From last time", kept.shortLabel)
        assertEquals(NoticeDestination("m", "old"), kept.intent?.opening()?.target)
    }

    @Test
    fun theLastListShowsUntilTheServerSentItsOwn() = runTest {
        val fake = openWithList()
        awaitTag("session-old")
        tag("session-old").assert(hasContentDescription("is not connected", substring = true))
        compose.onNodeWithText("Not up to date").assertIsDisplayed()
        more("old")
        awaitTag("menu-Unpin")
        tag("menu-Unpin").assertIsNotEnabled()
        assertTrue(fake.calls.none { it.method.startsWith("sessions.") })
        fake.connect()
        loaded("session-new")
        tag("session-old").assertDoesNotExist()
        compose.onNodeWithText("Not up to date").assertDoesNotExist()
    }

    private fun TestScope.openWithLine(line: SessionLine?): FakeMachine {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("old")))
        supply(fake)
        KeptLists { app.noBackupFilesDir }
            .write("m", list("old" to session("From last time", line)))
        openSavedMachine()
        awaitTag("session-old")
        tap("session-old")
        flush()
        awaitTag("kept-of-conversation")
        return fake
    }

    @Test
    fun aConversationWithoutAConnectionSaysThatThePhoneKeepsNoMessages() = runTest {
        val fake = openWithLine(SessionLine(SessionLineKind.STEP, "Runs the tests"))
        compose
            .onNodeWithText(
                "This phone keeps no messages, so they show once office is connected again."
            )
            .assertIsDisplayed()
        fake.connect()
        compose.waitUntil(5000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithTag("kept-of-conversation").fetchSemanticsNodes().isEmpty()
        }
    }

    @Test
    fun aConversationWithoutAConnectionShowsTheAnswerThatTheListKept() = runTest {
        openWithLine(SessionLine(SessionLineKind.ANSWER, "All tests pass."))
        compose.onNodeWithText("All tests pass.").assertIsDisplayed()
        compose.onNodeWithText("The rest shows once office is connected again.").assertIsDisplayed()
    }

    @Test
    fun aQuestionClosedWhileThePhoneWasAwayReturnsItsWordsOnce() = runTest {
        val before = HalfAnswers()
        val key = AnswerKey("m", "old", "epoch-1", "r", 1)
        val asked =
            RequestDetails.Questions(listOf(Question("Which?", null, emptyList(), false, true)))
        before.keep(key, asked, listOf(Response().write("half written", false)))
        app.drafts.answers.restore(before.save())
        val fake = openWithLine(null)
        tag("message").performTextReplacement("ordinary draft")
        assertEquals(listOf("half written"), app.drafts.answers.written(key))
        fake.connect()
        compose.waitUntil(5000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithTag("kept-of-conversation").fetchSemanticsNodes().isEmpty()
        }
        tag("message").assertTextContains("ordinary draft\n\nhalf written")
        compose
            .onNodeWithText(
                "The question no longer waits for an answer. What you wrote is in the box."
            )
            .assertExists()
        assertTrue(app.drafts.answers.written(key).isEmpty())
    }

    @Test
    fun aMessageCanBeWrittenAndSentToASessionOfTheLastList() =
        sendFromList(session("From last time"))

    @Test
    fun aMessageCanWaitForAWorkingSessionOfTheLastList() =
        sendFromList(session("Working").copy(state = SessionState.WORKING))

    @Test
    fun aMessageCanWaitForAQuestionOnTheLastList() =
        sendFromList(session("Asks", request = SessionRequest("r", "question", 5, 1)))

    private fun sendFromList(saved: EntityData.Session) = runTest {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("old", agent = saved.agent)),
            )
        fake.features = listOf(MESSAGE_KEYS)
        supply(fake)
        KeptLists { app.noBackupFilesDir }.write("m", list("old" to saved).forTheList())
        openSavedMachine()
        awaitTag("session-old")
        tap("session-old")
        flush()
        awaitTag("message")
        tag("message").performTextReplacement("while away")
        tag("send").assertIsEnabled()
        tap("send")
        compose.waitUntil(5000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithText("Not sent yet").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Not sent yet").assertIsDisplayed()
        tag("message").performTextReplacement("half written")
        fake.connect()
        compose.waitUntil(5000) {
            testScheduler.runCurrent()
            fake.params("sessions.send").isNotEmpty()
        }
        assertEquals(
            listOf("while away"),
            fake.params("sessions.send").map { it.getValue("text").jsonPrimitive.content },
        )
        tag("message").assertTextContains("half written")
    }

    @Test
    fun theLockCoversTheLastList() = runTest {
        app.lock.confirm = { _, _, _ -> }
        app.lock.unavailable = { null }
        compose.runOnIdle {
            app.lock.turn(true)
            app.lock.leaving()
            app.lock.shown()
        }
        awaitTag("app-lock")
        supply(FakeMachine(backgroundScope))
        KeptLists { app.noBackupFilesDir }.write("m", list("old" to session("From last time")))
        val entry = MachineEntry("m", "office", "sam", listOf(Address("work.example", 22)))
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).write(listOf(entry))
        runBlocking { shell.load() }
        flush()
        tag("session-old").assertDoesNotExist()
        compose.onNodeWithText("From last time", substring = true).assertDoesNotExist()
        compose.runOnIdle { app.lock.unlocked() }
        awaitTag("session-old")
    }
}
