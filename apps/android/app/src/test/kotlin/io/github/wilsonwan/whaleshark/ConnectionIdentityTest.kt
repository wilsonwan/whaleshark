package io.github.wilsonwan.whaleshark

import android.os.Looper
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.protocol.MachineIcon
import io.github.wilsonwan.whaleshark.protocol.updateIdentity
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val SERVER = "11111111-1111-4111-8111-111111111111"

class ConnectionIdentityTest : ShellFixture() {
    private fun machine(
        name: String,
        host: String? = "box",
        seq: Int = 5,
        icon: String = "",
        detected: String? = null,
        awakeProblem: String? = null,
        server: String? = null,
    ) = buildJsonObject {
        put("id", "server")
        put("seq", seq)
        put("kind", "machine")
        putJsonObject("data") {
            put("name", name)
            if (awakeProblem != null) put("awakeProblem", awakeProblem)
            if (host != null) {
                put("hostName", host)
                put("icon", icon)
                if (detected != null) put("detectedIcon", detected)
                if (server != null) put("serverId", server)
            }
        }
    }

    private suspend fun TestScope.open(vararg entities: JsonObject): FakeMachine {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project(), *entities))
        fake.connect()
        supply(fake)
        openSavedMachine()
        settle()
        return fake
    }

    private fun TestScope.settle() {
        testScheduler.runCurrent()
        compose.waitForIdle()
    }

    private fun file() = app.noBackupFilesDir.resolve("identities.json")

    private fun awaitFile(text: String) =
        compose.waitUntil(10000) { file().exists() && text in file().readText() }

    private fun entry(id: String, name: String, host: String = id) =
        MachineEntry(id, name, "sam", listOf(Address(host, 22)))

    @Test
    @Config(qualifiers = "w320dp-h800dp-mdpi", fontScale = 2f)
    fun aLongNameLeavesRoomForTheSignInWarning() = runTest {
        val name = "Studio ".repeat(9).trim()
        val fake = open(machine(name))
        fake.disconnect(MachineState.NeedsPerson(NeedsPersonReason.SignInNeeded))
        settle()
        tap("side-sheet-open")
        val summary = compose.onNodeWithText("$name needs you", useUnmergedTree = true)
        val layouts = mutableListOf<TextLayoutResult>()
        summary.performSemanticsAction(SemanticsActions.GetTextLayoutResult) {
            assertTrue(it(layouts))
        }
        val layout = layouts.single()
        assertFalse(layout.hasVisualOverflow)
        assertFalse(layout.isLineEllipsized(layout.lineCount - 1))
    }

    @Test
    fun sharedNamesCarryTheAddress() {
        val entries = listOf(entry("a", "office"), entry("b", "b"), entry("c", "c"))
        assertEquals(
            mapOf("a" to "Studio (sam@a:22)", "b" to "studio (sam@b:22)", "c" to "c"),
            shownNames(entries, mapOf("a" to Identity("Studio"), "b" to Identity("studio"))),
        )
    }

    @Test
    fun theServersNameIsShownAndKeptWhileTheConnectionIsOff() = runTest {
        val fake = open(machine("Studio"))
        tap("side-sheet-open")
        tap("menu-connections")
        tag("open-m").assert(hasAnyDescendant(hasText("Studio")) or hasText("Studio"))
        awaitFile("Studio")
        fake.change(machine("Loft", seq = 6))
        settle()
        assertEquals("Loft", shell.machines.value!!.single().name)
        assertEquals("Loft", shell.machines.value!!.single().connection!!.name)
        awaitFile("Loft")
        fake.drop()
        runBlocking { shell.load() }
        settle()
        assertEquals("Loft", shell.machines.value!!.single().name)
        tap("open-m")
        compose.onNodeWithText("Loft").assertExists()
        assertEquals(
            "office",
            SavedMachines(app.noBackupFilesDir, app.engine.knownHosts).read().entries.single().name,
        )
    }

    private fun computers() = shell.machines.value!!.associate { it.entry.id to it.computer }

    @Test
    fun theServersIdIsRememberedAndTakesOverTheChoices() = runTest {
        app.getSharedPreferences("voice", 0).edit().putString("engine.m", "groq").commit()
        runBlocking { app.voice.load() }
        val fake = open(machine("Studio", server = SERVER))
        assertEquals(mapOf("m" to SERVER), computers())
        assertEquals("groq", app.voice.engine(SERVER))
        awaitFile(SERVER)
        fake.change(machine("Studio", seq = 6))
        fake.drop()
        settle()
        runBlocking { shell.load() }
        settle()
        assertEquals(mapOf("m" to SERVER), computers())
        val old = shell.machines.value!!.single().entry
        val moved = Form("office", "sam", listOf(Endpoint("other.example", "22")))
        val edit = CoroutineScope(Dispatchers.Main).launch { shell.edit(old, moved, emptyMap()) }
        compose.waitUntil(10000) {
            compose.waitForIdle()
            edit.isCompleted
        }
        assertEquals(mapOf("m" to "m"), computers())
    }

    @Test
    fun theServersIdOutlivesTheAppWhileItsConnectionIsOff() = runTest {
        file().writeText("""{"m":{"name":"Studio","server":"$SERVER"}}""")
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(listOf(entry("m", "office")))
        val off = FakeMachine(backgroundScope)
        app.sessions = { connection, project ->
            MachineSessions(
                off,
                connection.entry.name,
                CoroutineScope(backgroundScope.coroutineContext + Dispatchers.Main.immediate),
                project,
                clock = testScheduler.timeSource,
            )
        }
        val next = ScriptedApp().also { it.restartWith(app) }
        compose.waitUntil(10000) {
            shadowOf(Looper.getMainLooper()).idle()
            next.shell.machines.value != null
        }
        assertEquals(SERVER, next.shell.machines.value!!.single().serverId)
        next.onTerminate()
    }

    @Test
    fun oneServerReachedInTwoWaysIsOneComputerAndACopyIsNot() = runTest {
        val fakes =
            listOf("m", "n", "copy").associateWith {
                FakeMachine(backgroundScope, listOf(machine("Studio", server = SERVER)))
            }
        fakes.getValue("copy").restart()
        for (id in listOf("m", "n")) fakes.getValue(id).connect()
        app.sessions = { connection, project ->
            MachineSessions(
                fakes.getValue(connection.entry.id),
                connection.entry.name,
                backgroundScope,
                project,
                StandardTestDispatcher(testScheduler),
                clock = testScheduler.timeSource,
            )
        }
        SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)
            .write(fakes.keys.map { entry(it, it, "$it.example") })
        runBlocking { shell.load() }
        settle()
        assertEquals(mapOf("m" to SERVER, "n" to SERVER, "copy" to "copy"), computers())
    }

    @Test
    fun anOlderServerLeavesThePhonesOwnName() = runTest {
        open(machine("box", host = null))
        assertEquals("office", shell.machines.value!!.single().name)
        openConnection()
        tap("identify")
        compose
            .onNodeWithText("The server on office is too old to change its name and icon.")
            .assertExists()
        tag("identity-save").assertDoesNotExist()
    }

    @Test
    fun aDamagedFileCountsAsEmpty() {
        file().writeText("{\"m\":{}}")
        openSavedMachine()
        assertEquals("office", shell.machines.value!!.single().name)
    }

    @Test
    fun theNameIsSetOnTheServer() = runTest {
        val fake = open(machine("box"))
        openConnection()
        tap("identify")
        compose.onNodeWithText("Name and icon of box").assertExists()
        tag("identity-name").performTextInput("a".repeat(65))
        compose.onNodeWithText("Use at most 64 characters.").assertExists()
        tag("identity-save").assertIsNotEnabled()
        tag("identity-name").performTextReplacement(" Studio ")
        compose.activityRule.scenario.recreate()
        awaitTag("identity-name")
        tag("identity-name").assertTextContains(" Studio ")
        fake.failNext("settings.update", "internal", "The disk is full.")
        tap("identity-save")
        settle()
        compose.onNodeWithText("The disk is full.").assertExists()
        tap("identity-save")
        settle()
        assertEquals(
            List(2) { updateIdentity("Studio", null).params },
            fake.params("settings.update"),
        )
        settle()
        tag("identity-name").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w900dp-h900dp")
    fun aWideWindowKeepsTheSheetOffTheMiddle() = runTest {
        open(machine("box"))
        openConnection()
        tap("identify")
        val name = tag("identity-name").getUnclippedBoundsInRoot()
        assertTrue("${name.left}", name.left >= 450.dp)
    }

    @Test
    fun namingNeedsAConnection() = runTest {
        val fake = open(machine("box"))
        fake.drop()
        settle()
        openConnection()
        tap("identify")
        compose.onNodeWithText("Connect to change its name and icon.").assertExists()
    }

    private fun assertIcon(icon: String) =
        compose.onAllNodesWithTag("icon-$icon", useUnmergedTree = true).assertCountEquals(1)

    @Test
    fun theIconIsTheChosenOneThenTheDetectedOneThenTheLastOne() = runTest {
        val fake = open(machine("Studio", detected = "laptop"))
        tap("side-sheet-open")
        tap("menu-connections")
        assertIcon("laptop")
        fake.change(machine("Studio", seq = 6, icon = "cloud", detected = "laptop"))
        settle()
        assertIcon("cloud")
        fake.change(machine("Studio", seq = 7, icon = "toaster", detected = "kettle"))
        settle()
        assertIcon("cloud")
        awaitFile("cloud")
        fake.drop()
        runBlocking { shell.load() }
        settle()
        assertIcon("cloud")
        tap("open-m")
        assertIcon("cloud")
    }

    @Test
    fun theConnectionSaysWhenItsComputerMayGoToSleep() = runTest {
        val fake = open(machine("box"))
        openConnection()
        tag("awake-problem").assertDoesNotExist()
        val general = "The computer may go to sleep while an agent works."
        val texts =
            mapOf(
                "unavailable" to "$general It does not let the server keep it awake.",
                "sign-in-screen" to
                    "$general Its sign-in screen has its own power settings. While a person is signed in there, it stays awake.",
                "later" to general,
            )
        var seq = 5
        for ((problem, text) in texts) {
            fake.change(machine("box", seq = ++seq, awakeProblem = problem))
            settle()
            tag("awake-problem").assertTextEquals(text)
        }
    }

    @Test
    fun aConnectionWithoutAnIconIsAServer() {
        openSavedMachine()
        openConnection()
        assertIcon("server")
    }

    @Test
    fun onlyAPickedIconIsSent() = runTest {
        val fake = open(machine("box", icon = "toaster", detected = "linux"))
        openConnection()
        tap("identify")
        for (icon in MachineIcon.entries) tag("choose-${icon.wire}").assertIsNotSelected()
        tag("icon-automatic").assertIsNotSelected()
        compose.onNodeWithText("Automatic (Linux)").assertExists()
        tap("identity-save")
        settle()
        tap("identify")
        tag("choose-mini-pc").performScrollTo().performClick()
        compose.activityRule.scenario.recreate()
        awaitTag("identity-name")
        tag("choose-mini-pc").assertIsSelected()
        tap("identity-save")
        settle()
        tap("identify")
        tag("icon-automatic").performScrollTo().performClick()
        tap("identity-save")
        settle()
        assertEquals(
            listOf(null, "mini-pc", "").map { updateIdentity("", it).params },
            fake.params("settings.update"),
        )
    }

    @Test
    fun theIconChoicesAreLargeEnoughForAThumb() = runTest {
        open(machine("box"))
        openConnection()
        tap("identify")
        for (icon in MachineIcon.entries) tag("choose-${icon.wire}")
            .performScrollTo()
            .assertHeightIsAtLeast(48.dp)
            .assertWidthIsAtLeast(48.dp)
    }
}
