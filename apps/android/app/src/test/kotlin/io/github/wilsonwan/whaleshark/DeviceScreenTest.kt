package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import android.graphics.SurfaceTexture
import android.view.Surface
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performKeyInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pressKey
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DeviceAct
import io.github.wilsonwan.whaleshark.protocol.DeviceInputs
import io.github.wilsonwan.whaleshark.protocol.DeviceUse
import io.github.wilsonwan.whaleshark.protocol.PersonOnDevice
import io.github.wilsonwan.whaleshark.protocol.TouchPhase
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.robolectric.annotation.Config

private const val PIXEL = "emulator-5554"
private const val SMALL = "emulator-5556"
private const val PHONE = "phone-1"

@OptIn(ExperimentalCoroutinesApi::class)
class DeviceScreenTest : ShellFixture() {
    private lateinit var fake: FakeMachine
    private val devices
        get() = fake.devices

    private fun session(state: String = "idle"): JsonObject {
        val whole = FakeMachine.session("s1")
        val data = whole.getValue("data").jsonObject + ("state" to JsonPrimitive(state))
        return JsonObject(whole + ("data" to JsonObject(data)))
    }

    private val runningTests = buildJsonObject {
        put("id", "tool-1")
        put("kind", "tool")
        put("seq", 1)
        put("rev", 1)
        put("author", "Agent")
        put("time", 1)
        put("status", "running")
        put("duration", JsonNull)
        putJsonObject("tool") {
            put("kind", "command")
            put("command", "pnpm test")
            put("output", "")
            put("outputTruncated", false)
            put("exitCode", JsonNull)
        }
    }

