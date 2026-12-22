package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

class ConnectionsPageTest : ShellFixture() {
    private val alpha = entry("a", "alpha")
    private val beta = entry("b", "beta")

    private fun entry(id: String, name: String) =
        MachineEntry(id, name, "sam", listOf(Address("$name.example", 22)))

    private fun file() = SavedMachines(app.noBackupFilesDir, app.engine.knownHosts)

    private fun openBoth() {
        file().write(listOf(alpha, beta), alpha, mapOf(alpha.addresses.single() to app.offered))
        val current = shell
        runBlocking { current.load() }
        awaitTag("search")
    }

    private fun openConnections() {
        openSettings("connections")
        tag("connections").assertIsDisplayed()
    }

    /** Waits for [name] one frame at a time, and fails on a frame about the connection beta. */
    private fun awaitWithoutBeta(next: SemanticsMatcher) =
        compose.waitUntil(10000) {
            compose.onAllNodesWithText("beta.example", substring = true).assertCountEquals(0)
            compose.onAllNodes(next).fetchSemanticsNodes().isNotEmpty()
        }

    /** Removes the open connection and waits for [next] before its host keys can be forgotten. */
    private fun removeOpenConnection(next: SemanticsMatcher) {
        tap("configure")
        tag("remove").performScrollTo().performClick()
        val hosts = app.engine.knownHosts
        val field = hosts.javaClass.getDeclaredField("lock").apply { isAccessible = true }
        val lock = checkNotNull(field.get(hosts))
        synchronized(lock) {
            tap("confirm")
            awaitWithoutBeta(next)
        }
    }

    private fun assertAlphaIsGone() {
        compose.waitUntil(10000) { runBlocking { shell.pins(alpha) }.isEmpty() }
        assertEquals(listOf(beta), file().read().entries)
        assertEquals(listOf(beta), shell.machines.value!!.map { it.entry })
        assertNull(app.engine.connections.get("a"))
    }

    @Test
    fun removingFromTheSideMenuReturnsToTheTabUnderneath() {
        openBoth()
        tap("place-BOTS")
        openConnection("a")
        removeOpenConnection(hasText("Coming soon"))
        tag("place-BOTS").assertIsSelected()
        compose.onNodeWithText("Connection settings").assertDoesNotExist()
        assertAlphaIsGone()
    }

    @Test
    fun removingFromTheConnectionsPageReturnsToIt() {
        openBoth()
        openConnections()
        tap("open-a")
        removeOpenConnection(hasTestTag("connections"))
        tag("open-a").assertDoesNotExist()
        tag("open-b").assertIsDisplayed()
        assertAlphaIsGone()
        tap("back")
        tag("settings").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun removingTheLastConnectionClosesItsOpenSession() = runTest {
        openList()
        tap("session-s1")
        tag("conversation").assertIsDisplayed()
        openConnection()
        removeOpenConnection(hasTestTag("start-scan"))
        tag("conversation").assertDoesNotExist()
        compose.onNodeWithText("Connection settings").assertDoesNotExist()
        assertTrue(shell.machines.value!!.isEmpty())
    }

    @Test
    fun aConnectionGoneFromTheSavedListClosesItsPages() {
        openBoth()
        openConnections()
        tap("open-a")
        tap("check-connection")
        file().write(listOf(beta))
        val current = shell
        runBlocking { current.load() }
        awaitWithoutBeta(hasTestTag("connections"))
        compose.onNodeWithText("Connection help").assertDoesNotExist()
        tag("open-b").assertIsDisplayed()
    }

    @Test
    fun settingsListsEveryConnectionAndBackReturnsStepByStep() {
        openBoth()
        tap("side-sheet-open")
        tap("settings-open")
        tag("settings-connections").assertTextContains("2").performClick()
        awaitTag("fix-a")
        tag("fix-b").assertIsDisplayed()
        assertControls()
        tap("open-b")
        tag("connection").assertIsDisplayed()
        compose.onNodeWithText("sam@beta.example:22").assertIsDisplayed()
        systemBack()
        tag("connections").assertIsDisplayed()
        tap("add")
        tag("paste").assertIsDisplayed()
        systemBack()
        tag("connections").assertIsDisplayed()
        systemBack()
        tag("settings").assertIsDisplayed()
        systemBack()
        tag("home").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w840dp-h900dp")
    fun searchOpensThePageBesideTheSettingsListOnAWideScreen() {
        openBoth()
        tap("side-sheet-open")
        tap("settings-open")
        tap("settings-search-open")
        tag("settings-search").performTextInput("ssh connect")
        tap("settings-connections")
        tag("side-sheet").assertDoesNotExist()
        tag("settings").assertIsDisplayed()
        tag("connections").assertIsDisplayed()
        tap("open-a")
        tag("connection").assertIsDisplayed()
        tag("settings-connections").assertIsDisplayed().assertIsSelected()
        compose
            .onNode(hasTestTag("back") and hasAnyAncestor(hasTestTag("connection")))
            .performClick()
        tag("connections").assertIsDisplayed()
    }

    @Test
    fun withoutConnectionsThePageOffersToAddOne() {
        openConnections()
        compose.onNodeWithText("No connections yet.").assertIsDisplayed()
        tap("add")
        tag("paste").assertIsDisplayed()
    }
}
