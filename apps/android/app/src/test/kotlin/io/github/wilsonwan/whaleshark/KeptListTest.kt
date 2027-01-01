package io.github.wilsonwan.whaleshark

import android.content.pm.ShortcutManager
import android.os.Looper
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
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

private fun list(vararg entities: Pair<String, EntityData>) =
    DirectorySnapshot(
        null,
        (listOf("p" to EntityData.Project("Demo", "/home/sam/demo", null)) + entities)
            .map { (id, data) -> Entity(id, 7, data) }
            .associateBy { it.key },
    )

class KeptListTest {
    @Test
    fun pathsAreKeptOnlyWhileTwoFolderNamesLookTheSameOnOneLine() {
        fun preview(oldName: String) =
            list(
                    "work" to EntityData.Project("Field notes", "/work/notes", null),
                    "old" to EntityData.Project(oldName, "/old/notes", null),
                )
                .forTheList()

        val same = preview("Field\nnotes")
        assertEquals("/work/notes", same.project("work")?.path)
        assertEquals("/old/notes", same.project("old")?.path)

        val renamed = preview("Early notes")
        assertEquals("", renamed.project("work")?.path)
        assertEquals("", renamed.project("old")?.path)
    }
}

class KeptListsTest {
    @Test
    fun guardedListsKeepOnlyTheOriginAndEligibilityAlongsideMaskedRows() {
        val snapshot =
            list(
                    "machine" to
                        EntityData.Machine(
                            "Computer",
                            serverId = "11111111-1111-4111-8111-111111111111",
                        ),
                    "root" to session(KEY),
                    "child" to session("Child").copy(parent = "root"),
                    "other" to session("Other"),
                )
                .copy(cursor = Cursor("epoch", 10))
        val access =
            checkNotNull(snapshot.listAccess(listOf(CHECKED_SESSION_LIST_WRITES, MANUAL_WAKE)))
        assertTrue("root" in access.onlineArchive)
        assertFalse("other" in access.onlineArchive)
        val kept = snapshot.forTheList()
        lists.write("m", kept, access)
        val saved = checkNotNull(lists.readSaved("m"))
        assertEquals(access, saved.access)
        assertNull(saved.snapshot.cursor)
        assertEquals(7L, saved.snapshot.session("root")?.seq)
        assertFalse(KEY in lists.file("m").readBytes().decodeToString())
        lists.write("m", kept)
        assertNull(lists.readSaved("m")?.access)
        assertNull(snapshot.listAccess(emptyList()))
        val broken = snapshot.copy(entities = snapshot.entities - EntityKey("session", "root"))
        assertTrue(
            "other" in
                checkNotNull(broken.listAccess(listOf(CHECKED_SESSION_LIST_WRITES))).onlineArchive
        )
    }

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
    fun offlineRowsKeepTheComparisonAndDistinguishMatchingModelNames() {
        val id = "01324567-89ab-4123-9123-456789abcdef"
        val kept =
            list(
                    "a" to
                        session("Read the file")
                            .copy(comparison = ModelComparison(id, "fake", "small")),
                    "plain" to session("Other work"),
                    "b" to
                        session("Trace the call")
                            .copy(comparison = ModelComparison(id, "other", "small")),
                )
                .forTheList()
        lists.write("m", kept)
        val offline = checkNotNull(KeptLists { folder.root }.read("m"))
        val rows = offline.sessions().associateBy { it.id }
        assertEquals("Compare 01324567 · fake / small", rows.getValue("a").comparisonLabel)
        assertNull(rows.getValue("plain").comparisonLabel)
        assertEquals("Compare 01324567 · other / small", rows.getValue("b").comparisonLabel)
        assertEquals(kept, offline)
    }

    @Test
    fun onlyFoldersWithRepeatedNamesKeepTheirPathsAndKeysStayMasked() {
        val kept =
            list(
                    "work" to EntityData.Project("notes", "/work/notes", null),
                    "old" to EntityData.Project("notes", "/$KEY/notes", null),
                )
                .forTheList()
        lists.write("m", kept)
        val read = checkNotNull(lists.read("m"))
        assertEquals("", read.project("p")?.path)
        assertEquals("/work/notes", read.project("work")?.path)
        assertEquals(hideKeys("/$KEY/notes"), read.project("old")?.path)
        assertFalse(KEY in files().single().readBytes().decodeToString())
    }

