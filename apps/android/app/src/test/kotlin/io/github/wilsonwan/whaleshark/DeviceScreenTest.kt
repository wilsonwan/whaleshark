package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithText
import androidx.lifecycle.Lifecycle
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DeviceAct
import io.github.wilsonwan.whaleshark.protocol.DeviceUse
import io.github.wilsonwan.whaleshark.protocol.PersonOnDevice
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

    private suspend fun TestScope.enter(state: String = "idle", vararg names: String) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), session(state)),
                mapOf("s1" to listOf(runningTests)),
            )
        devices.offer()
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
    fun severalDevicesMakeAListAndTheChosenOneIsKept() = runTest {
        enter("idle", "Pixel 9", "Small phone")
        watch()
        tag("devices").assertIsDisplayed()
        assertTrue(devices.attached.isEmpty())
        tag("device-$SMALL").assertTextContains("Small phone")
        devices.becomes(SMALL, "starting")
        settle()
        tag("device-$SMALL").assertIsNotEnabled()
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
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        settle(1000)
        assertTrue(devices.attached.isEmpty())
        assertFalse(devices.watched)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        settle()
        assertFalse(transfer == first)
        assertTrue(devices.watched)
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
}