    private suspend fun TestScope.enter(
        state: String = "idle",
        vararg names: String,
        control: Boolean = true,
        desktop: Boolean = false,
        conditions: Boolean = false,
    ) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), session(state)),
                mapOf("s1" to listOf(runningTests)),
            )
        devices.offer(control)
        if (conditions) {
            fake.features = fake.features + "device-test-controls"
            fake.answers("devices.conditions") {
                buildJsonObject {
                    put("app", "org.example.demo")
                    put("fontScale", 1.2345)
                    put(
                        "available",
                        kotlinx.serialization.json.JsonArray(
                            listOf(JsonPrimitive("fontScale"), JsonPrimitive("location"))
                        ),
                    )
                }
            }
            fake.answers("devices.setCondition") {
                buildJsonObject {
                    put("fontScale", 1.5)
                    put(
                        "available",
                        kotlinx.serialization.json.JsonArray(listOf(JsonPrimitive("fontScale"))),
                    )
                }
            }
        }
        if (desktop) fake.features = fake.features + "agent-desktops"
        for ((id, name) in listOf(PIXEL, SMALL).zip(names)) devices.add(id, name)
        openList(fake)
        tap("session-s1")
        settle()
    }

    private fun TestScope.settle(millis: Long = 200) {
        repeat(3) {
            testScheduler.advanceTimeBy(millis)
            flush()
        }
    }

    private fun TestScope.watch() {
        tap("menu-New session")
        tap("session-device")
        settle()
    }

    private val transfer
        get() = devices.attached.keys.single()

    private fun sent(transfer: Long) =
        fake.sentData.filter { it.first == transfer }.map { (_, data) -> data }

    private fun count(name: String) =
        compose.onAllNodes(hasTestTag(name)).fetchSemanticsNodes().size

    private fun png(): ByteArray {
        val out = ByteArrayOutputStream()
        Bitmap.createBitmap(9, 20, Bitmap.Config.ARGB_8888)
            .compress(Bitmap.CompressFormat.PNG, 100, out)
        return out.toByteArray()
    }

    @Test
    fun theOnlyDeviceOpensAtOnceAndEveryFrameIsConfirmed() = runTest {
        enter("idle", "Pixel 9")
        tap("menu-New session")
        tag("session-device").assertTextContains("Device")
        tap("session-device")
        settle()
        tag("device").assertIsDisplayed()
        compose.onNodeWithText("Pixel 9").assertIsDisplayed()
        compose.onNodeWithText("Android 17 on office").assertIsDisplayed()
        assertEquals(listOf("high"), devices.attached.values.toList())
        val transfer = transfer
        devices.size(transfer, 1080, 2400)
        devices.picture(transfer, ByteArray(70), full = true)
        settle()
        assertEquals(
            listOf(5, 85),
            sent(transfer).filter { it[0].toInt() == 1 }.map { ByteBuffer.wrap(it).getInt(1) },
        )
        assertControls()
        tap("back")
        settle()
        tag("conversation").assertIsDisplayed()
        settle(1000)
        assertTrue(devices.attached.isEmpty())
        assertTrue(devices.watched)
    }

    @Test
    fun thisPhoneIsNotShownToItself() = runTest {
        val own = readOwnMark()
        assumeTrue(own != null)
        enter("idle", "Pixel 9")
        devices.add("phone-1", "This phone", mark = own)
        devices.becomes(PIXEL, "ready")
        settle()
        watch()
        tag("device").assertIsDisplayed()
        compose.onNodeWithText("Pixel 9").assertIsDisplayed()
        devices.removed(PIXEL)
        settle()
        compose.onNodeWithText("This phone").assertDoesNotExist()
    }

    @Test
    fun withoutADeviceNothingShows() = runTest {
        enter("working")
        assertEquals(0, count("watch-device"))
        tap("menu-New session")
        tag("session-device").assertDoesNotExist()
    }

    @Test
    fun anOlderServerIsNotAskedForDevices() = runTest {
        val old = openList(1)
        tap("session-s1")
        settle()
        tap("menu-New session")
        tag("session-device").assertDoesNotExist()
        assertTrue(old.params("devices.list").isEmpty())
    }

    @Test
    fun theWorkingLineLeadsToTheDeviceAndThePageSaysWhatGoesOn() = runTest {
        enter("working", "Pixel 9")
        tag("watch-device").assertHasClickAction()
        tap("watch-device")
        settle()
        tag("device").assertIsDisplayed()
        tag("device-note").assertIsDisplayed()
        compose.onNodeWithText("Running pnpm test").assertIsDisplayed()
    }

    @Test
    fun aWorkingEmulatorKeepsItsShortcutBesideTheDesktop() = runTest {
        enter("working", "Pixel", desktop = true)
        devices.add("desktop/one", "Editor", kind = "desktop")
        devices.has(
            "desktop/one",
            "session" to JsonPrimitive("s1"),
            "platform" to JsonPrimitive("linux"),
        )
        devices.used(PIXEL, use("s1"))
        settle()
        tag("watch-desktop").assertIsDisplayed()
        tap("watch-device")
        settle()
        assertEquals(PIXEL, fake.params("devices.attach").single().text("device"))
    }

    @Test
    fun severalDevicesMakeAListAndTheChosenOneIsKept() = runTest {
        enter("idle", "Pixel 9", "Small phone")
        watch()
        tag("devices").assertIsDisplayed()
        assertTrue(devices.attached.isEmpty())
        tag("device-$SMALL").assertTextContains("Small phone")
        devices.becomes(SMALL, "starting")
        settle()
        tag("device-$SMALL").assertHasNoClickAction()
        tag("device-$SMALL").assertTextContains("Android 17 · Starting")
        devices.becomes(SMALL, "ready")
        settle()
        tap("device-$SMALL")
        settle()
        assertEquals(SMALL, fake.params("devices.attach").last().text("device"))
        systemBack()
        settle()
        tag("devices").assertIsDisplayed()
        tap("device-$PIXEL")
        settle()
        tap("menu-Pixel 9")
        tap("all-devices")
        settle()
        tag("devices").assertIsDisplayed()
        tap("device-$PIXEL")
        settle()
        tap("back")
        settle()
        tap("back")
        settle()
        tag("conversation").assertIsDisplayed()
    }

    private fun use(session: String, act: String? = null, person: JsonObject? = null) =
        buildJsonObject {
            put("session", session)
            act?.let { put("act", it) }
            person?.let { put("person", it) }
        }

    private fun note(words: String) =
        compose
            .onNode(hasText(words) and hasAnyAncestor(hasTestTag("device-note")))
            .assertIsDisplayed()

    @Test
    fun theWayInLeadsToTheDeviceThatTheAgentOfTheSessionUses() = runTest {
        enter("working", "Pixel 9", "Small phone")
        tap("watch-device")
        settle()
        tag("devices").assertIsDisplayed()
        devices.used(SMALL, use("s1", "type"))
        devices.used(PIXEL, use("unknown", "tap"))
        settle()
        tag("device-$SMALL").assertTextContains("Android 17 · the agent uses it")
        tag("device-$PIXEL").assertTextContains("Android 17 · another agent uses it")
        tap("back")
        settle()
        tap("watch-device")
        settle()
        assertEquals(SMALL, fake.params("devices.attach").last().text("device"))
        note("The agent uses the device")
        devices.used(SMALL, use("s1", person = JsonObject(emptyMap())))
        settle()
        note("The agent waits while you use it")
        devices.used(SMALL, use("s1", person = buildJsonObject { put("goesOnIn", 9) }))
        settle()
        note("The agent goes on soon")
        devices.used(SMALL, use("unknown"))
        settle()
        note("Another agent uses the device")
        devices.used(SMALL, null)
        settle()
        compose.onNodeWithText("Running pnpm test").assertIsDisplayed()
    }

    @Test
    fun theLineSaysEachActAndTheSecondsLeft() {
        fun words(act: DeviceAct?, person: PersonOnDevice? = null) =
            DeviceUse("s1", act, person).words
        assertEquals("types", words(DeviceAct.TYPE))
        assertEquals("opens an app", words(DeviceAct.OPEN))
        assertEquals("uses the device", words(null))
        assertEquals("waits while you use it", words(DeviceAct.TAP, PersonOnDevice(null)))
        assertEquals("goes on in 9 s", words(null, PersonOnDevice(9)))
        assertEquals("The agent of “Dark colours”", DeviceUser(false, "Dark colours").agent)
        assertEquals("“Dark colours” uses it", DeviceUser(false, "Dark colours").inList)
    }

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

    @Test
    fun aDeviceThatStopsAndComesBackIsShownAgain() = runTest {
        enter("idle", "Pixel 9")
        watch()
        val first = transfer
        devices.ended(first, "gone")
        devices.removed(PIXEL)
        settle()
        compose.onNodeWithText("Pixel 9 does not run any more.").assertIsDisplayed()
        devices.add(PIXEL, "Pixel 9")
        devices.becomes(PIXEL, "starting")
        settle()
        compose.onNodeWithText("Pixel 9 is starting.").assertIsDisplayed()
        devices.becomes(PIXEL, "ready")
        settle()
        assertFalse(transfer == first)
    }

    @Test
    fun aPictureThatKeepsStoppingWaitsForThePerson() = runTest {
        enter("idle", "Pixel 9")
        watch()
        repeat(3) {
            devices.ended(transfer, "failed")
            settle(400)
        }
        assertTrue(devices.attached.isEmpty())
        tag("device-note").assertIsDisplayed()
        compose.onNodeWithText("The picture of this device stopped.").assertIsDisplayed()
        assertEquals(3, fake.params("devices.attach").size)
        tap("retry-device")
        settle()
        assertEquals(1, devices.attached.size)
        tag("device-note").assertDoesNotExist()
    }

    @Test
    fun aRefusalIsShownWithoutAnotherTry() = runTest {
        enter("idle", "Pixel 9")
        fake.failNext("devices.attach", "failed", "Four screens are open already.")
        watch()
        settle(2000)
        compose.onNodeWithText("Four screens are open already.").assertIsDisplayed()
        assertEquals(1, fake.params("devices.attach").size)
    }

    @Test
    fun mobileDataGetsTheSmallPicture() = runTest {
        costly.value = true
        enter("idle", "Pixel 9")
        watch()
        assertEquals(listOf("low"), devices.attached.values.toList())
        costly.value = false
        settle()
        assertEquals(listOf("high"), devices.attached.values.toList())
    }

    @Test
    fun thePictureStopsWhileTheAppIsAway() = runTest {
        enter("idle", "Pixel 9")
        watch()
        val first = transfer
        devices.size(first, 1080, 2400)
        settle()
        tag("take-control").assertIsDisplayed()
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        settle(1000)
        assertTrue(devices.attached.isEmpty())
        assertFalse(devices.watched)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
        assertFalse(transfer == first)
        assertTrue(devices.watched)
        tag("take-control").assertDoesNotExist()
        compose.onNodeWithText("Waiting for the picture…").assertIsDisplayed()
    }

    @Test
    fun aBriefReturnWaitsForTheNewSurfaceToDraw() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        val first = transfer
        val shown = shell.machines.value!!.single().sessions!!.devices.screen(PIXEL)
        val surface = Surface(SurfaceTexture(0))
        shown.show(surface, turned = false)
        devices.picture(first, ByteArray(70), full = true)
        settle()
        tag("device-keyboard").assertIsDisplayed()
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        shown.hide(surface)
        surface.release()
        settle()
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
        assertEquals(first, transfer)
        tag("device-keyboard").assertDoesNotExist()
        compose.onNodeWithText("Waiting for the picture…").assertIsDisplayed()
        val next = Surface(SurfaceTexture(1))
        shown.show(next, turned = false)
        devices.picture(first, ByteArray(70), full = true)
        settle()
        tag("device-keyboard").assertIsDisplayed()
        shown.hide(next)
        next.release()
    }

    @Test
    fun aPhoneThatTurnsKeepsThePictureGoing() = runTest {
        enter("idle", "Pixel 9")
        watch()
        val first = transfer
        devices.size(first, 1080, 2400)
        devices.picture(first, ByteArray(70), full = true)
        settle()
        compose.activityRule.scenario.recreate()
        settle(1000)
        tag("device").assertIsDisplayed()
        assertEquals(first, transfer)
        assertEquals(1, fake.params("devices.attach").size)
    }

    @Test
    @Config(qualifiers = "w900dp-h400dp")
    fun onAPhoneHeldSidewaysEveryDeviceFillsTheWindow() = runTest {
        enter("idle", "Pixel 9")
        watch()
        tag("device-over-window").assertDoesNotExist()
        devices.size(transfer, 1080, 2400)
        settle()
        tag("device-over-window").assertIsDisplayed()
    }

    @Test
    fun singleImagesAreShownWhereThereIsNoVideo() = runTest {
        enter("idle", "Pixel 9")
        watch()
        compose.mainClock.advanceTimeBy(1000)
        compose.onNodeWithText("Waiting for the picture…").assertExists()
        devices.size(transfer, 9, 20)
        devices.picture(transfer, png(), full = true, file = true)
        settle()
        compose.onNodeWithText("Waiting for the picture…").assertDoesNotExist()
        fake.deliver(transfer, byteArrayOf(4))
        settle()
        compose.onNodeWithText("Waiting for the picture…").assertIsDisplayed()
        devices.size(transfer, 9, 20)
        devices.picture(transfer, png(), full = true, file = true)
        settle()
        compose.onNodeWithText("Waiting for the picture…").assertDoesNotExist()
    }

    @Test
    fun aLostConnectionIsSaid() = runTest {
        enter("idle", "Pixel 9")
        watch()
        fake.disconnect(MachineState.Idle)
        settle()
        compose.onNodeWithText("Not connected to office.").assertIsDisplayed()
    }

    @Test
    fun aDeviceHeldSidewaysFillsTheWindow() = runTest {
        enter("idle", "Pixel 9")
        watch()
        devices.size(transfer, 2400, 1080)
        settle()
        tag("device-over-window").assertIsDisplayed()
        compose.onNodeWithText("Pixel 9").assertIsDisplayed()
        compose.mainClock.advanceTimeBy(5000)
        tag("leave-device").assertDoesNotExist()
        tap("device-over-window")
        settle()
        tag("leave-device").assertIsDisplayed()
        devices.size(transfer, 1080, 2400)
        settle()
        tag("device-over-window").assertDoesNotExist()
        tag("device").assertIsDisplayed()
        devices.size(transfer, 2400, 1080)
        settle()
        systemBack()
        settle()
        tag("conversation").assertIsDisplayed()
        settle(1000)
        assertTrue(devices.attached.isEmpty())
    }

    @Test
    @Config(qualifiers = "w800dp-h900dp")
    fun anOpenPhoneHasTheDeviceBesideTheConversation() = runTest {
        enter("working", "Pixel 9")
        tag("sessions").assertIsDisplayed()
        watch()
        tag("conversation").assertIsDisplayed()
        tag("device").assertIsDisplayed()
        tag("sessions").assertDoesNotExist()
        tag("device-note").assertDoesNotExist()
        devices.size(transfer, 2400, 1080)
        settle()
        tag("device-over-window").assertDoesNotExist()
        tag("device").assertIsDisplayed()
        tap("toggle-session-list")
        settle()
        tag("device").assertDoesNotExist()
        tag("sessions").assertIsDisplayed()
        settle(1000)
        assertTrue(devices.attached.isEmpty())
        watch()
        tap("close-device")
        settle()
        tag("device").assertDoesNotExist()
        watch()
        systemBack()
        settle()
        tag("device").assertDoesNotExist()
        tag("conversation").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w1100dp-h900dp")
    fun aWideWindowKeepsTheListToo() = runTest {
        enter("idle", "Pixel 9")
        watch()
        for (name in listOf("sessions", "conversation", "device")) tag(name).assertIsDisplayed()
    }

    /** The frames that say what the person did, without those that confirm the picture. */
    private fun done(transfer: Long) =
        sent(transfer).map { it.toList().map(Byte::toInt) }.filter { it[0] in 3..7 }

    private suspend fun TestScope.control(width: Int = 1080, height: Int = 2400) {
        devices.size(transfer, width, height)
        settle()
        tap("take-control")
        settle()
    }

    private val arrived = listOf(4) + List(8) { 0 }

    @Test
    fun controlPausesUntilTheNewVideoArrives() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        fake.deliver(transfer, byteArrayOf(4))
        settle()
        compose.onNodeWithText("Waiting for the picture…").assertIsDisplayed()
        tag("device-keyboard").assertDoesNotExist()
        tag("take-control").assertDoesNotExist()
        tag("device-screen").performTouchInput { click(center) }
        settle()
        assertEquals(listOf(arrived), done(transfer))
        decoders.quick = false
        val surface = Surface(SurfaceTexture(0))
        val shown = shell.machines.value!!.single().sessions!!.devices.screen(PIXEL)
        shown.show(surface, turned = false)
        devices.size(transfer, 1080, 2400)
        devices.picture(transfer, ByteArray(70), full = true)
        settle()
        tag("device-keyboard").assertDoesNotExist()
        compose.onNodeWithText("Waiting for the picture…").assertIsDisplayed()
        decoders.open.single().drew()
        settle()
        compose.onNodeWithText("Waiting for the picture…").assertDoesNotExist()
        tag("device-keyboard").assertIsDisplayed()
        tag("device-screen").performTouchInput { click(center) }
        settle()
        assertEquals(listOf(0, 1), done(transfer).drop(1).map { it[1] })
        tag("device-screen").performTouchInput { down(center) }
        decoders.open.single().fail()
        settle()
        assertEquals(listOf(0, 3), done(transfer).takeLast(2).map { it[1] })
        tag("device-screen").performTouchInput { up() }
        tag("device-keyboard").assertDoesNotExist()
        compose.onNodeWithText("Waiting for the picture…").assertIsDisplayed()
        devices.picture(transfer, ByteArray(70), full = true)
        settle()
        tag("device-keyboard").assertDoesNotExist()
        decoders.open.single().drew()
        settle()
        tag("device-keyboard").assertIsDisplayed()
        shown.hide(surface)
        surface.release()
    }

    @Test
    fun anImmediateDrawCannotContinueAnOldTouch() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        val shown = shell.machines.value!!.single().sessions!!.devices.screen(PIXEL)
        val surface = Surface(SurfaceTexture(0))
        shown.show(surface, turned = false)
        devices.picture(transfer, ByteArray(70), full = true)
        settle()
        fun touch(phase: TouchPhase) = shown.act(DeviceInputs.touch(phase, 1, 0f, 0f))
        touch(TouchPhase.DOWN)
        devices.size(transfer, 2400, 1080)
        devices.picture(transfer, ByteArray(70), full = true)
        testScheduler.runCurrent()
        assertEquals(2400, shown.size?.width)
        assertFalse(shown.paused)
        touch(TouchPhase.MOVE)
        touch(TouchPhase.UP)
        touch(TouchPhase.DOWN)
        touch(TouchPhase.UP)
        settle()
        assertEquals(listOf(0, 3, 0, 1), done(transfer).drop(1).map { it[1] })
        shown.hide(surface)
        surface.release()
    }

    @Test
    fun releasingDuringATurnCancelsTheFinger() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        val shown = shell.machines.value!!.single().sessions!!.devices.screen(PIXEL)
        shown.act(DeviceInputs.touch(TouchPhase.DOWN, 1, 0f, 0f))
        devices.size(transfer, 2400, 1080)
        settle()
        shown.act(DeviceInputs.touch(TouchPhase.UP, 1, 0f, 0f))
        settle()
        assertEquals(listOf(0 to 1, 3 to 1), done(transfer).drop(1).map { it[1] to it[2] })
    }

    @Test
    fun turningPausesTouchesUntilTheLandscapePictureDraws() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        decoders.quick = false
        val surface = Surface(SurfaceTexture(0))
        val shown = shell.machines.value!!.single().sessions!!.devices.screen(PIXEL)
        shown.show(surface, turned = false)
        devices.picture(transfer, ByteArray(70), full = true)
        settle()
        val portrait = decoders.open.single()
        portrait.drew()
        settle()
        devices.size(transfer, 2400, 1080)
        settle()
        portrait.drew()
        settle()
        compose.onNode(hasTestTag("device-screen"), useUnmergedTree = true).performTouchInput {
            click(center)
        }
        settle()
        assertEquals(listOf(arrived), done(transfer))
        devices.picture(transfer, ByteArray(70), full = true)
        settle()
        assertTrue(shown.paused)
        decoders.open.single().drew()
        settle()
        tag("device-screen").performTouchInput { click(center) }
        settle()
        assertEquals(listOf(0, 1), done(transfer).drop(1).map { it[1] })
        shown.hide(surface)
        surface.release()
    }

    @Test
    fun aLateDrawCannotUndoAnAcknowledgedPause() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        decoders.quick = false
        val surface = Surface(SurfaceTexture(0))
        val shown = shell.machines.value!!.single().sessions!!.devices.screen(PIXEL)
        shown.show(surface, turned = false)
        devices.picture(transfer, ByteArray(70), full = true)
        settle()
        val old = decoders.open.single()
        val before = sent(transfer).size
        fake.deliver(transfer, byteArrayOf(4))
        val confirmedBeforePause = sent(transfer).size > before && !shown.paused
        old.drew()
        settle()
        assertTrue(shown.paused)
        assertFalse(confirmedBeforePause)
        assertEquals(before + 1, sent(transfer).size)
        shown.hide(surface)
        surface.release()
    }

    @Test
    fun backGivesControlBackDuringAPause() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        backWhilePaused("device")
    }

    @Test
    fun backGivesControlBackDuringAFullScreenPause() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control(2400, 1080)
        backWhilePaused("device-over-window")
    }

    @Test
    fun headerBackGivesControlBackDuringAPause() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        backWhilePaused("device") { tap("back") }
    }

    private suspend fun TestScope.backWhilePaused(page: String, back: () -> Unit = ::systemBack) {
        tag("device-home").assertIsDisplayed()
        fake.deliver(transfer, byteArrayOf(4))
        settle()
        compose.onNodeWithText("Waiting for the picture…").assertIsDisplayed()
        tag("device-home").assertDoesNotExist()
        back()
        settle()
        assertEquals(PIXEL, fake.params("devices.giveBack").single().text("device"))
        tag(page).assertIsDisplayed()
    }

    @Test
    fun conditionsNeedControlAndBackDismissesWithoutApplyingLocation() = runTest {
        enter("idle", "Pocket", conditions = true)
        watch()
        devices.size(transfer, 1080, 2400)
        settle()
        tag("device-conditions").assertDoesNotExist()
        tap("take-control")
        settle()
        tap("device-recents")
        settle()
        assertEquals(listOf(5, 2), done(transfer).last())
        tap("device-conditions")
        settle()
        assertEquals(
            transfer.toString(),
            fake.params("devices.conditions").single().text("transfer"),
        )
        compose.onNodeWithText("Text size · 123.45%").assertIsDisplayed()
        dialogBack()
        settle()
        assertTrue(fake.params("devices.setCondition").isEmpty())
        tag("device-conditions").assertIsDisplayed()
        tap("device-conditions")
        settle()
        tap("condition-150%")
        settle()
        val params = fake.params("devices.setCondition").single()
        assertEquals(transfer.toString(), params.text("transfer"))
        assertEquals("fontScale", params.getValue("change").jsonObject.text("kind"))
        compose.onNodeWithText("Text size · 150%").assertIsDisplayed()
    }

    @Test
    fun theLandscapeStripOffersConditionsAfterTakingControl() = runTest {
        enter("idle", "Pocket", conditions = true)
        watch()
        control(2400, 1080)
        tag("device-over-window").assertIsDisplayed()
        tag("device-recents").assertIsDisplayed()
        tap("device-conditions")
        settle()
        compose.onNodeWithText("Test conditions").assertIsDisplayed()
        dialogBack()
        settle()
        tag("give-back").assertIsDisplayed()
    }

    @Test
    fun thePersonTakesControlAndGivesTheDeviceBack() = runTest {
        enter("working", "Pixel 9")
        watch()
        tag("take-control").assertDoesNotExist()
        devices.used(PIXEL, use("s1", "tap"))
        control()
        assertEquals(listOf(arrived), done(transfer))
        tag("places").assertDoesNotExist()
        tag("take-control").assertDoesNotExist()
        tag("device-control").assertTextEquals("The agent uses the device")
        devices.used(PIXEL, use("s1", person = JsonObject(emptyMap())))
        settle()
        tag("device-control").assertTextEquals("The agent waits")
        devices.used(PIXEL, use("s1", person = buildJsonObject { put("goesOnIn", 9) }))
        settle()
        tag("device-control").assertTextEquals("The agent goes on soon")
        assertControls()
        tag("device-conditions").assertDoesNotExist()
        tap("device-back")
        tap("device-home")
        tap("device-turn")
        settle()
        assertEquals(
            listOf(arrived, listOf(5, 0), listOf(5, 1), listOf(7)),
            done(transfer),
        )
        tag("give-back").assertTextContains("Give back")
        tap("give-back")
        settle()
        assertEquals(PIXEL, fake.params("devices.giveBack").single().text("device"))
        tag("take-control").assertIsDisplayed()
        tag("places").assertIsDisplayed()
        assertEquals(1, fake.params("devices.attach").size)
    }

    @Test
    fun fingersOnThePictureReachTheDeviceOnlyInControl() = runTest {
        enter("idle", "Pixel 9")
        watch()
        devices.size(transfer, 1080, 2400)
        settle()
        tag("device-screen").performTouchInput { click(center) }
        settle()
        assertEquals(emptyList<List<Int>>(), done(transfer))
        control()
        tag("device-control").assertTextEquals("You use it")
        tag("give-back").assertTextContains("Done")
        tag("device-screen").performTouchInput {
            down(0, center)
            down(1, topLeft)
            moveTo(0, centerRight)
            up(1)
            cancel()
        }
        settle()
        val touches = done(transfer).filter { it[0] == 3 }
        assertEquals(
            listOf(0 to 0, 0 to 1, 2 to 0, 1 to 1, 3 to 0),
            touches.map { it[1] to it[2] },
        )
    }

    @Test
    fun theKeyboardOfThePhoneWritesOnTheDevice() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        tap("device-keyboard")
        settle()
        compose.onNode(isFocused()).performKeyInput {
            pressKey(Key.H)
            pressKey(Key.Backspace)
        }
        settle()
        assertEquals(listOf(listOf(6, 'h'.code), listOf(5, 4)), done(transfer).drop(1))
        tap("give-back")
        settle()
        compose.onNode(isFocused()).assertDoesNotExist()
    }

    @Test
    fun backOfThePhoneGivesTheDeviceBackBeforeItLeaves() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        systemBack()
        settle()
        tag("device").assertIsDisplayed()
        tag("take-control").assertIsDisplayed()
        assertEquals(1, fake.params("devices.giveBack").size)
        systemBack()
        settle()
        tag("conversation").assertIsDisplayed()
    }

    @Test
    fun leavingThePageEndsTheControl() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        tap("back")
        settle(1000)
        assertTrue(fake.params("devices.giveBack").isEmpty())
        watch()
        devices.size(transfer, 1080, 2400)
        settle()
        tag("take-control").assertDoesNotExist()
        val surface = Surface(SurfaceTexture(0))
        val shown = shell.machines.value!!.single().sessions!!.devices.screen(PIXEL)
        shown.show(surface, turned = false)
        devices.picture(transfer, ByteArray(70), full = true)
        settle()
        tag("take-control").assertIsDisplayed()
        shown.hide(surface)
        surface.release()
    }

    @Test
    fun theListOfDevicesHasTheTabsAgainAtOnce() = runTest {
        enter("idle", "Pixel 9", "Small phone")
        watch()
        tap("device-$PIXEL")
        settle()
        control()
        tag("places").assertDoesNotExist()
        tap("menu-Pixel 9")
        tap("all-devices")
        settle(50)
        tag("devices").assertIsDisplayed()
        tag("places").assertIsDisplayed()
    }

    @Test
    fun aDeviceThatStopsIsNotControlledAnyMore() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control()
        devices.becomes(PIXEL, "offline")
        settle()
        tag("give-back").assertDoesNotExist()
        tag("places").assertIsDisplayed()
        devices.becomes(PIXEL, "ready")
        settle()
        tag("take-control").assertIsDisplayed()
    }

    @Test
    fun aServerThatTakesNoInputOnlyShowsItsDevices() = runTest {
        enter("idle", "Pixel 9", control = false)
        watch()
        devices.size(transfer, 1080, 2400)
        settle()
        tag("device-screen").assertIsDisplayed()
        tag("take-control").assertDoesNotExist()
    }

    @Test
    fun aTurnedDeviceIsControlledOverTheWholeWindow() = runTest {
        enter("idle", "Pixel 9")
        watch()
        control(2400, 1080)
        tag("device-over-window").assertIsDisplayed()
        tag("leave-device").assertDoesNotExist()
        tag("device-keyboard").assertDoesNotExist()
        tag("device-screen").performTouchInput { click(topRight + Offset(-1f, 1f)) }
        settle()
        val touch = done(transfer).first { it[0] == 3 }
        assertTrue("$touch is not at the start of both sides", touch[3] in 0..5 && touch[5] in 0..5)
        tag("device-control").assertTextEquals("You use it")
        tap("give-back")
        settle()
        tag("take-control").assertIsDisplayed()
        tag("leave-device").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w800dp-h900dp")
    fun besideTheConversationTheDeviceIsControlledToo() = runTest {
        enter("working", "Pixel 9")
        watch()
        control()
        tag("conversation").assertIsDisplayed()
        tag("give-back").assertIsDisplayed()
        assertControls()
        systemBack()
        settle()
        tag("take-control").assertIsDisplayed()
        tag("device").assertIsDisplayed()
    }

    @Test
    fun aRealPhoneSaysHowItIsConnectedAndOpensOnlyWhenChosen() = runTest {
        enter("idle")
        devices.addPhone(PHONE, "Pocket phone")
        devices.addPhone("phone-2", "New phone", "unauthorized", "cable")
        devices.becomes(PHONE, "ready")
        settle()
        tap("menu-New session")
        tag("session-device").assertTextContains("Devices")
        tap("session-device")
        settle()
        tag("device-$PHONE").assertTextContains("Android 17 over Wi-Fi")
        tag("device-phone-2").assertHasNoClickAction()
        tag("device-phone-2").assertTextContains("Say yes on the phone to “Allow USB debugging?”")
        tap("device-$PHONE")
        settle()
        tag("device").assertIsDisplayed()
        tap("back")
        settle()
        tap("back")
        settle()
        watch()
        assertEquals(PHONE, fake.params("devices.attach").last().text("device"))
    }

    @Test
    fun aRealPhoneOpensByItselfWhenTheAgentOfTheSessionUsesIt() = runTest {
        enter("idle", "Pixel 9")
        devices.addPhone(PHONE, "Pocket phone")
        devices.used(PHONE, use("unknown"))
        settle()
        watch()
        assertEquals(PIXEL, fake.params("devices.attach").last().text("device"))
        tap("back")
        settle()
        devices.used(PHONE, use("s1"))
        settle()
        watch()
        assertEquals(PHONE, fake.params("devices.attach").last().text("device"))
    }

    @Test
    fun aPhoneWhoseScreenIsOffSaysSoAndOnlyATouchTurnsItOn() = runTest {
        enter("idle")
        devices.addPhone(PHONE, "Pocket phone", asleep = true)
        devices.becomes(PHONE, "ready")
        settle()
        watch()
        tap("device-$PHONE")
        settle()
        compose.onNodeWithText("The screen is off.").assertIsDisplayed()
        control()
        assertEquals(emptyList<List<Int>>(), done(transfer))
        compose.onNodeWithText("The screen is off. Touch it to turn it on.").assertIsDisplayed()
        tag("device-screen").performTouchInput { click(center) }
        settle()
        assertEquals(listOf(0, 1), done(transfer).map { it[1] })
    }
}
