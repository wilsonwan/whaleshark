package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.Insets
import android.view.WindowInsets
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.PORT_STREAMS
import io.github.wilsonwan.whaleshark.protocol.SESSION_PORTS
import io.github.wilsonwan.whaleshark.protocol.SESSION_SERVERS
import io.github.wilsonwan.whaleshark.protocol.TERMINAL_OPEN_PAGE
import io.github.wilsonwan.whaleshark.protocol.TerminalSize
import io.github.wilsonwan.whaleshark.protocol.WINDOWS_SHELL
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedTerminals
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config

internal fun ShellFixture.showKeyboardInsets(height: Int, statusBar: Int = 0) {
    compose.runOnIdle {
        val keyboard =
            WindowInsets.Builder()
                .setInsets(WindowInsets.Type.statusBars(), Insets.of(0, statusBar, 0, 0))
                .setInsets(WindowInsets.Type.ime(), Insets.of(0, 0, 0, height))
                .build()
        compose.activity.window.decorView.dispatchApplyWindowInsets(keyboard)
    }
}

private val shownLines =
    listOf("$ pnpm dev", "starting", "", "Error: port in use", "  at server.ts", "")
private val pageFeatures = listOf("folder-commands", "command-pages", PORT_STREAMS, SESSION_PORTS)
private const val FORGET = "\u0018\u001b[?1049l\u001bc\u001b[3J"

@OptIn(ExperimentalCoroutinesApi::class)
class TerminalScreenTest : ShellFixture() {
    private lateinit var fake: FakeMachine
    private lateinit var terminals: ScriptedTerminals

    private suspend fun TestScope.enter(prepare: ScriptedTerminals.() -> Unit = {}) {
        fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        terminals = ScriptedTerminals(fake)
        terminals.offer()
        terminals.prepare()
        openList(fake)
        visit()
    }

    private fun TestScope.visit() {
        tap("session-s1")
        loaded("menu-New session")
        tap("menu-New session")
        tap("session-terminal")
        settle()
    }

    private fun TestScope.settle() {
        repeat(3) {
            testScheduler.advanceTimeBy(200)
            flush()
        }
    }

    private fun FakeMachine.sent(method: String, key: String) =
        params(method).map { it.getValue(key).jsonPrimitive.content }

    private val typed
        get() = fake.sent("terminals.input", "data")

    private val drawing
        get() = drawings.made.last()

    private suspend fun TestScope.print(id: String, text: String) {
        fake.print(terminals.attached.getValue(id), text)
        settle()
    }

