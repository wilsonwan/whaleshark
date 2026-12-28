package io.github.wilsonwan.whaleshark

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.SurfaceTexture
import android.view.TextureView
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.core.view.allViews
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.protocol.AGENT_DESKTOPS
import io.github.wilsonwan.whaleshark.protocol.DESKTOP_CONTROL
import io.github.wilsonwan.whaleshark.protocol.DeviceImage
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.nio.ByteBuffer
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNativeHardwareRenderer

private const val DESKTOP = "desktop/one"

@OptIn(ExperimentalCoroutinesApi::class)
@Config(shadows = [ShadowNativeHardwareRenderer::class])
class DesktopScreenTest : ShellFixture() {
    private lateinit var fake: FakeMachine
    private val devices
        get() = fake.devices

    private val transfer
        get() = devices.attached.keys.single()

    private val input
        get() = fake.sentData.map { it.second }.filter { it[0].toInt() in 3..9 }

    private val shown
        get() =
            fake.sentData
                .map { ByteBuffer.wrap(it.second) }
                .filter { it[0].toInt() == 10 }
                .map { it.getShort(1).toInt() to it.getShort(3).toInt() }

    private fun TestScope.settle() {
        repeat(3) {
            testScheduler.advanceTimeBy(200)
            flush()
        }
    }

    private fun awake() = compose.runOnIdle {
        compose.activity.window.decorView.allViews.any { it.keepScreenOn }
    }

    private suspend fun add(id: String, session: String) {
        devices.add(id, "Editor", kind = "desktop")
        devices.has(id, "session" to JsonPrimitive(session), "platform" to JsonPrimitive("linux"))
    }

    private suspend fun TestScope.enter(
        running: Boolean = true,
        modern: Boolean = true,
        control: Boolean = false,
    ) {
        fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        devices.offer()
        if (modern) fake.features = fake.features + AGENT_DESKTOPS
        if (control) fake.features = fake.features + DESKTOP_CONTROL
        add("desktop/other", "other")
        if (running) add(DESKTOP, "s1")
        openList(fake)
        tap("session-s1")
        settle()
    }

    private suspend fun TestScope.picture() {
        val png =
            testPng(1280, 800) { bitmap ->
                val canvas = Canvas(bitmap)
                val paint = Paint(Paint.ANTI_ALIAS_FLAG)
                paint.color = Color.rgb(32, 38, 48)
                canvas.drawRect(100f, 96f, 1180f, 704f, paint)
                paint.color = Color.rgb(61, 69, 80)
                canvas.drawRect(100f, 96f, 1180f, 146f, paint)
                paint.color = Color.WHITE
                paint.textSize = 26f
                canvas.drawText("Terminal", 586f, 130f, paint)
                canvas.drawText("$ pnpm test", 128f, 200f, paint)
                paint.color = Color.rgb(124, 224, 186)
                canvas.drawText("Tests passed", 128f, 244f, paint)
                canvas.drawCircle(1150f, 120f, 10f, paint)
            }
        devices.size(transfer, 1280, 800)
        devices.picture(transfer, png, full = true, file = true)
        settle()
        tag("device-screen").assertIsDisplayed()
    }

    private suspend fun TestScope.watch(control: Boolean = false) {
        enter(control = control)
        tap("watch-desktop")
        settle()
        assertEquals(JsonPrimitive(DESKTOP), fake.params("devices.attach").single()["device"])
        picture()
        tag("device-control").assertTextEquals("Watching desktop")
        assertTrue(input.isEmpty())
    }

    private suspend fun TestScope.blackPicture() {
        val png = testPng(1280, 800) { Canvas(it).drawColor(Color.BLACK) }
        devices.picture(transfer, png, full = true, file = true)
        settle()
    }

    private suspend fun empty(isEmpty: Boolean) =
        devices.has(DESKTOP, "isEmpty" to if (isEmpty) JsonPrimitive(true) else null)

    private val emptyDesktop
        get() = compose.onNodeWithText("Nothing is open on this desktop")