    @Test
    fun folderMarksReturnWithTheListWithoutKeepingPicturePaths() {
        val marks =
            listOf(
                FolderMark.Symbol("rocket", 3),
                FolderMark.Emoji("🍋"),
                FolderMark.Initials("茶2", 8),
            )
        val project = EntityData.Project("Atlas", "/work", null)
        val kept =
            list(
                    "picture" to project.copy(icon = "images/icon.png"),
                    *marks
                        .mapIndexed { index, mark ->
                            "mark$index" to project.copy(icon = LETTER_ICON, folderMark = mark)
                        }
                        .toTypedArray(),
                )
                .forTheList()
        lists.write("m", kept)
        val read = checkNotNull(lists.read("m"))
        assertEquals(kept, read)
        assertNull(read.project("picture")?.icon)
        marks.forEachIndexed { index, mark ->
            assertEquals(mark, read.project("mark$index")?.folderMark)
        }
    }

    @Test
    fun aMarkedFolderKeepsItsMarkWhenItNoLongerNeedsAPath() {
        val marked =
            EntityData.Project(
                "Demo",
                "/$KEY/demo",
                null,
                icon = LETTER_ICON,
                folderMark = FolderMark.Emoji("🍋"),
            )
        lists.write("m", list("other" to marked).forTheList())
        assertEquals(marked.copy(path = hideKeys(marked.path)), lists.read("m")?.project("other"))

        val renamed = marked.copy(name = "Atlas")
        lists.write("m", list("other" to renamed).forTheList())
        assertEquals(renamed.copy(path = ""), lists.read("m")?.project("other"))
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
    fun aListOfAnEarlierVersionIsStillRead() {
        val kept = list("a" to session("First")).forTheList()
        for ((version, missing) in listOf(1 to 2, 2 to 1, 3 to 0)) {
            lists.write("m", kept)
            val file = files().single()
            val old = file.readBytes().dropLast(missing).toByteArray()
            old[3] = version.toByte()
            Files.write(file.toPath(), old)
            assertEquals(kept, lists.read("m"))
        }
    }

    private fun of(mission: String, part: String? = null) = SessionMission(mission, part)

    private val shop =
        mission("Use $KEY in the shop", icon = "\uD83C\uDF31", needsYou = 2, reached = true)
            .copy(color = MissionColor.TEAL, notify = "nothing", createdAt = 4, updatedAt = 5)

    @Test
    fun aProjectIsKeptWithItsCoordinatorAndWithoutItsThreads() {
        val kept =
            list(
                    "shop" to shop,
                    "old" to mission("The old shop", archivedAt = 9).copy(session = "old-chat"),
                    "chat" to session("Coordinator").copy(mission = of("shop")),
                    "pay" to session("Payment").copy(mission = of("shop", "pay"), lastActivity = 8),
                    "helper" to session("Helper").copy(parent = "chat"),
                    "old-chat" to session("Before", archivedAt = 9).copy(mission = of("old")),
                )
                .forTheList()
        lists.write("m", kept)
        val read = lists.read("m")!!
        assertEquals(kept, read)
        assertEquals(setOf("p", "shop", "old", "chat"), read.entities.keys.map { it.id }.toSet())
        assertEquals(MissionOf("shop", "chat", null), read.ownerOf("chat"))
        val row = checkNotNull(read.mission("shop"))
        assertEquals(
            shop.copy(title = row.title, done = 0, total = 0, updatedAt = 8),
            row,
        )
        assertEquals(9L, read.mission("old")?.archivedAt)
        assertFalse(KEY in files().single().readBytes().decodeToString())
        assertTrue(read.sessions().isEmpty())
        assertTrue(read.widgetSessions("m", 0).isEmpty())
        assertTrue(recentSessions(listOf("m" to read), 9).isEmpty())
    }

    @Test
    fun aCoordinatorWithoutItsProjectIsDropped() {
        lists.write("m", list("chat" to session("Coordinator").copy(mission = of("gone"))))
        assertEquals(listOf("p"), lists.read("m")!!.entities.keys.map { it.id })
    }

    @Test
    fun onlyWhatARowShowsIsKept() {
        val comparison = ModelComparison("01324567-89ab-4123-9123-456789abcdef", "fake", KEY)
        lists.write(
            "m",
            list(
                    "a" to session("Use $KEY").copy(comparison = comparison),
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
    @Test
    fun aColdOfflineListCanReviewAndCancelAnArchiveOfItsLastRow() = runTest {
        val fake = FakeMachine(backgroundScope)
        supply(fake)
        val server = "11111111-1111-4111-8111-111111111111"
        val kept = list("old" to session("From last time")).forTheList()
        KeptLists { app.noBackupFilesDir }
            .write("m", kept, ListAccess(server, "epoch", true, emptySet(), emptySet()))
        ListChangeFiles { app.noBackupFilesDir }
            .write(
                "m",
                listOf(
                    WaitingChange(server, Cursor("epoch", 7), "old", RowAction.ARCHIVE, 10, null)
                ),
            ) {
                true
            }
        openSavedMachine()
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithTag("waiting-list-m").fetchSemanticsNodes().isNotEmpty()
        }
        tag("session-old").assertDoesNotExist()
        tap("waiting-list-m")
        tap("cancel-archive-old")
        compose.waitUntil(10000) {
            testScheduler.runCurrent()
            compose.onAllNodesWithTag("session-old").fetchSemanticsNodes().isNotEmpty()
        }
        more("old")
        tag("menu-Unpin").assertIsEnabled()
        tag("menu-Archive").assertIsEnabled()
        tag("menu-Rename").assertIsNotEnabled()
        assertTrue(fake.params("sessions.archive").isEmpty())
    }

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

    private val shop = ScriptedMissions.id("shop")
    private val idea = ScriptedMissions.id("idea")

    private fun first() = compose.onNodeWithText("Give away a stream of work")

    private fun FakeMachine.nowLists(vararg names: String) =
        missions(*names.map { missions.add(it, "Project $it") }.toTypedArray())

    private fun TestScope.openWithProjects(): FakeMachine {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("new")))
        fake.nowLists("later")
        supply(fake)
        val kept =
            list(
                shop to mission("New shop", needsYou = 2),
                idea to mission("An idea").copy(session = null),
                "chat" to session("Coordinator").copy(mission = SessionMission(shop)),
                "old" to session("From last time"),
            )
        KeptLists { app.noBackupFilesDir }.write("m", kept.forTheList())
        openSavedMachine()
        awaitTag("session-old")
        return fake
    }

    private fun TestScope.go(name: String) {
        awaitTag(name)
        tap(name)
        repeat(4) { flush() }
    }

    @Test
    fun theProjectsOfTheLastTimeShowUntilTheServerSentItsOwn() = runTest {
        val fake = openWithProjects()
        tag("session-chat").assertDoesNotExist()
        go("place-MISSIONS")
        for (words in listOf("New shop", "2 for you", "not connected")) tag("project-$shop")
            .assert(hasContentDescription(words, substring = true))
        first().assertDoesNotExist()
        tag("projects-of-m").assertTextContains("Not up to date", substring = true)
        fake.connect()
        loaded("project-${ScriptedMissions.id("later")}")
        tag("project-$shop").assertDoesNotExist()
    }

    @Test
    fun aProjectOfTheLastTimeOpensWhatThePhoneKnows() = runTest {
        openWithProjects()
        go("place-MISSIONS")
        go("project-$shop")
        awaitTag("kept-of-conversation")
        go("project-overview")
        tag("overview").assertExists()
        repeat(2) {
            systemBack()
            repeat(4) { flush() }
        }
        go("project-$idea")
        tag("overview").assertExists()
        tag("project-form").assertDoesNotExist()
        compose.onNodeWithText("An idea").assertIsDisplayed()
    }

    @Test
    fun nothingSaysThatThereIsNoProjectBeforeAComputerDid() = runTest {
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("new")))
        fake.missions()
        supply(fake)
        openSavedMachine()
        go("place-MISSIONS")
        tag("projects-of-m").assertIsDisplayed()
        first().assertDoesNotExist()
        for (name in listOf("project-new", "projects-search-open", "projects-filter")) tag(name)
            .assertDoesNotExist()
        fake.connect()
        loaded("project-new")
        first().assertIsDisplayed()
        tag("project-new").assertIsEnabled()
    }

    @Test
    fun withoutAnyComputerTheProjectsSayThatThereIsNone() = runTest {
        go("place-MISSIONS")
        compose.onNodeWithText("No connections yet.").assertIsDisplayed()
        first().assertDoesNotExist()
        tag("project-new").assertDoesNotExist()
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