    private fun copy(text: String) =
        compose.activity
            .getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText("", text))

    private fun choose(item: String) {
        tap("menu-Terminal")
        tap(item)
    }

    @Test
    fun theTerminalMenuRunsTheSavedLine() = runTest {
        val command = buildJsonObject {
            put("name", "Build")
            put("line", "make")
        }
        val folder =
            FakeMachine.project().sessionData {
                putJsonArray("commands") { add(command) }
            }
        fake = FakeMachine(backgroundScope, listOf(folder, FakeMachine.session("s1")))
        fake.features = fake.features + "folder-commands"
        terminals = ScriptedTerminals(fake)
        terminals.offer()
        openList(fake)
        visit()
        fake.failNext("terminals.create", "limit_reached", "Too many terminals")
        choose("menu-Build")
        settle()
        tap("terminal-start-again")
        settle()
        assertEquals(command, fake.params("terminals.create").last()["command"])
        fake.failNext("terminals.create", "terminals_unavailable", "Timed out")
        choose("menu-Build")
        settle()
        tag("terminal-start-again").assertExists()
        terminals.add("late", "Build")
        terminals.exited("late", 0, command)
        settle()
        tag("terminal-start-again").assertDoesNotExist()
    }

    @Test
    fun aSessionWithoutTerminalsGetsOneThatFitsThePhone() = runTest {
        enter()
        assertEquals(1, fake.params("terminals.create").size)
        assertEquals(listOf("50"), fake.sent("terminals.resize", "cols"))
        assertEquals(listOf("30"), fake.sent("terminals.resize", "rows"))
        tag("terminal-screen").assertIsDisplayed()
        tag("terminal-place").assertTextContains("office", substring = true)
        print("t1", "hello")
        assertEquals(FORGET + "hello", drawing.printed.toString())
        assertControls()
    }

    @Test
    fun aRunningTerminalComesBackWithItsEarlierOutput() = runTest {
        enter {
            add("a", "Terminal 1", title = "vim")
            snapshot = 7
        }
        assertTrue(fake.params("terminals.create").isEmpty())
        tag("key-Tab").assertIsNotEnabled()
        print("a", "ear")
        tag("key-Tab").assertIsNotEnabled()
        print("a", "lier now")
        tag("key-Tab").assertIsEnabled()
        assertEquals(FORGET + "earlier now", drawing.printed.toString())
        tap("back")
        settle()
        assertTrue(drawing.closed)
        assertEquals(emptyMap<String, Long>(), terminals.attached)
    }

    @Test
    fun activityReturnsToTheChosenRunningCommandAndFollowsItBackToThePrompt() = runTest {
        fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.features += listOf(SESSION_SERVERS, SESSION_PORTS, PORT_STREAMS)
        terminals = fake.terminals
        terminals.offer()
        terminals.add("a", "Terminal 1", title = "Shell")
        terminals.add("b", "Terminal 2", foreground = "runner")
        fake.answers("ports.list") { buildJsonObject { putJsonArray("ports") {} } }
        openList(fake)
        tap("session-s1")
        loaded("show-background")
        tap("show-background")
        settle()
        tag("background-terminal-a").assertTextContains("Ready · Shell")
        tag("background-terminal-b").assertTextContains("Running · runner")
        tap("background-terminal-b")
        settle()
        tag("terminal-b").assertIsSelected()
        tag("terminal-place").assertTextContains("Running · runner", substring = true)
        assertEquals(setOf("b"), terminals.attached.keys)
        tap("back")
        settle()
        tap("show-background")
        settle()
        tap("background-terminal-b")
        settle()
        tag("terminal-place").assertTextContains("Running · runner", substring = true)
        terminals.foreground("b", null)
        settle()
        tag("terminal-place").assertTextContains("Ready", substring = true)
        tag("key-Tab").assertIsEnabled()
        terminals.exited("b", 0)
        settle()
        tag("terminal-place").assertTextContains("Ended", substring = true)
        assertTrue(fake.params("terminals.create").isEmpty())
        assertTrue(fake.params("terminals.close").isEmpty())
    }

    private fun TestScope.showKeyboard(statusBar: Int = 0) {
        val before = tag("terminal-screen").getBoundsInRoot().bottom
        showKeyboardInsets(144, statusBar)
        settle()
        assertTrue(tag("terminal-screen").getBoundsInRoot().bottom < before)
    }

    @Test
    @Config(qualifiers = "w800dp-h360dp-land-mdpi")
    fun terminalTabsLeaveOutputVisibleAboveTheKeyboard() = runTest {
        enter {
            add("a", "Terminal 1")
            add("b", "Terminal 2")
        }
        showKeyboard(statusBar = 24)
        tap("key-All")
        tag("terminal-screen").assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        tag("key-Alt").assertIsDisplayed()
        tag("key-All").assertIsDisplayed()
        tag("terminal-b").performScrollTo().performClick()
        settle()
        tag("terminal-b").assertIsSelected()
    }

    @Test
    @Config(qualifiers = "w560dp-h360dp-land-mdpi")
    fun extraKeysShareTheRowWhenTabsLeaveNoRoom() = runTest {
        enter {
            add("a", "Terminal 1")
            add("b", "Terminal 2")
        }
        showKeyboard()
        tap("key-All")
        tag("key-Alt").assertIsDisplayed().assertHeightIsAtLeast(48.dp)
        tag("key-Pipe").performScrollTo().assertIsDisplayed().performClick()
        settle()
        assertEquals("|", typed.joinToString(""))
        tag("terminal-screen").assertIsDisplayed()
        tag("key-Stop").assertIsDisplayed()
        tag("key-All").assertIsDisplayed().performClick()
        tag("key-Alt").assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w560dp-h400dp-land-mdpi")
    fun expandedKeysLeaveRoomAboveTheKeyboard() = runTest {
        enter()
        showKeyboard()
        tap("key-All")
        for (name in listOf("key-All", "key-Stop", "terminal-screen", "terminal-all-keys")) tag(
                name
            )
            .assertIsDisplayed()
            .assertHeightIsAtLeast(48.dp)
        tap("key-Stop")
        settle()
        assertEquals("ctrl+c", typed.joinToString(""))
        tap("key-All")
        tag("terminal-all-keys").assertDoesNotExist()
    }

    @Test
    fun ctrlAndAltHoldForTheNextKey() = runTest {
        enter()
        tap("key-Control")
        tag("key-Control").assertIsOn()
        tag("key-Left").assertDoesNotExist()
        tap("key-All")
        tap("key-Left")
        tag("key-Control").assertIsOff()
        tap("key-Alt")
        tag("key-Slash").performScrollTo().performClick()
        tag("key-Pipe").performScrollTo().performClick()
        settle()
        assertEquals("ctrl+<LEFT>alt+/|", typed.joinToString(""))
        for (key in listOf("Escape", "Minus", "Tilde", "Line start", "Line end", "Page up")) tag(
                "key-$key"
            )
            .performScrollTo()
            .assertHeightIsAtLeast(48.dp)
        tap("key-All")
        tag("key-Minus").assertDoesNotExist()
    }

    @Test
    fun keysThatAreCommandsSayWhatTheyDo() = runTest {
        enter()
        tap("key-Stop")
        settle()
        assertEquals("ctrl+c", typed.joinToString(""))
        tap("key-All")
        tap("key-Alt")
        tag("key-End input").performScrollTo().performClick()
        settle()
        assertEquals("ctrl+cctrl+d", typed.joinToString(""))
        tag("key-Alt").assertIsOff()
        tag("key-Control").assertIsOff()
    }

    @Test
    fun theFirstAndTheLastLineTappedWaitInTheMessageBox() = runTest {
        enter { givesText(shownLines) }
        val hold = fake.hold("terminals.read")
        choose("terminal-ask")
        settle()
        tag("terminal-lines-note").assertTextEquals("Loading…")
        hold.complete(Unit)
        settle()
        assertEquals(listOf("t1"), fake.sent("terminals.read", "terminal"))
        tag("terminal-lines-cut").assertDoesNotExist()
        tag("terminal-lines-step").assertTextEquals("Tap the first line")
        tap("terminal-line-4")
        tag("terminal-lines-step").assertTextEquals("Now tap the last line")
        tag("terminal-line-4").assertIsSelected()
        compose.activity.onBackPressedDispatcher.let { compose.runOnUiThread(it::onBackPressed) }
        settle()
        tag("terminal-lines-step").assertTextEquals("Tap the first line")
        tap("terminal-line-4")
        tap("terminal-line-2")
        settle()
        tag("terminals").assertDoesNotExist()
        tag("excerpt-0")
            .assert(hasContentDescription("From Terminal 1: Error: port in use", substring = true))
        assertTrue(typed.isEmpty())
    }

    @Test
    fun linesThatDoNotComeSayWhyAndComeWithTheConnection() = runTest {
        copy("mine")
        enter { givesText(shownLines, cut = true) }
        val hold = fake.hold("terminals.read")
        choose("terminal-ask")
        settle()
        fake.drop()
        settle()
        tag("terminal-lines-note").assertTextEquals("Not connected to office.")
        hold.complete(Unit)
        fake.connect()
        settle()
        tag("terminal-lines-cut").performScrollTo().assertIsDisplayed()
        fake.drop()
        settle()
        tag("terminal-line-3").assertExists()
        assertEquals(
            "mine",
            compose.activity
                .getSystemService(ClipboardManager::class.java)
                .primaryClip!!
                .getItemAt(0)
                .text
                .toString(),
        )
    }

    @Test
    fun anOlderServerOffersNoLines() = runTest {
        enter()
        tap("menu-Terminal")
        tag("terminal-new").assertExists()
        tag("terminal-ask").assertDoesNotExist()
    }

    @Test
    fun aTerminalThatPrintedNothingSaysSo() = runTest {
        enter { givesText(listOf("", " ")) }
        choose("terminal-ask")
        settle()
        tag("terminal-lines-note").assertTextEquals("There are no lines to show.")
    }

    @Test
    fun chosenLinesKeepTheirIndentAndLoseTheEmptyOnesAroundThem() {
        val lines = listOf("", "Error  ", "", "  at server.ts", "", "end")
        assertEquals("Error\n\n  at server.ts", lines.between(4, 0))
        assertEquals("  at server.ts", lines.between(3, 3))
        assertEquals("", lines.between(2, 2))
    }

    @Test
    fun linesGoOutInAFenceThatNothingInThemCanClose() {
        fun written(text: String) =
            listOf(Excerpt(ExcerptKind.TERMINAL, "Terminal 1", text)).with("Why?")
        assertEquals("From Terminal 1:\n\n```\n$ ls\n```\n\nWhy?", written("$ ls"))
        assertEquals("From Terminal 1:\n\n`````\na ````\n`````\n\nWhy?", written("a ````"))
    }

    @Test
    fun anExitedTerminalStopsReceivingThePasteWhileAnotherIsShown() = runTest {
        enter {
            add("a", "Terminal 1")
            add("b", "Terminal 2")
        }
        val hold = fake.hold("terminals.input")
        compose.runOnIdle { drawing.type("a".repeat(100_000)) }
        settle()
        tap("terminal-b")
        settle()
        terminals.exited("a", 0)
        settle()
        hold.complete(Unit)
        settle()
        assertEquals(65_536, typed.single().length)
    }

    private val longPaste = "a".repeat(65_536) + "b".repeat(34_464)

    private suspend fun TestScope.backDuringPaste(
        text: String = longPaste
    ): CompletableDeferred<Unit> {
        enter()
        val hold = fake.hold("terminals.input")
        copy(text)
        choose("terminal-paste")
        settle()
        assertEquals(65_536, typed.single().length)
        tap("back")
        settle()
        assertTrue(drawing.closed)
        return hold
    }

    @Test
    fun backFinishesThePasteOnceAfterTheTerminalCloses() = runTest {
        backDuringPaste().complete(Unit)
        settle()
        assertEquals(listOf("t1", "t1"), fake.sent("terminals.input", "terminal"))
        assertEquals(longPaste, typed.joinToString(""))
    }

    @Test
    fun typingAfterReopeningWaitsForThePaste() = runTest {
        val hold = backDuringPaste()
        tap("menu-New session")
        tap("session-terminal")
        settle()
        compose.runOnIdle { drawing.type("c") }
        settle()
        assertEquals(1, typed.size)
        hold.complete(Unit)
        settle()
        assertEquals(longPaste + "c", typed.joinToString(""))
    }

    private suspend fun TestScope.stopDuringPaste(stop: suspend TestScope.() -> Unit) {
        val pieces = listOf("a".repeat(65_536), "b".repeat(65_536))
        val first = backDuringPaste(pieces.joinToString("") + "c")
        val second = fake.hold("terminals.input")
        first.complete(Unit)
        settle()
        assertEquals(pieces, typed)
        stop()
        settle()
        second.complete(Unit)
        settle()
        assertEquals(pieces, typed)
    }

    @Test
    fun aDisconnectAfterBackStopsThePaste() = runTest {
        stopDuringPaste {
            fake.drop()
            settle()
            fake.connect()
        }
    }

    @Test
    fun anExitAfterBackStopsThePaste() = runTest {
        stopDuringPaste { terminals.exited("t1", 0) }
    }

    @Test
    fun switchingTabsFinishesThePasteInTheFirstTerminal() = runTest {
        enter {
            add("a", "Terminal 1")
            add("b", "Terminal 2")
        }
        val hold = fake.hold("terminals.input")
        val text = "a".repeat(100_000)
        copy(text)
        choose("terminal-paste")
        settle()
        assertEquals(65_536, typed.single().length)
        tap("terminal-b")
        settle()
        hold.complete(Unit)
        settle()
        assertEquals(listOf("a", "a"), fake.sent("terminals.input", "terminal"))
        assertEquals(text, typed.joinToString(""))
    }

    @Test
    fun aPasteOfSeveralLinesAsksFirst() = runTest {
        enter()
        copy("ls -a")
        choose("terminal-paste")
        settle()
        assertEquals(listOf("ls -a"), typed)
        copy("one\ntwo\u001b\n")
        choose("terminal-paste")
        settle()
        tag("terminal-paste-dialog").assertExists()
        compose.onNodeWithText("Paste 2 lines?").assertExists()
        tap("terminal-paste-cancel")
        settle()
        assertEquals(1, typed.size)
        choose("terminal-paste")
        tap("terminal-paste-confirm")
        settle()
        assertEquals(listOf("ls -a", "one\rtwo\r"), typed)
        tag("terminal-paste-dialog").assertDoesNotExist()
    }

    @Test
    fun aConfirmedPasteNeedsOnlyOneYesAcrossKeyboardCallbacks() = runTest {
        enter()
        compose.runOnIdle {
            drawing.onPaste = { text ->
                drawing.type("\u001b[200~")
                drawing.type(text.take(4))
                drawing.type(text.drop(4))
                drawing.type("\u001b[201~")
            }
        }
        copy("one\ntwo\nthree")
        choose("terminal-paste")
        settle()
        assertTrue(typed.isEmpty())
        tap("terminal-paste-confirm")
        settle()
        assertEquals(listOf("\u001b[200~one\rtwo\rthree\u001b[201~"), typed)
        tag("terminal-paste-dialog").assertDoesNotExist()
        compose.runOnIdle { drawing.type("\u001b[200~four\nfive\u001b[201~") }
        settle()
        compose.onNodeWithText("Paste 2 lines?").assertExists()
        tap("terminal-paste-confirm")
        settle()
        assertEquals("\u001b[200~four\rfive\u001b[201~", typed.last())
    }

    @Test
    fun twoPastesCanBeOnTheWayThroughTheEmulator() = runTest {
        enter()
        val requests = mutableListOf<String>()
        compose.runOnIdle { drawing.onPaste = { requests += it } }
        copy("first\nsecond")
        choose("terminal-paste")
        tap("terminal-paste-confirm")
        settle()
        copy("third")
        choose("terminal-paste")
        settle()
        assertEquals(listOf("first\rsecond", "third"), requests)
        assertTrue(typed.isEmpty())
        compose.runOnIdle { requests.forEach { drawing.type(it) } }
        settle()
        tag("terminal-paste-dialog").assertDoesNotExist()
        assertEquals(requests.joinToString(""), typed.joinToString(""))
    }

    @Test
    fun aYesAppliesOnlyToTheTextShownAndOnlyOnThisConnection() = runTest {
        enter()
        compose.runOnIdle { drawing.onPaste = {} }
        copy("one\ntwo")
        choose("terminal-paste")
        tap("terminal-paste-confirm")
        settle()
        compose.runOnIdle { drawing.type("other\nlines") }
        settle()
        tag("terminal-paste-dialog").assertExists()
        tap("terminal-paste-cancel")
        settle()
        assertTrue(typed.isEmpty())
        fake.drop()
        settle()
        fake.connect()
        settle()
        compose.runOnIdle { drawing.type("one\rtwo") }
        settle()
        tag("terminal-paste-dialog").assertExists()
        assertTrue(typed.isEmpty())
    }

    @Test
    fun aPendingPasteWaitsForTheTerminalToReconnect() = runTest {
        enter()
        copy("one\ntwo")
        choose("terminal-paste")
        fake.drop()
        settle()
        tag("terminal-paste-confirm").assertIsNotEnabled()
        fake.connect()
        settle()
        tap("terminal-paste-confirm")
        settle()
        assertEquals(listOf("one\rtwo"), typed)
    }

    @Test
    fun severalLinesFromThePhonesKeyboardAskFirstToo() = runTest {
        enter()
        compose.runOnIdle {
            drawing.type("a")
            drawing.type("\r")
            drawing.type("\u001b\r")
        }
        settle()
        assertEquals("a\r\u001b\r", typed.joinToString(""))
        compose.runOnIdle { drawing.type("\u001b[200~\t\r\u001b[201~") }
        settle()
        tag("terminal-paste-dialog").assertExists()
        assertEquals("a\r\u001b\r", typed.joinToString(""))
        tap("terminal-paste-cancel")
        settle()
        compose.runOnIdle { drawing.type("one\rtwo") }
        settle()
        compose.onNodeWithText("Paste 2 lines?").assertExists()
        assertEquals("a\r\u001b\r", typed.joinToString(""))
        tap("terminal-paste-confirm")
        settle()
        assertEquals("a\r\u001b\rone\rtwo", typed.joinToString(""))
    }

    @Test
    fun aLostConnectionSaysSoAndTheTerminalGoesOnByItself() = runTest {
        enter()
        print("t1", "before")
        val first = drawing
        fake.drop()
        settle()
        tag("terminal-note").assertTextContains("Not connected to office.", substring = true)
        tag("key-Tab").assertIsNotEnabled()
        compose.runOnIdle { first.fits(TerminalSize(50, 27)) }
        fake.connect()
        settle()
        tag("terminal-note").assertDoesNotExist()
        tag("key-Tab").assertIsEnabled()
        assertSame(first, drawing)
        assertNull(first.asked)
        assertEquals(2, fake.params("terminals.attach").size)
        print("t1", "after")
        assertEquals(FORGET + "before" + FORGET + "after", first.printed.toString())
    }

    @Test
    fun aNewTerminalNeedsTheConnection() = runTest {
        enter { givesText(shownLines) }
        fake.drop()
        settle()
        tap("menu-Terminal")
        tag("terminal-new").assertIsNotEnabled()
        tag("terminal-ask").assertIsNotEnabled()
    }

    @Test
    @Config(qualifiers = "w560dp-h400dp-land-mdpi")
    fun aTightScreenKeepsTheMinimumGridUntilTheRoomChanges() = runTest {
        drawings.room = TerminalSize(15, 3)
        enter()
        showKeyboard()
        val minimum = TerminalSize(20, 5)
        assertEquals(minimum, drawing.asked)
        assertEquals(minimum, drawing.resized)
        assertEquals(listOf("20"), fake.sent("terminals.resize", "cols"))
        assertEquals(listOf("5"), fake.sent("terminals.resize", "rows"))
        drawings.room = TerminalSize(41, 12)
        showKeyboardInsets(0)
        settle()
        assertNull(drawing.asked)
        assertEquals(drawings.room, drawing.resized)
        assertEquals(listOf("20", "41"), fake.sent("terminals.resize", "cols"))
        assertEquals(listOf("5", "12"), fake.sent("terminals.resize", "rows"))
    }

    @Test
    fun aTerminalThatAnotherDeviceSizedIsTakenBackWithATap() = runTest {
        enter()
        terminals.resized("t1", 120, 40)
        settle()
        assertEquals(TerminalSize(120, 40), drawing.asked)
        assertEquals(drawing.asked, drawing.resized)
        val before = fake.params("terminals.resize").size
        compose.runOnIdle { drawing.fits(TerminalSize(120, 40)) }
        settle()
        assertEquals(before, fake.params("terminals.resize").size)
        compose.runOnIdle { drawing.acts.tapped() }
        settle()
        assertNull(drawing.asked)
        assertTrue(drawing.keyboard)
        assertEquals(drawings.room, drawing.resized)
        assertEquals(before + 1, fake.params("terminals.resize").size)
        assertEquals("50", fake.sent("terminals.resize", "cols").last())
    }

    @Test
    fun typingWaitsForTheLastByteAtTheNewWidth() = runTest {
        enter()
        choose("terminal-keyboard")
        settle()
        assertTrue(drawing.typing)
        assertTrue(drawing.keyboard)
        terminals.snapshot = 4
        compose.runOnIdle { drawing.fits(TerminalSize(40, 30)) }
        settle()
        assertFalse(drawing.typing)
        assertFalse(drawing.keyboard)
        tag("terminal-note").assertTextEquals("Typing paused.")
        compose.runOnIdle { drawing.acts.keyboardShown(false) }
        print("t1", "abc")
        assertFalse(drawing.typing)
        assertFalse(drawing.keyboard)
        compose.runOnIdle { drawing.type("reply") }
        print("t1", "d")
        assertTrue(drawing.printed.endsWith("abcd"))
        assertTrue(drawing.keyboard)
        assertTrue(drawing.typing)
        tag("terminal-note").assertDoesNotExist()
        compose.runOnIdle { drawing.type("x") }
        settle()
        assertEquals(listOf("x"), typed)
        compose.runOnIdle { drawing.acts.keyboardShown(false) }
        settle()
        assertFalse(drawing.keyboard)
    }

    @Test
    fun anotherWidthFetchesTheLinesWrappedToIt() = runTest {
        enter()
        fun attaches() = fake.params("terminals.attach").size
        val before = attaches()
        compose.runOnIdle { drawing.fits(TerminalSize(50, 12)) }
        settle()
        assertEquals(before, attaches())
        compose.runOnIdle { drawing.fits(TerminalSize(40, 12)) }
        settle()
        assertEquals(before + 1, attaches())
        assertEquals(1, terminals.attached.size)
        tag("key-Tab").assertIsEnabled()
        val resizes = fake.params("terminals.resize").size
        terminals.resized("t1", 30, 12)
        settle()
        assertEquals(before + 2, attaches())
        assertEquals(resizes, fake.params("terminals.resize").size)
        compose.runOnIdle { drawing.type("a") }
        settle()
        assertEquals(listOf("a"), typed)
    }

    @Test
    fun choosingATabWhileATerminalStartsKeepsThatTabAttached() = runTest {
        enter {
            add("a", "A")
            add("b", "B")
        }
        val hold = fake.hold("terminals.create")
        choose("terminal-new")
        settle()
        tap("terminal-b")
        settle()
        terminals.resized("b", 50, 30)
        settle()
        val transfer = terminals.attached.getValue("b")
        hold.complete(Unit)
        settle()
        tag("terminal-t1").assertExists()
        tag("terminal-b").assertIsSelected()
        assertEquals(mapOf("b" to transfer), terminals.attached)
    }

    @Test
    fun theShellWarningBelongsToTheAffectedTerminal() = runTest {
        val warning = "Git Bash is no longer installed. Using Automatic (PowerShell 7)."
        val command = buildJsonObject {
            put("name", "Build")
            put("line", "make")
        }
        enter {
            fake.features += WINDOWS_SHELL
            add("a", "Build", shellWarning = warning)
            runs("a", command)
            add("b", "Terminal 1")
        }
        tag("terminal-note").assertTextEquals(warning)
        tap("terminal-b")
        settle()
        tag("terminal-note").assertDoesNotExist()
        tap("terminal-a")
        settle()
        tag("terminal-note").assertTextEquals(warning)
    }

    @Test
    fun severalTerminalsAreChosenByNameAndClosingARunningOneAsks() = runTest {
        enter {
            add("a", "Terminal 1")
            add("b", "Terminal 2", byAgent = true)
        }
        tag("terminal-a").assertIsSelected()
        tag("terminal-b").assertContentDescriptionEquals("Terminal 2, agent")
        tap("terminal-b")
        settle()
        assertEquals(setOf("b"), terminals.attached.keys)
        choose("terminal-new")
        settle()
        tag("terminal-t1").performScrollTo().assertIsSelected()
        choose("terminal-close")
        tap("terminal-close-cancel")
        settle()
        assertTrue(fake.params("terminals.close").isEmpty())
        choose("terminal-close")
        tap("terminal-close-confirm")
        settle()
        tag("terminal-t1").assertDoesNotExist()
        tag("terminal-b").assertIsSelected()
        terminals.exited("b", 3)
        settle()
        tag("terminal-note").assertTextEquals("Process exited with code 3")
        tag("terminal-keys").assertDoesNotExist()
        choose("terminal-close")
        settle()
        tag("terminal-b").assertDoesNotExist()
        assertEquals(listOf("t1", "b"), fake.sent("terminals.close", "terminal"))
        terminals.removed("a")
        settle()
        tag("terminal-first").assertIsDisplayed()
        assertEquals(1, fake.params("terminals.create").size)
    }

    @Test
    fun onlyTheDisplayedTransferCanOpenAPageAndBackReturnsToIt() = runTest {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s1"),
                    FakeMachine.settings("allowPortForwardStreams" to JsonPrimitive(true)),
                ),
            )
        fake.features += listOf(PORT_STREAMS, TERMINAL_OPEN_PAGE)
        terminals = ScriptedTerminals(fake)
        terminals.offer()
        terminals.add("a", "Terminal 1")
        terminals.add("b", "Terminal 2")
        openList(fake)
        visit()
        val stale = terminals.attached.getValue("a")
        tap("terminal-b")
        settle()
        val current = terminals.attached.getValue("b")
        val local = "http://localhost:4321/sign-in?from=terminal#continue"
        suspend fun request(id: String, transfer: Long, url: String = local) {
            fake.emit(
                Event(
                    "terminals.openPage",
                    buildJsonObject {
                        put("terminal", id)
                        put("transfer", transfer)
                        put("url", url)
                    },
                )
            )
            settle()
        }
        request("b", stale)
        request("a", current)
        tag("browser-page").assertDoesNotExist()
        request("b", current, "https://localhost:4321/sign-in")
        tag("terminal-copy-address").assertExists()
        tag("terminal-open-site").assertDoesNotExist()
        tap("terminal-dismiss-page")
        request("b", current, "http://127.0.0.2:4321")
        tag("terminal-copy-address").assertExists()
        tag("terminal-open-site").assertDoesNotExist()
        tap("terminal-dismiss-page")
        request("b", current, "http://%6cocalhost:4321/")
        tag("terminal-copy-address").assertExists()
        tag("terminal-open-site").assertDoesNotExist()
        tap("terminal-dismiss-page")
        request("b", current, "https://münchen.de/#a#b")
        tag("terminal-copy-address").assertExists()
        tag("terminal-open-site").assertExists()
        tap("terminal-dismiss-page")
        request("b", current, "https://example.org/login")
        tag("terminal-open-site").assertExists()
        tap("terminal-dismiss-page")
        request("b", current)
        tag("browser-page").assertIsDisplayed()
        systemBack()
        settle()
        tag("terminal-b").assertIsSelected()
        request("b", current)
        tag("browser-page").assertDoesNotExist()
    }

    @Test
    fun backFromALinkReturnsToTheSameTerminalAfterRotation() = runTest {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("s1"),
                    FakeMachine.settings("allowPortForwardStreams" to JsonPrimitive(true)),
                ),
            )
        fake.features += PORT_STREAMS
        terminals = ScriptedTerminals(fake)
        terminals.offer()
        terminals.add("a", "Terminal 1")
        terminals.add("b", "Terminal 2")
        openList(fake)
        visit()
        tap("terminal-b")
        settle()
        compose.runOnIdle { drawing.acts.openLink("http://localhost:3000") }
        tap("open-link")
        settle()
        tag("browser-page").assertIsDisplayed()
        org.robolectric.RuntimeEnvironment.setQualifiers("w800dp-h420dp")
        compose.activityRule.scenario.recreate()
        settle()
        tag("browser-back").assertIsNotEnabled()
        systemBack()
        settle()
        tag("terminal-b").assertIsSelected()
        systemBack()
        settle()
        tap("menu-New session")
        tap("session-browser")
        settle()
        tag("browser-page").assertIsDisplayed()
        systemBack()
        settle()
        tag("conversation").assertIsDisplayed()
    }

    private var ports = emptyList<Int>()

    private suspend fun TestScope.enterWithPage(
        page: String? = "http://localhost:5173/admin",
        features: List<String> = pageFeatures,
        state: ScriptedTerminals.(JsonObject) -> Unit = { runs("a", it) },
    ) {
        val command = buildJsonObject {
            put("name", "Dev")
            put("line", "make dev")
        }
        val saved =
            if (page == null) command else JsonObject(command + ("page" to JsonPrimitive(page)))
        val folder = FakeMachine.project().sessionData { put("commands", JsonArray(listOf(saved))) }
        val settings = FakeMachine.settings("allowPortForwardStreams" to JsonPrimitive(true))
        fake = FakeMachine(backgroundScope, listOf(folder, FakeMachine.session("s1"), settings))
        fake.features += features
        fake.answers("ports.list") {
            buildJsonObject {
                putJsonArray("ports") { for (port in ports) addJsonObject { put("port", port) } }
            }
        }
        terminals = ScriptedTerminals(fake)
        terminals.offer()
        terminals.add("a", "Dev")
        terminals.state(command)
        openList(fake)
        visit()
    }

    private val looks
        get() = fake.params("ports.list").size

    private fun TestScope.after(seconds: Int) {
        repeat(seconds) {
            testScheduler.advanceTimeBy(1000)
            compose.mainClock.advanceTimeBy(1000)
            flush()
        }
    }

    @Test
    fun theLineWaitsForThePageAndOpensItInTheBrowser() = runTest {
        enterWithPage()
        tag("terminal-place").assertTextContains("Running · make dev", substring = true)
        compose.onNodeWithText("Waiting for localhost:5173.").assertIsDisplayed()
        assertEquals(1, looks)
        ports = listOf(3000)
        after(10)
        assertEquals(4, looks)
        compose.onNodeWithText("Waiting for localhost:5173.").assertExists()
        ports = listOf(5173)
        after(3)
        compose.onNodeWithText("localhost:5173 is ready.").assertIsDisplayed()
        val found = looks
        after(9)
        assertEquals(found, looks)

        showKeyboardInsets(300)
        settle()
        tag("terminal-page").assertDoesNotExist()
        showKeyboardInsets(0)
        settle()
        tap("terminal-page")
        settle()
        tag("browser-page").assertIsDisplayed()
        assertEquals(listOf("load http://localhost:5173/admin"), pages.made.single().did)
        systemBack()
        settle()
        tag("terminal-screen").assertIsDisplayed()
        compose.onNodeWithText("localhost:5173 is ready.").assertIsDisplayed()

        terminals.exited("a", 3)
        settle()
        tag("terminal-page").assertDoesNotExist()
        compose.onNodeWithText("Process exited with code 3").assertExists()
    }

    @Test
    fun turningDiscoveryOffStopsTheSavedPageLookupWithoutEndingTheCommand() = runTest {
        enterWithPage(features = pageFeatures + SESSION_SERVERS)
        assertEquals(1, looks)
        fake.change(FakeMachine.settings("discoverSessionPorts" to JsonPrimitive(false)))
        settle()
        tag("terminal-page").assertDoesNotExist()
        tag("terminal-place").assertTextContains("Running · make dev", substring = true)
        after(10)
        assertEquals(1, looks)
        assertTrue(fake.params("terminals.close").isEmpty())
    }

    @Test
    fun thePageOpensBeforeItIsReadyAndTheLooksRestMeanwhile() = runTest {
        enterWithPage()
        tap("terminal-page")
        settle()
        tag("browser-page").assertIsDisplayed()
        val before = looks
        after(9)
        assertEquals(before, looks)
        systemBack()
        settle()
        compose.onNodeWithText("Waiting for localhost:5173.").assertIsDisplayed()
        assertEquals(before + 1, looks)
        fake.drop()
        settle()
        tag("terminal-page").assertDoesNotExist()
        after(9)
        assertEquals(before + 1, looks)
        fake.connect()
        ports = listOf(5173)
        after(3)
        compose.onNodeWithText("localhost:5173 is ready.").assertIsDisplayed()
    }

    @Test
    fun aCommandWithoutAPageForThisPhoneHasNoLine() = runTest {
        enterWithPage(page = null)
        tag("terminal-screen").assertIsDisplayed()
        tag("terminal-page").assertDoesNotExist()
        assertEquals(0, looks)
    }

    @Test
    fun anEncryptedPageHasNoLine() = runTest {
        enterWithPage(page = "https://localhost:5173/")
        tag("terminal-page").assertDoesNotExist()
        assertEquals(0, looks)
    }

    @Test
    fun anotherTerminalAndAnEndedCommandHaveNoLine() = runTest {
        enterWithPage { add("b", "Terminal 2") }
        tag("terminal-page").assertDoesNotExist()
        terminals.exited(
            "a",
            0,
            buildJsonObject {
                put("name", "Dev")
                put("line", "make dev")
            },
        )
        settle()
        tag("terminal-page").assertDoesNotExist()
        assertEquals(0, looks)
    }

    @Test
    fun theLineNeedsPortsStreamsAndPages() = runTest {
        enterWithPage(features = pageFeatures - SESSION_PORTS)
        tag("terminal-page").assertDoesNotExist()
        fake.features -= PORT_STREAMS
        fake.features += SESSION_PORTS
        fake.drop()
        fake.connect()
        after(3)
        tag("terminal-page").assertDoesNotExist()
        assertEquals(0, looks)
        fake.features += PORT_STREAMS
        fake.drop()
        fake.connect()
        after(3)
        tag("terminal-page").assertExists()
    }

    @Test
    fun whatAProgramPrintsOpensNothingWithoutAYes() = runTest {
        enter { add("a", "Terminal 1") }
        copy("mine")
        print("a", "\u001b]52;c;eW91cnM=\u0007")
        assertEquals(
            "mine",
            compose.activity
                .getSystemService(ClipboardManager::class.java)
                .primaryClip!!
                .getItemAt(0)
                .text
                .toString(),
        )
        compose.runOnIdle { drawing.acts.openLink("https://example.com/docs") }
        compose.waitForIdle()
        compose.onNodeWithText("https://example.com/docs").assertExists()
        assertNull(org.robolectric.Shadows.shadowOf(app).nextStartedActivity)
    }

    @Test
    fun anOldServerAndAFailedStartSayWhatToDo() = runTest {
        fake = openList()
        fake.failNext("terminals.list", "unknown_method", "Unknown method")
        visit()
        compose.onNodeWithText("The server is too old for terminals.").assertIsDisplayed()
        tag("terminal-start-again").assertDoesNotExist()
        settle()
        tap("back")
        settle()
        terminals = ScriptedTerminals(fake)
        terminals.offer()
        fake.failNext("terminals.create", "limit_reached", "This session has too many terminals")
        tap("menu-New session")
        tap("session-terminal")
        settle()
        compose.onNodeWithText("This session has too many terminals").assertIsDisplayed()
        tap("terminal-start-again")
        settle()
        tag("terminal-screen").assertIsDisplayed()
    }
}