    @Test
    fun anEmptyDesktopSaysSoUntilAWindowOpensAndStillTakesTouches() = runTest {
        watch()
        blackPicture()
        emptyDesktop.assertDoesNotExist()
        empty(true)
        settle()
        emptyDesktop
            .assertIsDisplayed()
            .assertTextContains("Ask the agent to open a program.")
            .assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.LiveRegion))
        connectionPicture("desktop-empty")
        tap("take-control")
        settle()
        emptyDesktop.assertIsDisplayed()
        tag("device-screen").performTouchInput { click(center) }
        settle()
        assertEquals(listOf(1, 0), input.filter { it[0].toInt() == 8 }.map { it[1].toInt() })
        empty(false)
        settle()
        emptyDesktop.assertDoesNotExist()
        empty(true)
        settle()
        emptyDesktop.assertIsDisplayed()
    }

    @Test
    fun waitingAndAStoppedDesktopWinOverTheEmptyMessage() = runTest {
        enter()
        empty(true)
        tap("watch-desktop")
        settle()
        compose.onNodeWithText("Waiting for the desktop…").assertIsDisplayed()
        emptyDesktop.assertDoesNotExist()
        devices.size(transfer, 1280, 800)
        settle()
        compose.onNodeWithText("Waiting for the desktop…").assertIsDisplayed()
        emptyDesktop.assertDoesNotExist()
        picture()
        emptyDesktop.assertIsDisplayed()
        devices.ended(transfer, "gone")
        settle()
        compose.onNodeWithText("This desktop has stopped.").assertIsDisplayed()
        emptyDesktop.assertDoesNotExist()
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp-night-mdpi", fontScale = 2f)
    fun theEmptyMessageFitsWithLargeTextInTheDark() = runTest {
        watch()
        blackPicture()
        empty(true)
        settle()
        emptyDesktop.assertIsDisplayed()
        connectionPicture("desktop-empty-large-dark")
    }

    @Test
    fun anotherWindowMustGiveBackBeforeThePhoneCanTakeOver() = runTest {
        watch(control = true)
        val conflict = "Another window controls this desktop."
        fake.failNext("devices.control", "conflict", conflict)
        fake.answers("devices.control") { buildJsonObject {} }
        tap("take-control")
        settle()
        connectionPicture("desktop-conflict")
        tag("device-control").assertTextEquals("Watching desktop")
        compose.onNodeWithText(conflict).assertIsDisplayed()
        tag("give-back").assertDoesNotExist()
        assertTrue(input.isEmpty())
        val granted = fake.hold("devices.control")
        tap("take-control")
        settle()
        tag("device-control").assertTextEquals("Watching desktop")
        tag("take-control").assertIsNotEnabled()
        val take = buildJsonObject {
            put("transfer", transfer)
            put("action", "take")
        }
        assertEquals(listOf(take, take), fake.params("devices.control"))
        granted.complete(Unit)
        settle()
        tag("device-control").assertTextEquals("The agent waits")
        compose.onNodeWithText(conflict).assertDoesNotExist()
        compose.mainClock.advanceTimeBy(16000)
        assertTrue(input.isEmpty())
        tap("give-back")
        settle()
        assertEquals(JsonPrimitive(DESKTOP), fake.params("devices.giveBack").single()["device"])
        tag("take-control").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w800dp-h360dp-land-mdpi")
    fun theConflictHidesAndReturnsWithTheLandscapeControls() = runTest {
        watch(control = true)
        val conflict = "Another window controls this desktop."
        fake.failNext("devices.control", "conflict", conflict)
        tap("take-control")
        settle()
        compose.onNodeWithText(conflict).assertIsDisplayed()
        compose.mainClock.advanceTimeBy(4000)
        tag("take-control").assertDoesNotExist()
        compose.onNodeWithText(conflict).assertDoesNotExist()
        tag("device-screen").performTouchInput { click(center) }
        compose.mainClock.advanceTimeBy(500)
        compose.onNodeWithText(conflict).assertIsDisplayed()
        tag("device-screen").performTouchInput { click(center) }
        compose.mainClock.advanceTimeBy(500)
        compose.onNodeWithText(conflict).assertDoesNotExist()
    }

    @Test
    fun aPictureLeftOverFromAnOlderServerCannotGrantControl() = runTest {
        watch()
        val book = checkNotNull(shell.machines.value!!.single().sessions).devices
        val screen = book.screen(DESKTOP)
        fake.drop()
        fake.features = fake.features + DESKTOP_CONTROL
        fake.connect()
        assertTrue(screen.showing)
        assertNull(screen.control)
        book.take(screen)
        assertNull(book.taken)
    }

    @Test
    fun changingPictureQualityReturnsTheDesktopToWatching() = runTest {
        watch(control = true)
        fake.answers("devices.control") { buildJsonObject {} }
        tap("take-control")
        settle()
        tag("give-back").assertIsDisplayed()
        val old = transfer
        costly.value = true
        testScheduler.runCurrent()
        assertNotEquals(old, transfer)
        picture()
        tag("device-control").assertTextEquals("Watching desktop")
        tag("take-control").assertIsDisplayed()
        assertEquals(1, fake.params("devices.control").size)
    }

    @Test
    fun aLateGrantCannotControlAReopenedDesktop() = runTest {
        watch(control = true)
        fake.answers("devices.control") { buildJsonObject {} }
        val granted = fake.hold("devices.control")
        tap("take-control")
        settle()
        val old = transfer
        tap("leave-device")
        settle()
        tap("watch-desktop")
        settle()
        assertNotEquals(old, transfer)
        picture()
        granted.complete(Unit)
        settle()
        tag("device-control").assertTextEquals("Watching desktop")
        tap("take-control")
        settle()
        assertEquals(JsonPrimitive(transfer), fake.params("devices.control").last()["transfer"])
        tag("give-back").assertIsDisplayed()
    }

    @Test
    fun startUsesTheSessionEvenWithoutAndroidTools() = runTest {
        enter(running = false)
        devices.offerTools(hasNone = true)
        devices.desktopSetup = buildJsonObject {
            put("missing", JsonArray(listOf(JsonPrimitive("openbox"))))
            put("command", "apt install openbox")
        }
        devices.becomes("desktop/other", "ready")
        settle()
        tag("watch-desktop").assertDoesNotExist()
        tap("menu-New session")
        tap("session-device")
        settle()
        compose.onNodeWithText("The desktop needs openbox.").assertIsDisplayed()
        compose.onNodeWithText("apt install openbox").assertIsDisplayed()
        fake.failNext("devices.start", "failed", "Too little free memory.")
        tap("start-desktop")
        settle()
        compose.onNodeWithText("Too little free memory.").assertIsDisplayed()
        fake.answers("devices.start") { buildJsonObject { put("device", DESKTOP) } }
        tap("start-desktop")
        settle()
        assertEquals(buildJsonObject { put("session", "s1") }, fake.params("devices.start").last())
        add(DESKTOP, "s1")
        settle()
        picture()
    }

    @Test
    fun theMenuOffersBothTheEmulatorAndTheSessionDesktop() = runTest {
        enter()
        devices.add("pixel", "Pixel")
        devices.becomes("pixel", "ready")
        settle()
        tap("menu-New session")
        tap("session-device")
        settle()
        tag("device-pixel").assertIsDisplayed()
        tag("device-desktop/other").assertDoesNotExist()
        tap("device-$DESKTOP")
        settle()
        picture()
    }

    @Test
    fun aVideoPlaysOnASurfaceThatZoomsWithThePicture() = runTest {
        enter()
        tap("watch-desktop")
        settle()
        devices.size(transfer, 1280, 800)
        settle()
        compose.onNodeWithText("Waiting for the desktop…").assertIsDisplayed()
        // Nothing draws the window here, which is when a real one makes the surface.
        compose.runOnIdle {
            val view = compose.activity.window.decorView.allViews.last { it is TextureView }
            (view as TextureView)
                .surfaceTextureListener!!
                .onSurfaceTextureAvailable(SurfaceTexture(0), 1280, 800)
        }
        settle()
        devices.picture(transfer, "full".encodeToByteArray(), full = true)
        devices.picture(transfer, "next".encodeToByteArray())
        settle()
        compose.onNodeWithText("Waiting for the desktop…").assertDoesNotExist()
        val player = decoders.open.single()
        assertEquals(DeviceImage.Size(1280, 800), player.size)
        assertEquals(listOf("full", "next"), player.pictures)
        tag("device-screen").performTouchInput { doubleClick(center) }
        compose.mainClock.advanceTimeBy(500)
        tag("device-screen").assert(hasStateDescription("Zoomed in"))
        tap("take-control")
        settle()
        tag("device-screen").performTouchInput { click(center) }
        settle()
        assertTrue(input.any { it[0].toInt() == 8 })
        assertEquals(listOf(player), decoders.open)
    }

    @Test
    fun theServerLearnsTheSizeOnThePhoneAndASmallerVideoKeepsTheZoom() = runTest {
        watch()
        compose.mainClock.advanceTimeBy(500)
        settle()
        val (width, height) = shown.single()
        assertEquals(1.6f, width.toFloat() / height, 0.01f)
        tag("device-screen").performTouchInput { doubleClick(center) }
        compose.mainClock.advanceTimeBy(1000)
        settle()
        assertEquals(2, shown.size)
        assertTrue(shown.last().first > width)
        devices.size(transfer, 960, 600, screen = 1280 to 800)
        compose.mainClock.advanceTimeBy(500)
        settle()
        tag("device-screen").assert(hasStateDescription("Zoomed in"))
        assertEquals(2, shown.size)
    }

    @Test
    fun aDesktopThatOnlyLacksVideoSaysWhatMakesItSmoother() = runTest {
        enter(running = false)
        devices.offerTools(hasNone = true)
        devices.desktopSetup = buildJsonObject {
            put("missing", JsonArray(listOf(JsonPrimitive("ffmpeg"))))
            put("command", "apt install ffmpeg")
            put("forVideo", true)
        }
        devices.becomes("desktop/other", "ready")
        settle()
        tap("menu-New session")
        tap("session-device")
        settle()
        compose.onNodeWithText("Install ffmpeg for a smoother picture.").assertIsDisplayed()
    }

    @Test
    fun withoutNegotiationThereIsNoDesktop() = runTest {
        enter(modern = false)
        tag("watch-desktop").assertDoesNotExist()
        tap("menu-New session")
        tag("session-device").assertDoesNotExist()
        assertTrue(fake.params("devices.attach").isEmpty())
    }

    @Test
    fun pinchAndPanDoNotTouchTheDesktop() = runTest {
        watch()
        tag("device-screen").performTouchInput {
            down(0, center - Offset(40f, 0f))
            down(1, center + Offset(40f, 0f))
            moveBy(0, Offset(-60f, 0f))
            moveBy(1, Offset(60f, 0f))
            moveBy(0, Offset(30f, 0f))
            moveBy(1, Offset(30f, 0f))
            up(1)
            up(0)
        }
        settle()
        tag("device-screen").assert(hasStateDescription("Zoomed in"))
        assertTrue(input.isEmpty())
        tap("take-control")
        settle()
        tag("device-screen").performTouchInput { click(center) }
        settle()
        val x = ByteBuffer.wrap(input.last()).getShort(2).toInt() and 65535
        assertTrue(x in 28000..32000)
    }

    @Test
    fun watchZoomAndPointer() = runTest {
        watch()
        assertFalse(awake())
        connectionPicture("desktop-watch")
        assertControls()
        tag("device-screen").performTouchInput { doubleClick(Offset(center.x / 2, center.y)) }
        compose.mainClock.advanceTimeBy(500)
        tag("device-screen").assert(hasStateDescription("Zoomed in"))
        assertTrue(input.isEmpty())
        tap("take-control")
        settle()
        tag("device-control").assertTextEquals("The agent waits")
        assertTrue(awake())
        connectionPicture("desktop-held")
        tag("device-screen").performTouchInput {
            click(Offset(center.x / 2, center.y))
            longClick(center)
            swipe(center, center + Offset(90f, 30f), 180)
        }
        settle()
        val pointer = input.filter { it[0].toInt() == 8 }
        assertEquals(listOf(1, 0, 4, 0, 1), pointer.take(5).map { it[1].toInt() })
        assertEquals(0, pointer.last()[1].toInt())
        assertTrue(pointer.size > 6)
        assertEquals(16384, ByteBuffer.wrap(pointer.first()).getShort(2).toInt() and 65535)
        assertTrue((ByteBuffer.wrap(pointer.last()).getShort(2).toInt() and 65535) in 26000..28000)
        tap("give-back")
        settle()
        assertEquals(JsonPrimitive(DESKTOP), fake.params("devices.giveBack").single()["device"])
        tag("take-control").assertIsDisplayed()
        assertFalse(awake())
        tap("leave-device")
        settle()
        assertTrue(devices.attached.isEmpty())
    }

    @Test
    fun scrollShortcutsAndIdleControl() = runTest {
        watch()
        tap("take-control")
        settle()
        compose.mainClock.advanceTimeBy(16000)
        assertEquals(listOf(4, 4), input.map { it[0].toInt() })
        tag("device-screen").performTouchInput {
            down(0, centerLeft + Offset(90f, 0f))
            down(1, centerRight - Offset(90f, 0f))
            moveBy(0, Offset(0f, -40f))
            moveBy(1, Offset(0f, -40f))
            up(1)
            up(0)
        }
        settle()
        assertTrue(input.drop(2).sumOf { ByteBuffer.wrap(it).getShort(7).toInt() } > 0)
        assertTrue(input.drop(2).all { it[0].toInt() == 4 })
        tap("device-keyboard")
        settle()
        connectionPicture("desktop-keys")
        tap("key-Control")
        tap("key-Alt")
        compose.onNode(isFocused()).performKeyInput { pressKey(Key.H) }
        tap("key-Escape")
        tap("key-Tab")
        tap("key-Up")
        settle()
        assertEquals(listOf(9, 9, 6, 9, 9, 5, 5, 5), input.takeLast(8).map { it[0].toInt() })
        assertEquals(listOf(7, 6, 8), input.takeLast(3).map { it[1].toInt() })
    }

    @Test
    fun lockingLosesControlAndReconnectWatches() = runTest {
        watch()
        tap("take-control")
        settle()
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        settle()
        assertTrue(devices.attached.isEmpty())
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
        picture()
        tag("take-control").assertIsDisplayed()
        fake.drop()
        settle()
        compose.onNodeWithText("Lost connection", substring = true).assertIsDisplayed()
        fake.failNext("devices.list", "failed", "Temporarily unavailable.")
        fake.connect()
        settle()
        compose.onNodeWithText("Connecting…").assertIsDisplayed()
        testScheduler.advanceTimeBy(2500)
        settle()
        picture()
        devices.ended(transfer, "gone")
        settle()
        compose.onNodeWithText("This desktop has stopped.").assertIsDisplayed()
        devices.removed(DESKTOP)
        settle()
        compose.onNodeWithText("This desktop has stopped.").assertIsDisplayed()
        tap("all-devices")
        settle()
        tag("start-desktop").assertIsDisplayed()
    }

    @Test
    fun archivedSessionDetaches() = runTest {
        watch()
        val row = FakeMachine.session("s1")
        val data = row.getValue("data").jsonObject + ("archivedAt" to JsonPrimitive(12))
        fake.change(JsonObject(row + ("data" to JsonObject(data))))
        settle()
        compose.onNodeWithText("This session has ended.").assertIsDisplayed()
        assertTrue(devices.attached.isEmpty())
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp-mdpi", fontScale = 2f)
    fun largeText() = runTest {
        watch()
        connectionPicture("desktop-large-watch")
        tap("take-control")
        settle()
        tap("device-keyboard")
        settle()
        connectionPicture("desktop-large-held")
        for (key in listOf("Escape", "Tab", "Control", "Alt", "Left", "Up", "Down", "Right")) tag(
                "key-$key"
            )
            .assertIsDisplayed()
        tag("give-back").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w640dp-h320dp-land-mdpi", fontScale = 2f)
    fun keyboardLeavesRoomForTheDesktop() = runTest {
        watch()
        tap("take-control")
        settle()
        tap("device-keyboard")
        settle()
        showKeyboardInsets(200)
        settle()
        tag("device-screen").assertHeightIsAtLeast(40.dp)
        tag("key-Right").performScrollTo().assertIsDisplayed()
        tag("give-back").performScrollTo().assertIsDisplayed()
    }

    private suspend fun TestScope.landscape(name: String) {
        watch()
        compose.mainClock.advanceTimeBy(4000)
        tag("take-control").assertDoesNotExist()
        connectionPicture("desktop-$name")
        tag("device-screen").performTouchInput { click(center) }
        compose.mainClock.advanceTimeBy(500)
        tap("take-control")
        settle()
        connectionPicture("desktop-$name-held")
    }

    @Test
    @Config(qualifiers = "w800dp-h360dp-land-mdpi")
    fun phone() = runTest { landscape("phone") }

    @Test
    @Config(qualifiers = "w1920dp-h1080dp-land-mdpi")
    fun fullHD() = runTest { landscape("1080") }

    @Test
    @Config(qualifiers = "w2560dp-h1440dp-land-mdpi")
    fun quadHD() = runTest { landscape("1440") }

    @Test
    @Config(qualifiers = "w3840dp-h2160dp-land-mdpi")
    fun ultraHD() = runTest { landscape("2160") }

    @Test
    @Config(qualifiers = "w1920dp-h1080dp-land-xhdpi")
    fun scaled() = runTest { landscape("scaled") }
}
