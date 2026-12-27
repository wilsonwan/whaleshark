package io.github.wilsonwan.whaleshark

import android.content.ClipboardManager
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import io.github.wilsonwan.whaleshark.protocol.Device
import io.github.wilsonwan.whaleshark.protocol.DeviceKind
import io.github.wilsonwan.whaleshark.protocol.DeviceList
import io.github.wilsonwan.whaleshark.protocol.DevicePlatform
import io.github.wilsonwan.whaleshark.protocol.DeviceState
import io.github.wilsonwan.whaleshark.protocol.DeviceTools
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config

private const val PIXEL = "avd:Pixel_9"
private const val SMALL = "avd:Small"
private const val RUNNING = "emulator-5554"

@OptIn(ExperimentalCoroutinesApi::class)
class EmulatorsTest : ShellFixture() {
    private lateinit var fake: FakeMachine
    private val devices
        get() = fake.devices

    private val made = buildJsonObject {
        put("size", "phone")
        put("version", "17")
    }

    /** A session of a computer with two emulators that are off. */
    private suspend fun TestScope.enter(
        vararg versions: String = arrayOf("17", "16"),
        problem: String? = null,
    ) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
            )
        devices.offer()
        devices.offerEmulators(*versions, problem = problem)
        devices.add(PIXEL, "Pixel 9", "off")
        devices.add(SMALL, "Small phone", "off")
        answers("start", RUNNING)
        openList(fake)
        tap("session-s1")
        settle()
    }

    private fun answers(method: String, id: String) =
        fake.answers("devices.$method") { JsonObject(mapOf("device" to JsonPrimitive(id))) }

    private fun TestScope.settle() {
        repeat(3) {
            testScheduler.advanceTimeBy(200)
            flush()
        }
    }

    private fun TestScope.list() {
        tap("menu-New session")
        tap("session-device")
        settle()
    }

    private fun TestScope.press(name: String) {
        tap(name)
        settle()
    }

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

    private fun asked(method: String) = fake.params("devices.$method")

    private fun count(name: String) =
        compose.onAllNodes(hasTestTag(name)).fetchSemanticsNodes().size

    private fun use(session: String) = buildJsonObject { put("session", session) }

    @Test
    fun theWayInLeadsToTheListWhereEmulatorsCanBeStarted() = runTest {
        enter()
        assertEquals(0, count("watch-device"))
        tap("menu-New session")
        tag("session-device").assertTextContains("Devices")
        press("session-device")
        tag("device-$PIXEL").assertTextContains("Android 17 · Off")
        tag("device-$PIXEL").assertHasNoClickAction()
        compose
            .onNodeWithText("office has 32 GB of memory. Each one needs 4 to 5 GB.")
            .assertIsDisplayed()
        assertControls()
    }

    @Test
    fun aStartedEmulatorOpensOnceItRuns() = runTest {
        enter()
        list()
        press("start-$PIXEL")
        assertEquals(PIXEL, asked("start").single().text("device"))
        devices.moved(PIXEL, RUNNING, "starting")
        settle()
        tag("device-$RUNNING").assertTextContains("Android 17 · Starting")
        compose.onNodeWithContentDescription("Stop Pixel 9").assertIsDisplayed()
        devices.becomes(RUNNING, "ready")
        settle()
        tag("device").assertIsDisplayed()
        assertEquals(RUNNING, asked("attach").single().text("device"))
        press("back")
        tag("devices").assertIsDisplayed()
        settle()
        tag("devices").assertIsDisplayed()
    }

    @Test
    fun anEmulatorWithoutRoomSaysForWhatItWaitsAndCanBeCancelled() = runTest {
        enter()
        answers("start", SMALL)
        devices.moved(PIXEL, RUNNING, "ready")
        settle()
        list()
        press("menu-Pixel 9")
        press("all-devices")
        press("start-$SMALL")
        devices.has(SMALL, "waitsFor" to JsonPrimitive(RUNNING))
        settle()
        tag("device-$SMALL").assertTextContains("Waits until Pixel 9 stops")
        devices.used(RUNNING, use("s1"))
        settle()
        tag("device-$SMALL").assertTextContains("Waits until Pixel 9 stops")
        devices.has(SMALL, "waitsFor" to JsonPrimitive("gone"))
        settle()
        tag("device-$SMALL").assertTextContains("Waits until another one stops")
        compose.onNodeWithContentDescription("Cancel Small phone").assertIsDisplayed()
        press("stop-$SMALL")
        assertEquals(SMALL, asked("stop").single().text("device"))
        devices.has(SMALL, "waitsFor" to null)
        devices.moved(SMALL, "emulator-5556", "ready")
        settle()
        tag("devices").assertIsDisplayed()
    }

    @Test
    fun aPendingStartKeepsTheListOpenWhenReturning() = runTest {
        enter()
        answers("start", SMALL)
        list()
        press("start-$SMALL")
        devices.has(SMALL, "waitsFor" to JsonPrimitive(PIXEL))
        devices.moved(PIXEL, RUNNING, "ready")
        settle()
        press("back")
        list()
        tag("devices").assertIsDisplayed()
        devices.has(SMALL, "offId" to JsonPrimitive(SMALL))
        devices.moved(SMALL, "emulator-5556", "ready")
        settle()
        assertEquals("emulator-5556", asked("attach").last().text("device"))
    }

    @Test
    fun aReplacementCannotInheritAQueuedStart() = runTest {
        enter()
        answers("start", SMALL)
        list()
        press("start-$SMALL")
        devices.has(SMALL, "waitsFor" to JsonPrimitive(PIXEL))
        settle()
        val replacement = "avd:Replacement"
        devices.moved(SMALL, replacement, "off")
        devices.has(replacement, "waitsFor" to null)
        settle()
        devices.has(replacement, "offId" to JsonPrimitive(replacement))
        devices.moved(replacement, RUNNING, "ready")
        settle()
        tag("devices").assertIsDisplayed()
        assertTrue(asked("attach").isEmpty())
    }

    @Test
    fun aCancelledWaitDoesNotOpenALaterStart() = runTest {
        enter()
        answers("start", SMALL)
        list()
        press("start-$SMALL")
        devices.has(SMALL, "waitsFor" to JsonPrimitive(PIXEL))
        settle()
        devices.has(SMALL, "waitsFor" to null)
        settle()
        devices.moved(SMALL, RUNNING, "ready")
        settle()
        tag("devices").assertIsDisplayed()
        assertTrue(asked("attach").isEmpty())
    }

    @Test
    fun aWaitingEmulatorOpensWhenItsTurnComes() = runTest {
        enter()
        answers("start", SMALL)
        list()
        press("start-$SMALL")
        devices.has(SMALL, "waitsFor" to JsonPrimitive(PIXEL))
        settle()
        devices.moved(SMALL, RUNNING, "starting")
        devices.becomes(RUNNING, "ready")
        settle()
        tag("device").assertIsDisplayed()
    }

    @Test
    fun aStopAsksOnlyWhileAnAgentUsesTheEmulator() = runTest {
        enter()
        devices.addPhone("phone-1", "Pocket phone")
        devices.moved(PIXEL, RUNNING, "ready")
        devices.used(RUNNING, use("unknown"))
        settle()
        list()
        press("menu-Pixel 9")
        press("all-devices")
        assertEquals(0, count("stop-phone-1"))
        press("stop-$RUNNING")
        tag("device-$RUNNING").assertTextContains("Another agent is testing on it. Stop it?")
        assertTrue(asked("stop").isEmpty())
        press("keep-$RUNNING")
        tag("device-$RUNNING").assertTextContains("Android 17 · another agent uses it")
        press("stop-$RUNNING")
        press("stop-$RUNNING")
        assertEquals(1, asked("stop").size)
        devices.used(RUNNING, null)
        settle()
        press("stop-$RUNNING")
        assertEquals(2, asked("stop").size)
        devices.has(RUNNING, "state" to JsonPrimitive("off"), "isStopping" to JsonPrimitive(true))
        settle()
        tag("device-$RUNNING").assertTextContains("Android 17 · Stopping")
        assertEquals(0, count("stop-$RUNNING") + count("start-$RUNNING"))
    }

    @Test
    fun aRefusedStartSaysWhy() = runTest {
        enter()
        list()
        fake.failNext("devices.start", "failed", "Too many emulators run on this computer.")
        press("start-$PIXEL")
        tag("device-problem").assertIsDisplayed()
        compose.onNodeWithText("Too many emulators run on this computer.").assertIsDisplayed()
        press("start-$PIXEL")
        assertEquals(0, count("device-problem"))
    }

    @Test
    fun anEmulatorThatStoppedByItselfStartsAgainFromItsPage() = runTest {
        enter()
        devices.moved(PIXEL, RUNNING, "ready")
        settle()
        list()
        tag("device").assertIsDisplayed()
        devices.moved(RUNNING, PIXEL, "off", failure = "run")
        settle()
        compose.onNodeWithText("Pixel 9 stopped by itself.").assertIsDisplayed()
        press("start-device")
        assertEquals(PIXEL, asked("start").single().text("device"))
        devices.moved(PIXEL, "emulator-5556", "starting")
        settle()
        compose.onNodeWithText("Pixel 9 is starting.").assertIsDisplayed()
        devices.becomes("emulator-5556", "ready")
        settle()
        assertEquals("emulator-5556", asked("attach").last().text("device"))
        devices.moved("emulator-5556", PIXEL, "off", failure = "run")
        settle()
        press("back")
        list()
        tag("device-$PIXEL").assertTextContains("Android 17 · Stopped by itself")
    }

    @Test
    fun aNewEmulatorIsMadeAndStarted() = runTest {
        enter()
        answers("create", "avd:New")
        list()
        press("new-emulator")
        tag("size-Phone").assertIsSelected()
        tag("version-17").assertIsSelected()
        tag("memory-automatic").assertIsSelected()
        assertControls()
        press("size-Tablet")
        press("version-16")
        press("memory-4")
        press("emulator-save")
        val settings = asked("create").single().getValue("settings") as JsonObject
        assertEquals(
            listOf("tablet", "16", "4"),
            listOf("size", "version", "memory").map { settings.text(it) },
        )
        assertEquals("avd:New", asked("start").single().text("device"))
        assertEquals(0, count("emulator-sheet"))
    }

    @Test
    fun changedSettingsCloseAnOldForm() = runTest {
        enter()
        devices.has(PIXEL, "settings" to made)
        settle()
        list()
        press("edit-$PIXEL")
        press("memory-6")
        devices.has(PIXEL, "settings" to JsonObject(made + ("version" to JsonPrimitive("16"))))
        settle()
        assertEquals(0, count("emulator-sheet"))
    }

    @Test
    fun theSettingsSayWhatAChangeDoes() = runTest {
        enter()
        answers("change", RUNNING)
        devices.moved(PIXEL, RUNNING, "ready")
        devices.has(RUNNING, "settings" to made)
        settle()
        list()
        press("menu-Pixel 9")
        press("all-devices")
        assertEquals(0, count("edit-$SMALL"))
        press("edit-$RUNNING")
        tag("emulator-save").assertIsNotEnabled()
        press("memory-6")
        compose.onNodeWithText("Pixel 9 starts again with the new settings.").assertIsDisplayed()
        press("version-16")
        compose
            .onNodeWithText(
                "With another Android it starts empty. The apps and data on it are deleted."
            )
            .assertIsDisplayed()
        fake.failNext("devices.change", "failed", "There is no room on the disk.")
        press("emulator-save")
        compose.onNodeWithText("There is no room on the disk.").assertIsDisplayed()
        tag("emulator-save").assertIsEnabled()
        press("emulator-save")
        assertEquals(made, asked("change").last()["expected"])
        assertEquals(RUNNING, asked("change").last().text("device"))
        assertEquals(0, count("emulator-sheet"))
    }

    private suspend fun TestScope.editRunningEmulator() {
        enter()
        devices.moved(PIXEL, RUNNING, "ready")
        devices.has(RUNNING, "settings" to made, "offId" to JsonPrimitive(PIXEL))
        settle()
        list()
        press("menu-Pixel 9")
        press("all-devices")
        press("edit-$RUNNING")
        press("memory-6")
    }

    @Test
    fun anOutsideSaveAfterAFailedWriteClosesTheSheet() = runTest {
        editRunningEmulator()
        val reply = fake.hold("devices.change")
        fake.failNext("devices.change", "failed", "Disk full.")
        press("emulator-save")
        devices.moved(RUNNING, PIXEL, "off")
        settle()
        reply.complete(Unit)
        settle()
        compose.onNodeWithText("Disk full.").assertIsDisplayed()
        devices.has(PIXEL, "settings" to asked("change").single().getValue("settings"))
        settle()
        assertEquals(0, count("emulator-sheet"))
    }

    private suspend fun TestScope.failRestartAfterSaving(isStopping: Boolean = false) {
        editRunningEmulator()
        if (isStopping) {
            devices.has(
                RUNNING,
                "state" to JsonPrimitive("off"),
                "isStopping" to JsonPrimitive(true),
            )
            settle()
        }
        val reply = fake.hold("devices.change")
        fake.failNext("devices.change", "failed", "Too little memory.")
        press("emulator-save")
        devices.moved(RUNNING, PIXEL, "off")
        devices.has(
            PIXEL,
            "isStopping" to null,
            "settings" to asked("change").single().getValue("settings"),
        )
        settle()
        reply.complete(Unit)
        settle()
        compose.onNodeWithText("Too little memory.").assertIsDisplayed()
        tag("emulator-save").assertTextContains("Start again")
    }

    @Test
    fun savingWhileStoppingKeepsTheRestartFailureVisible() = runTest {
        failRestartAfterSaving(isStopping = true)
        press("emulator-save")
        assertEquals(PIXEL, asked("start").single().text("device"))
    }

    @Test
    fun restoringTheOriginalSettingsAfterSavingClosesTheSheet() = runTest {
        failRestartAfterSaving()
        devices.has(PIXEL, "settings" to made)
        settle()
        assertEquals(0, count("emulator-sheet"))
    }

    @Test
    fun aFailedRestartAfterSavingCanBeRetriedWithoutSavingAgain() = runTest {
        failRestartAfterSaving()
        press("emulator-save")
        assertEquals(1, asked("change").size)
        assertEquals(PIXEL, asked("start").single().text("device"))
        assertEquals(0, count("emulator-sheet"))
    }

    @Test
    fun aDeletionFollowsOnlyTheSameEmulatorWhenItStarts() = runTest {
        enter()
        devices.has(PIXEL, "settings" to made)
        settle()
        list()
        press("edit-$PIXEL")
        press("emulator-delete")
        devices.has(
            PIXEL,
            "id" to JsonPrimitive(RUNNING),
            "offId" to JsonPrimitive(PIXEL),
            "name" to JsonPrimitive("Renamed"),
            "state" to JsonPrimitive("ready"),
        )
        settle()
        press("emulator-delete-now")
        assertEquals(RUNNING, asked("delete").single().text("device"))
    }

    @Test
    fun aReplacementWithTheSameNameCannotInheritADeletion() = runTest {
        enter()
        devices.has(PIXEL, "settings" to made)
        settle()
        list()
        press("edit-$PIXEL")
        press("emulator-delete")
        devices.moved(PIXEL, "avd:Replacement", "off")
        settle()
        assertEquals(0, count("emulator-sheet"))
        assertTrue(asked("delete").isEmpty())
    }

    @Test
    fun anEmulatorIsDeletedOnlyAfterAQuestion() = runTest {
        enter()
        devices.has(PIXEL, "settings" to made)
        settle()
        list()
        press("edit-$PIXEL")
        press("emulator-delete")
        compose.onNodeWithText("Delete Pixel 9 with the apps and data on it?").assertIsDisplayed()
        press("emulator-keep")
        tag("size-Phone").assertIsDisplayed()
        press("emulator-delete")
        assertTrue(asked("delete").isEmpty())
        press("emulator-delete-now")
        assertEquals(PIXEL, asked("delete").single().text("device"))
        assertEquals(0, count("emulator-sheet"))
    }

    @Test
    fun thePersonAllowsSeveralEmulatorsAtOnce() = runTest {
        enter()
        list()
        tag("at-once-1").assertIsSelected()
        press("at-once-1")
        assertTrue(asked("setAtOnce").isEmpty())
        press("at-once-2")
        assertEquals("2", asked("setAtOnce").single().text("count"))
    }

    @Test
    fun lockedEmulatorsShowTheCommandToCopy() = runTest {
        enter(problem = "kvm-closed")
        list()
        compose.onNodeWithText("office cannot run emulators yet").assertIsDisplayed()
        press("copy-unlock")
        val clip = compose.activity.getSystemService(ClipboardManager::class.java).primaryClip
        assertEquals("sudo usermod -aG kvm \$USER", clip?.getItemAt(0)?.text)
        assertEquals(0, count("start-$PIXEL") + count("new-emulator") + count("at-once-1"))
    }

    @Test
    fun aComputerWithoutAnyEmulatorSaysWhereToMakeOne() = runTest {
        enter(versions = emptyArray())
        devices.removed(PIXEL)
        devices.removed(SMALL)
        settle()
        list()
        compose
            .onNodeWithText(
                "There is no emulator on office yet. Make one in Android Studio, and it appears here."
            )
            .assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp", fontScale = 2f)
    fun largeTextPutsTheButtonsUnderTheName() = runTest {
        enter()
        devices.has(PIXEL, "settings" to made)
        settle()
        list()
        tag("start-$PIXEL").performScrollTo().assertIsDisplayed()
        tag("edit-$PIXEL").assertIsDisplayed()
        tag("at-once-3").performScrollTo().assertIsDisplayed()
        assertControls()
    }

    @Test
    fun theWaitNamesTheSessionWhoseAgentUsesTheOther() {
        val pixel =
            Device(
                RUNNING,
                "Pixel 9",
                DeviceKind.EMULATOR,
                DevicePlatform.ANDROID,
                null,
                DeviceState.READY,
                null,
            )
        assertEquals(
            "until “Dark colours” is done with Pixel 9",
            waitsWords(pixel, DeviceUser(false, "Dark colours")),
        )
        assertEquals("until Pixel 9 stops", waitsWords(pixel, DeviceUser(false, null)))
        assertEquals("until another one stops", waitsWords(null, null))
    }

    @Test
    fun onlyAnEmulatorThatTookAnotherIdIsTheSameOne() {
        fun device(id: String, name: String, kind: DeviceKind = DeviceKind.EMULATOR) =
            Device(id, name, kind, DevicePlatform.ANDROID, null, DeviceState.OFF, null)
        fun list(vararg devices: Device) = DeviceList(DeviceTools.READY, devices.toList())
        val pixel = device(PIXEL, "Pixel 9")
        assertEquals(
            mapOf(PIXEL to RUNNING),
            list(
                    device(RUNNING, "Pixel 9").copy(state = DeviceState.STARTING),
                    device("p2", "Pixel 9", DeviceKind.PHONE),
                )
                .movedSince(list(pixel)),
        )
        assertEquals(
            "avd:Whaleshark_1234abcd",
            device("$RUNNING:Whaleshark_1234abcd", "Phone").emulatorId,
        )
        val previous = device(RUNNING, "Other").copy(state = DeviceState.READY)
        val reused = previous.copy(name = pixel.name)
        assertEquals(mapOf(PIXEL to RUNNING), list(reused).movedSince(list(previous, pixel)))
        val running = device(RUNNING, "Renamed").copy(offId = PIXEL)
        assertEquals(mapOf(PIXEL to RUNNING), list(running).movedSince(list(pixel)))
        assertEquals(mapOf(RUNNING to PIXEL), list(pixel).movedSince(list(running)))
        assertEquals(emptyMap<String, String>(), list(pixel).movedSince(null))
        assertEquals(
            emptyMap<String, String>(),
            list(device("a", "Pixel 9"), device("b", "Pixel 9")).movedSince(list(pixel)),
        )
        assertEquals(
            emptyMap<String, String>(),
            list(pixel, device(RUNNING, "Pixel 9")).movedSince(list(pixel)),
        )
    }
}
