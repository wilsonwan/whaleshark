package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.protocol.updateIdentity
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class ConnectionIdentityTest : ShellFixture() {
    private fun machine(name: String, host: String? = "box", seq: Int = 5) = buildJsonObject {
        put("id", "server")
        put("seq", seq)
        put("kind", "machine")
        putJsonObject("data") {
            put("name", name)
            if (host != null) {
                put("hostName", host)
                put("icon", "")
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

    @Test
    fun anOlderServerLeavesThePhonesOwnName() = runTest {
        open(machine("box", host = null))
        assertEquals("office", shell.machines.value!!.single().name)
        tap("more-m")
        tap("identify-m")
        compose.onNodeWithText("Update the server on office to change its name.").assertExists()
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
        tag("open-m").performTouchInput { longClick() }
        tap("identify-m")
        compose.onNodeWithText("Name of box").assertExists()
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
        tap("more-m")
        tap("identify-m")
        val name = tag("identity-name").getUnclippedBoundsInRoot()
        assertTrue("${name.left}", name.left >= 450.dp)
    }

    @Test
    fun namingNeedsAConnection() = runTest {
        val fake = open(machine("box"))
        fake.drop()
        settle()
        tap("more-m")
        tap("identify-m")
        compose.onNodeWithText("Connect to change its name.").assertExists()
    }
}
