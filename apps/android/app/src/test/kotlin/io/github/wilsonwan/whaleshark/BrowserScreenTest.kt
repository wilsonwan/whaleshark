package io.github.wilsonwan.whaleshark

import android.content.Intent
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.PageOrigin
import io.github.wilsonwan.whaleshark.connection.PageProblem
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.protocol.SESSION_PORTS
import io.github.wilsonwan.whaleshark.protocol.SESSION_SERVERS
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.float
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.Shadows.shadowOf

@OptIn(ExperimentalCoroutinesApi::class)
class BrowserScreenTest : ShellFixture() {
    private lateinit var fake: FakeMachine
    private var ports = listOf(5173 to "vite")
    private val servers = listOf(PORT_STREAMS, SESSION_PORTS, SESSION_SERVERS)
    private var token = "listener-a"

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
        if (SESSION_SERVERS in features) {
            fake.terminals.offer()
            fake.terminals.add("t1", "Terminal 2")
            fake.answers("ports.stop") { JsonObject(emptyMap()) }
        }
        fake.capabilities("images")
        fake.answers("ports.list") {
            buildJsonObject {
                putJsonArray("ports") {
                    for ((port, program) in ports) addJsonObject {
                        put("port", port)
                        put("program", program)
                        if (SESSION_SERVERS in features && port == 5173) {
                            put("source", "terminal")
                            put("terminal", "t1")
                            put("stopToken", token)
                        }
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
    fun pagesAndTheirStopTargetsAreSeparateAndOnlyVerifiedProgramsCanStop() = runTest {
        ports = listOf(4321 to "shop", 5173 to "site")
        enter(servers)
        tag("browser-port-4321").assertTextContains("In the session folder · shop")
        tag("stop-server-4321").assertDoesNotExist()
        tag("browser-port-5173").assertTextContains("Terminal 2 · site")
        tag("stop-server-5173").assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp)
        tap("browser-port-5173")
        settle()
        assertEquals(PageOrigin("localhost", 5173), page.origin)
        assertTrue(fake.params("ports.stop").isEmpty())
        val before = fake.params("ports.list").size
        fake.change(FakeMachine.settings("discoverSessionPorts" to JsonPrimitive(false)))
        testScheduler.advanceTimeBy(10000)
        settle()
        assertEquals(before, fake.params("ports.list").size)
        tag("browser-page").assertExists()
    }

    @Test
    fun discoveryAndStopStillWorkWhenForwardingIsOff() = runTest {
        ports = emptyList()
        enter(servers, allowed = false)
        tag("server-status").assertTextContains("Pages will appear", substring = true)
        ports = listOf(5173 to "site")
        testScheduler.advanceTimeBy(3100)
        settle()
        tag("browser-port-5173").assertIsNotEnabled()
        val held = fake.hold("ports.stop")
        tap("stop-server-5173")
        settle()
        tag("stop-server-5173").assertIsNotEnabled().assertTextContains("Stopping…")
        ports = emptyList()
        held.complete(Unit)
        settle()
        tag("browser-port-5173").assertDoesNotExist()
        assertTrue(pages.made.isEmpty())
        assertEquals(JsonPrimitive("listener-a"), fake.params("ports.stop").single()["stopToken"])
        tag("browser-allow").assertIsEnabled()
    }

    @Test
    fun aStaleResultGetsANewLookupBeforeTheNextStop() = runTest {
        enter(servers)
        val held = fake.hold("ports.list")
        fake.failNext("ports.stop", "changed", "Changed")
        token = "listener-b"
        tap("stop-server-5173")
        settle()
        tag("stop-server-5173").assertIsNotEnabled()
        held.complete(Unit)
        settle()
        compose.onNodeWithText("The listener changed.", substring = true).assertExists()
        fake.failNext("ports.stop", "busy", "The program is still running.")
        tap("stop-server-5173")
        settle()
        compose.onNodeWithText("The program is still running.").assertExists()
        tag("stop-server-5173").assertIsEnabled()
        assertEquals(JsonPrimitive("listener-b"), fake.params("ports.stop").last()["stopToken"])
        assertTrue(pages.made.isEmpty())
    }

    @Test
    fun turningDiscoveryOffDropsLateRowsAndLeavesManualEntry() = runTest {
        enter(servers)
        val held = fake.hold("ports.list")
        testScheduler.advanceTimeBy(3100)
        settle()
        val before = fake.params("ports.list").size
        testScheduler.advanceTimeBy(10000)
        settle()
        assertEquals(before, fake.params("ports.list").size)
        fake.change(FakeMachine.settings("discoverSessionPorts" to JsonPrimitive(false)))
        held.complete(Unit)
        testScheduler.advanceTimeBy(5000)
        settle()
        tag("server-status").assertTextContains("Find local servers is off.")
        tag("browser-port-5173").assertDoesNotExist()
        assertEquals(before, fake.params("ports.list").size)
        go("3000")
        assertEquals(PageOrigin("localhost", 3000), page.origin)
    }

    @Test
    fun aPreviousConnectionsReplyCannotRestoreAPortOrAStopTarget() = runTest {
        enter(servers)
        val held = fake.hold("ports.list")
        val before = fake.params("ports.list").size
        testScheduler.advanceTimeBy(3100)
        settle()
        assertEquals(before + 1, fake.params("ports.list").size)
        ports = listOf(4321 to "docs")
        fake.restart()
        settle()
        held.complete(Unit)
        settle()
        tag("browser-port-4321").assertTextContains("In the session folder · docs")
        tag("browser-port-5173").assertDoesNotExist()
        tag("stop-server-5173").assertDoesNotExist()
        assertTrue(fake.params("ports.stop").isEmpty())
    }

    @Test
    fun anUnsupportedHostAndAnUnsuccessfulLookupHaveDifferentMessages() = runTest {
        enter(servers)
        fake.failNext("ports.list", "unsupported", "Host")
        testScheduler.advanceTimeBy(3100)
        settle()
        compose.onNodeWithText("Finding local servers requires a Linux host.").assertExists()
        fake.failNext("ports.list", "internal", "Failed")
        tap("retry-servers")
        settle()
        compose.onNodeWithText("Could not look up local servers. Try again.").assertExists()
        tap("retry-servers")
        settle()
        tag("browser-port-5173").assertExists()
    }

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
    fun backDoesNotKeepAnUntouchedPicture() = runTest {
        enter()
        go("5173/product?id=1")
        tap("browser-mark")
        tap("back")
        tag("browser-page").assertExists()
        tag("browser-resume-note").assertDoesNotExist()
    }

    @Test
    fun markPageCapturesAgainAfterReloadOrQueryChangeAndOnlyPictureNoteResumes() = runTest {
        enter()
        go("5173/product?id=1")
        val browser = shell.machines.value!!.single().sessions!!.browser("s1")
        tap("browser-mark")
        tag("mark-page").performTouchInput { click() }
        tag("mark-note").performTextInput("First product")
        val original = compose.runOnIdle { checkNotNull(browser.marking) }
        tap("back")
        tap("browser-reload")
        tap("browser-mark")
        compose.runOnIdle {
            val fresh = checkNotNull(browser.marking)
            assertNotSame(original.bitmap, fresh.bitmap)
            assertTrue(fresh.marks.isEmpty())
            assertTrue(fresh.words.isEmpty())
        }
        tap("back")
        go("5173/product?id=2")
        tap("browser-mark")
        compose.runOnIdle {
            val fresh = checkNotNull(browser.marking)
            assertNotSame(original.bitmap, fresh.bitmap)
            assertEquals("http://localhost:5173/product", fresh.url)
            assertTrue(fresh.marks.isEmpty())
        }
        tap("back")
        tap("browser-resume-note")
        tag("mark-note").assertTextContains("First product")
        compose.runOnIdle {
            assertSame(original, browser.marking)
            assertEquals(1, original.marks.size)
        }
    }

    @Test
    fun onePictureKeepsThePointsBoxAndNoteWithTheDraftOnAWidePage() = runTest {
        enter()
        go("5173/cart?token=1#private")
        fake.uploadMediaType = "image/png"
        val input = shell.machines.value!!.single().sessions!!.composer!!.input
        compose.runOnIdle {
            input.put(Draft("Already here"))
            page.facts.title = "Basket"
            page.facts.canGoBack = true
        }
        tap("browser-width")
        tag("browser-mark").assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        tap("browser-mark")
        tag("mark-add").assertIsNotEnabled()
        tag("mark-page").performTouchInput {
            click(percentOffset(.25f, .25f))
            click(percentOffset(.75f, .25f))
            swipe(percentOffset(.8f, .9f), percentOffset(.2f, .5f))
        }
        tap("mark-erase")
        tag("mark-page").performTouchInput { click(percentOffset(.25f, .25f)) }
        tap("mark-undo")
        tag("mark-note").performTextInput("Move these")
        tap("back")
        tag("browser-page").assertExists()
        assertFalse("back" in page.did)
        tap("browser-resume-note")
        tag("mark-note").assertTextContains("Move these")
        tap("mark-add")
        compose.waitUntil(5000) {
            flush()
            input.draft.chips.singleOrNull()?.ready != null
        }
        val draft = input.draft
        assertEquals("Already here", draft.text)
        assertEquals(1, fake.uploaded.size)
        val note = checkNotNull(draft.chips.single().pageNote)
        assertTrue(note.startsWith("Move these" + PAGE_DATA))
        assertFalse(note.contains("token"))
        assertFalse(note.contains("private"))
        val data = Json.parseToJsonElement(note.lines().dropLast(1).last()).jsonObject
        assertEquals("Basket", data.text("title"))
        assertEquals("http://localhost:5173/cart", data.text("url"))
        assertEquals("40", data.getValue("viewport").jsonObject.text("width"))
        val points = data.getValue("points").jsonArray
        assertEquals(2, points.size)
        assertEquals(.25f, points[0].jsonObject.getValue("x").jsonPrimitive.float, .02f)
        assertEquals(.75f, points[1].jsonObject.getValue("x").jsonPrimitive.float, .02f)
        val box = data.getValue("regions").jsonArray.single().jsonObject
        assertEquals(.2f, box.getValue("x").jsonPrimitive.float, .02f)
        assertEquals(.5f, box.getValue("y").jsonPrimitive.float, .02f)
        assertEquals(.6f, box.getValue("width").jsonPrimitive.float, .02f)
        assertEquals(.4f, box.getValue("height").jsonPrimitive.float, .02f)
        assertEquals(draft.message, UnsentMessage("m", 1, draft.saved()).text)
        assertEquals(draft.message, draft.saved().draft().message)
        compose.onNodeWithText("Move these").performClick()
        compose.onNodeWithText("Basket").assertExists()
        tap("close-picture-note")
        tap("remove-attachment-0")
        assertEquals("Already here", input.draft.message)
    }

    @Test
    fun shortWindowKeepsControlsReachableAndBackLeavesTheNoteBeforeThePage() = runTest {
        enter()
        go("5173")
        tap("browser-mark")
        org.robolectric.RuntimeEnvironment.setQualifiers("w600dp-h320dp")
        compose.activityRule.scenario.recreate()
        settle()
        tag("mark-page").performTouchInput { click() }
        tag("mark-note").performTextInput("Keep this")
        tag("mark-add").performScrollTo().assertHeightIsAtLeast(48.dp).assertIsEnabled()
        tag("mark-cancel").performScrollTo().assertIsDisplayed()
        systemBack()
        settle()
        tag("browser-page").assertExists()
        tap("browser-resume-note")
        tag("mark-note").assertTextContains("Keep this")
        tap("mark-cancel")
        tag("browser-resume-note").assertDoesNotExist()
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
