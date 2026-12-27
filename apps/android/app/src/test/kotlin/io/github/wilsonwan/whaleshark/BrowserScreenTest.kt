package io.github.wilsonwan.whaleshark

import android.content.Intent
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.connection.PageOrigin
import io.github.wilsonwan.whaleshark.connection.PageProblem
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.protocol.SESSION_PORTS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

@OptIn(ExperimentalCoroutinesApi::class)
class BrowserScreenTest : ShellFixture() {
    private lateinit var fake: FakeMachine
    private var ports = listOf(5173 to "vite")

    private suspend fun TestScope.enter(
        features: List<String> = listOf(PORT_STREAMS, SESSION_PORTS),
        allowed: Boolean = true,
    ) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s1"),
                    FakeMachine.settings("allowPortForwardStreams" to JsonPrimitive(allowed)),
                ),
            )
        fake.features = features
        fake.capabilities("images")
        fake.answers("ports.list") {
            buildJsonObject {
                putJsonArray("ports") {
                    for ((port, program) in ports) addJsonObject {
                        put("port", port)
                        put("program", program)
                    }
                }
            }
        }
        openList(fake)
        tap("session-s1")
        loaded("menu-New session")
        tap("menu-New session")
        tap("session-browser")
        settle()
    }

    private fun TestScope.settle() {
        repeat(3) {
            testScheduler.advanceTimeBy(200)
            flush()
        }
    }

    private fun TestScope.go(address: String) {
        tag("browser-address").performTextReplacement(address)
        tag("browser-address").performImeAction()
        settle()
    }

    private val page
        get() = pages.made.last()

    @Test
    fun aShortWindowKeepsThePageMenu() = runTest {
        enter()
        go("3000")
        for (width in listOf(600, 320)) {
            org.robolectric.RuntimeEnvironment.setQualifiers("w${width}dp-h420dp")
            compose.activityRule.scenario.recreate()
            settle()
            tag("menu-Browser").assertWidthIsEqualTo(touchTarget).assertIsDisplayed()
        }
        tag("browser-picture").assertDoesNotExist()
        tap("menu-Browser")
        tag("browser-width").assertExists()
        tag("browser-picture").assertExists()
        tap("browser-close")
        settle()
        tag("browser-page").assertDoesNotExist()
    }

    @Test
    fun aProgramOfTheSessionOpensWithATapAndOnlyThroughItsPort() = runTest {
        enter()
        assertControls()
        tag("browser-port-5173").assertTextContains("vite")
        tap("browser-port-5173")
        settle()
        assertEquals(PageOrigin("localhost", 5173), page.origin)
        assertEquals(listOf("load http://localhost:5173/"), page.did)
        page.stream().close()
        assertEquals(listOf(Triple("s1", 5173, null)), fake.openedPorts)
        tag("browser-page").assertIsDisplayed()
        tag("browser-address").assertTextEquals("localhost:5173")
        assertControls()
    }

    @Test
    fun ipv4DoesNotFallBackToIpv6() = runTest {
        enter(features = listOf(PORT_STREAMS, "portForwardFamily"))
        go("http://127.0.0.1:3000")
        page.stream().close()
        assertEquals(listOf(Triple("s1", 3000, 4)), fake.openedPorts)
    }

    @Test
    fun ipv6OpensSeparatelyFromLocalhost() = runTest {
        enter(features = listOf(PORT_STREAMS, "portForwardFamily"))
        go("3000")
        go("http://[::1]:3000/cart")
        assertEquals(PageOrigin("[::1]", 3000), page.origin)
        assertEquals(2, pages.made.size)
        page.stream().close()
        assertEquals(listOf(Triple("s1", 3000, 6)), fake.openedPorts)
    }

    @Test
    fun anOlderServerCannotChooseTheWrongProgramForIpv6() = runTest {
        enter()
        go("http://127.0.0.1:3000")
        tag("browser-notice").assertTextContains("Update", substring = true)
        go("http://[::1]:3000")
        tag("browser-notice").assertTextContains("Update", substring = true)
        assertTrue(pages.made.isEmpty())
    }

    @Test
    fun anExplicitAddressEnteredOfflineWaitsForAServerThatSupportsIt() = runTest {
        enter()
        fake.drop()
        settle()
        go("127.0.0.1:5173")
        compose.runOnIdle { page.facts.problem = PageProblem.AWAY }
        page.did.clear()
        fake.connect()
        settle()
        assertEquals(emptyList<String>(), page.did)
        compose.onNodeWithText("Update the server to open explicit IP addresses.").assertExists()
        fake.drop()
        settle()
        fake.features = listOf(PORT_STREAMS, "portForwardFamily")
        fake.connect()
        settle()
        assertEquals(listOf("reload"), page.did)
    }

    @Test
    fun reloadingAnOpenIpAddressExplainsWhyTheOlderServerCannotOpenIt() = runTest {
        enter(features = listOf(PORT_STREAMS, "portForwardFamily"))
        go("127.0.0.1:5173")
        page.did.clear()
        fake.drop()
        settle()
        fake.features = listOf(PORT_STREAMS)
        fake.connect()
        settle()
        tap("browser-reload")
        settle()
        assertTrue(page.did.isEmpty())
        compose.onNodeWithText("Update the server to open explicit IP addresses.").assertExists()
    }

    @Test
    fun aTypedAddressOpensAndOthersSayWhyNot() = runTest {
        ports = emptyList()
        enter()
        go("example.com")
        tag("browser-notice").assertTextEquals("Only pages of programs on office open here.")
        go("https://localhost:3000")
        tag("browser-notice").assertTextEquals("Pages with https do not open here. Try http.")
        go("hello")
        tag("browser-notice").assertTextContains("Type a port", substring = true)
        assertTrue(pages.made.isEmpty())
        go("3000/cart")
        tag("browser-notice").assertDoesNotExist()
        assertEquals(listOf("load http://localhost:3000/cart"), page.did)
        tag("browser-address").assertTextEquals("localhost:3000/cart")
        go("3000/other")
        assertEquals(1, pages.made.size)
        go("4000")
        assertEquals(2, pages.made.size)
        assertTrue(pages.made.first().closed)
        assertFalse(page.closed)
    }

    @Test
    fun theLowerRowMovesThePage() = runTest {
        enter()
        tap("browser-port-5173")
        settle()
        tag("browser-back").assertIsNotEnabled()
        tag("browser-forward").assertIsNotEnabled()
        compose.runOnIdle {
            page.facts.canGoBack = true
            page.facts.canGoForward = true
        }
        page.did.clear()
        for (button in listOf("back", "forward", "reload", "width", "width")) tap("browser-$button")
        assertEquals(listOf("back", "forward", "reload", "wide", "narrow"), page.did)
    }

    @Test
    fun anotherAddressThatThePageOpensWaitsForATap() = runTest {
        enter()
        tap("browser-port-5173")
        settle()
        val first = page
        compose.runOnIdle { first.leaving("intent://x#Intent;end") }
        tag("browser-leave").assertDoesNotExist()
        compose.runOnIdle { first.leaving("https://example.com/help") }
        compose.onNodeWithText("The page wants to open example.com.").assertExists()
        assertNull(shadowOf(app).nextStartedActivity)
        tap("browser-leave")
        compose.waitForIdle()
        val opened = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, opened.action)
        assertEquals("https://example.com/help", opened.dataString)
        compose.runOnIdle { first.leaving("http://localhost:4000/admin") }
        settle()
        assertSame(first, page)
        tap("browser-leave")
        settle()
        assertTrue(first.closed)
        assertEquals(PageOrigin("localhost", 4000), page.origin)
        compose.runOnIdle { first.leaving("https://example.com/late") }
        tag("browser-leave").assertDoesNotExist()
    }

    @Test
    fun aFullMessageKeepsThePageOpenWhenThePictureDoesNotFit() = runTest {
        enter()
        go("5173/cart")
        compose.runOnIdle {
            val input = shell.machines.value!!.single().sessions!!.composer!!.input
            val images =
                List(10) { PickedFile("$it.png", 1, true) { byteArrayOf(42).inputStream() } }
            input.attach(checkNotNull(input.attachmentTarget()), images, emptyList())
            assertEquals(10, input.draft.chips.size)
        }
        tap("browser-picture")
        settle()
        compose.waitUntil(5000) {
            flush()
            compose.onAllNodesWithTag("browser-notice").fetchSemanticsNodes().isNotEmpty() ||
                compose.onAllNodesWithTag("browser").fetchSemanticsNodes().isEmpty()
        }
        tag("browser-page").assertIsDisplayed()
        tag("browser-notice").assertTextContains("Only 10 attachments", substring = true)
    }

    @Test
    fun aPictureGoesIntoTheMessageBox() = runTest {
        enter()
        go("5173/cart?token=1")
        tap("browser-picture")
        settle()
        compose.waitUntil(5000) {
            flush()
            compose.onAllNodesWithTag("browser").fetchSemanticsNodes().isEmpty()
        }
        compose.onNodeWithText("localhost-5173-cart.png").assertExists()
        assertFalse(page.closed)
    }

    @Test
    fun thePageStaysUntilItIsClosed() = runTest {
        enter()
        tap("browser-port-5173")
        settle()
        tap("back")
        settle()
        assertFalse(page.closed)
        tap("menu-New session")
        tap("session-browser")
        settle()
        tag("browser-page").assertExists()
        assertEquals(1, pages.made.size)
        tap("menu-Browser")
        tap("browser-close")
        settle()
        assertTrue(page.closed)
        tag("browser-port-5173").assertExists()
    }

    @Test
    fun aLostConnectionSaysSoAndThePageLoadsByItself() = runTest {
        enter()
        tap("browser-port-5173")
        settle()
        fake.drop()
        settle()
        tag("browser-page").assertExists()
        compose.runOnIdle { page.facts.problem = PageProblem.AWAY }
        tag("browser-problem").assertExists()
        page.did.clear()
        fake.connect()
        settle()
        assertEquals(listOf("reload"), page.did)
        tag("browser-page").assertExists()
    }

    @Test
    fun thePageLoadsAgainWhenTheErrorArrivesAfterReconnecting() = runTest {
        enter()
        tap("browser-port-5173")
        settle()
        page.did.clear()
        fake.drop()
        settle()
        fake.connect()
        settle()
        assertTrue(page.did.isEmpty())
        compose.runOnIdle { page.facts.problem = PageProblem.AWAY }
        settle()
        assertEquals(listOf("reload"), page.did)
    }

    @Test
    fun whatDoesNotLoadSaysWhyAndLoadsAgainWithATap() = runTest {
        enter()
        tap("browser-port-5173")
        settle()
        for ((problem, words) in
            mapOf(
                PageProblem.NOTHING_THERE to "Nothing answers at localhost:5173 on office",
                PageProblem.SLOW to "did not answer in time",
                PageProblem.BUSY to "Too many pages",
                PageProblem.NOT_A_PAGE to "is not a web page",
            )) {
            compose.runOnIdle { page.facts.problem = problem }
            compose.onNodeWithText(words, substring = true).assertExists()
            page.did.clear()
            tap("browser-again")
            assertEquals(listOf("reload"), page.did)
        }
        compose.runOnIdle { page.facts.ended = true }
        val before = page
        tap("browser-again")
        settle()
        assertTrue(before.closed)
        assertEquals(listOf("load http://localhost:5173/"), page.did)
    }

    @Test
    fun forwardingThatIsOffTurnsOnHere() = runTest {
        enter(allowed = false)
        tag("browser-port-5173").assertDoesNotExist()
        tap("browser-allow")
        settle()
        assertEquals(
            JsonPrimitive(true),
            fake.params("settings.update").single()["allowPortForwardStreams"],
        )
        tag("browser-port-5173").assertExists()
    }

    @Test
    fun anOlderServerTakesAPortOrSaysWhatToDo() = runTest {
        enter(features = listOf(PORT_STREAMS))
        assertTrue(fake.params("ports.list").isEmpty())
        compose.onNodeWithText("Type the port that a program on office listens on.").assertExists()
        go("5173")
        assertEquals(1, pages.made.size)
    }

    @Test
    fun aServerWithoutStreamsSaysWhatToDo() = runTest {
        enter(features = emptyList())
        compose.onNodeWithText("The server is too old to show pages on the phone.").assertExists()
    }

    @Test
    fun aPhoneWithoutACurrentWebViewSaysWhatToUpdate() = runTest {
        val words = "Update Android System WebView on this phone to see pages."
        pages.needs = browserNeeds()
        enter()
        compose.onNodeWithText(words).assertExists()
        tag("browser-address").assertDoesNotExist()
        assertTrue(fake.params("ports.list").isEmpty())
        assertControls()
    }

    @Test
    fun whatThePageMayNotReachIsNamed() = runTest {
        enter()
        tap("browser-port-5173")
        settle()
        compose.runOnIdle { page.facts.refused = "fonts.example.com" }
        tag("browser-refused").assertTextContains("fonts.example.com", substring = true)
    }
}
