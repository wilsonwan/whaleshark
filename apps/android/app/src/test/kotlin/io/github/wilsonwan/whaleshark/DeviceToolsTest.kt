package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config

private const val TERMS = "1. Introduction\n\n1.1 These are the terms."
private const val SIZES = "This happens once: 2.9 GB to download, about 14 GB on the disk."

@OptIn(ExperimentalCoroutinesApi::class)
@Config(shadows = [ConversationClock::class])
class DeviceToolsTest : ShellFixture(ConversationClock.rule()) {
    private lateinit var fake: FakeMachine
    private val devices
        get() = fake.devices

    /** A session of a computer that is as [prepare] leaves it. */
    private suspend fun TestScope.enter(prepare: () -> Unit) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
            )
        devices.offer()
        prepare()
        openList(fake)
        tap("session-s1")
        settle()
    }

    private suspend fun TestScope.enterWithoutTools() = enter {
        devices.offerTools(hasNone = true, terms = TERMS)
    }

    private fun TestScope.settle() {
        repeat(3) {
            testScheduler.advanceTimeBy(200)
            flush()
        }
    }

    private fun TestScope.press(name: String) {
        tag(name).performClick()
        settle()
    }

    private fun TestScope.list() {
        press("menu-New session")
        press("session-device")
    }

    private fun shows(words: String) = compose.onNodeWithText(words).assertIsDisplayed()

    private fun count(name: String) =
        compose.onAllNodes(hasTestTag(name)).fetchSemanticsNodes().size

    private fun asked(method: String) = fake.params("devices.$method")

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

    private fun progress(received: Long, version: String? = null, unpacks: Boolean = false) =
        buildJsonObject {
            put("for", "emulators")
            if (version != null) put("version", version)
            putJsonObject("progress") {
                put("received", received)
                put("total", 2_900_000_000)
                if (unpacks) put("isUnpacking", true) else put("secondsLeft", 100)
            }
        }

    private fun problem(words: String, version: String? = null) = buildJsonObject {
        put("for", "emulators")
        if (version != null) put("version", version)
        put("problem", words)
    }

    private fun request() = example(376)

    private suspend fun TestScope.asks(item: JsonObject = request()) {
        fake.publish("s1", item)
        fake.change(
            FakeMachine.session("s1").sessionData {
                put("state", "needs-you")
                putJsonObject("request") {
                    put("id", item.text("request"))
                    put("kind", "approval")
                    put("at", 1)
                    put("seq", 376)
                }
            }
        )
        settle()
    }

    private fun answers() =
        fake.params("sessions.answer").map { it.getValue("answer").jsonObject.text("choice") }

    private suspend fun TestScope.enterWithSupportOff(setup: Boolean) {
        enter {
            fake.features += "device-helper-settings"
            if (setup) devices.offerTools()
            fake.answers("devices.list") {
                buildJsonObject {
                    put("tools", "failed")
                    put("androidOff", true)
                    putJsonArray("devices") {}
                    if (setup) putJsonObject("setup") { put("for", "emulators") }
                }
            }
        }
        list()
        shows("Android support is off on office. Turn it on in Devices on that computer.")
        assertEquals(0, count("new-emulator"))
    }

    @Test
    fun disabledSupportHasAnExplanationWithoutSetup() = runTest {
        enterWithSupportOff(setup = false)
    }

    @Test
    fun disabledSupportHasAnExplanationEvenWhenSetupIsAvailable() = runTest {
        enterWithSupportOff(setup = true)
    }

    @Test
    fun theToolsAreInstalledAfterOneYes() = runTest {
        enterWithoutTools()
        list()
        shows("There are no Android tools on office yet")
        shows("To run apps, office needs Google’s emulator. $SIZES")
        assertControls()
        press("accept-tools")
        assertEquals("offer-1", asked("installTools").single().text("offer"))
        assertFalse("emulator" in asked("installTools").single())
        devices.installs(progress(900_000_000))
        settle()
        shows("Installing the Android tools")
        shows("0.9 of 2.9 GB, 2 min left")
        assertEquals(0, count("accept-tools"))
        assertControls()
        devices.installs(progress(2_900_000_000, unpacks = true))
        settle()
        shows("Unpacking")
        press("cancel-tools")
        assertEquals(1, asked("cancelTools").size)
        devices.offerEmulators("17")
        devices.add("avd:Phone", "Phone", "off")
        devices.installs(null)
        settle()
        tag("start-avd:Phone").assertIsDisplayed()
    }

    @Test
    fun theTermsCanBeReadAndAcceptedThere() = runTest {
        enterWithoutTools()
        list()
        press("read-terms")
        shows("1. Introduction")
        shows("1.1 These are the terms.")
        press("close-terms")
        assertTrue(asked("installTools").isEmpty())
        press("read-terms")
        press("accept-terms")
        assertEquals(1, asked("installTools").size)
        assertEquals(0, count("terms"))
    }

    @Test
    fun aFailureSaysWhyAndCanBeTriedAgain() = runTest {
        enterWithoutTools()
        fake.failNext("devices.toolsOffer", "failed", "Google does not answer.")
        list()
        shows("Google does not answer.")
        press("retry-offer")
        fake.failNext("devices.installTools", "failed", "There is no room on the disk.")
        press("accept-tools")
        shows("There is no room on the disk.")
        tag("accept-tools").assertIsEnabled()
        press("accept-tools")
        devices.installs(problem("The download broke off."))
        settle()
        shows("The download broke off.")
    }

    @Test
    fun whereOnlyEmulatorsLackSomethingTheRowForANewOneLeadsThere() = runTest {
        enter { devices.offerTools() }
        devices.addPhone("phone-1", "Pocket phone")
        settle()
        list()
        tag("new-emulator").assertTextContains("Needs Google’s tools first")
        press("new-emulator")
        press("accept-tools")
        assertEquals(1, asked("installTools").size)
        devices.installs(progress(0))
        settle()
        assertEquals(0, count("accept-tools") + count("new-emulator"))
        tag("tools-progress").assertIsDisplayed()
        tag("device-phone-1").assertIsDisplayed()
    }

    @Test
    fun aComputerThatCannotRunEmulatorsStillReachesPhones() = runTest {
        enter { devices.offerTools("phones", hasNone = true) }
        list()
        shows("To reach a phone, office needs Google’s program for that. $SIZES")
    }

    private suspend fun TestScope.enterWithMore() {
        enter {
            devices.offerTools(lacks = null, terms = TERMS)
            devices.offerEmulators("17", hasMore = true)
            devices.add("avd:Phone", "Phone", "off")
        }
        fake.answers("devices.moreVersions") {
            buildJsonObject {
                putJsonArray("versions") {
                    for (version in listOf("17", "15")) addJsonObject {
                        put("version", version)
                        put("download", 1_600_000_000)
                    }
                }
            }
        }
        list()
        press("new-emulator")
        press("choose-version")
    }

    @Test
    fun aNewEmulatorCanHaveAnAndroidThatIsInstalledFirst() = runTest {
        enterWithMore()
        tag("version-17").assertIsSelected()
        tag("version-15").assertTextContains("1.6 GB to download")
        assertControls()
        press("version-15")
        assertEquals("15", asked("toolsOffer").last().text("version"))
        shows("Android 15 is not on office yet. $SIZES")
        press("size-Tablet")
        press("accept-tools")
        val installed = asked("installTools").single()
        assertEquals("offer-1", installed.text("offer"))
        val emulator = installed.getValue("emulator").jsonObject
        assertEquals("tablet 15", emulator.text("size") + " " + emulator.text("version"))
        assertEquals(0, count("emulator-sheet"))
        devices.installs(progress(900_000_000, "15"))
        settle()
        shows("Installing Android 15")
        devices.installs(problem("The download broke off.", "15"))
        settle()
        tag("new-emulator").assertTextContains("Android 15: The download broke off.")
        press("new-emulator")
        tag("emulator-save").assertIsEnabled()
    }

    @Test
    fun aRefusedVersionKeepsTheSheetAndSaysWhy() = runTest {
        enterWithMore()
        press("version-15")
        fake.failNext("devices.installTools", "failed", "There is no room on the disk.")
        press("accept-tools")
        shows("There is no room on the disk.")
        tag("accept-tools").assertIsEnabled()
        press("choose-version")
        press("version-17")
        tag("emulator-save").assertIsEnabled()
        assertEquals(0, count("accept-tools") + count("read-terms"))
    }

    @Test
    fun withoutOtherVersionsThoseThatAreThereStay() = runTest {
        enter {
            devices.offerTools(lacks = null)
            devices.offerEmulators("17", "16", hasMore = true)
            devices.add("avd:Phone", "Phone", "off")
        }
        fake.failNext("devices.moreVersions", "failed", "Google does not answer.")
        list()
        press("new-emulator")
        press("choose-version")
        shows("Google does not answer.")
        press("version-16")
        tag("choose-version").assertTextContains("16")
        assertEquals(0, count("versions"))
    }

    @Test
    fun anAgentAsksAndOnlyThePersonAccepts() = runTest {
        enterWithoutTools()
        asks()
        val body = hasAnyAncestor(hasTestTag("request-body"))
        compose
            .onNode(body and hasText("To run apps, office needs", substring = true))
            .assertIsDisplayed()
        for (absent in listOf("device_install_tools", "developer.android.com")) assertEquals(
            0,
            compose
                .onAllNodes(body and hasText(absent, substring = true))
                .fetchSemanticsNodes()
                .size,
        )
        tag("choice-0").assertTextContains("Accept and install")
        tag("choice-1").assertTextContains("Not now")
        press("read-terms")
        shows("1.1 These are the terms.")
        press("accept-terms")
        assertEquals(listOf("accept"), answers())
        assertTrue(asked("installTools").isEmpty())
    }

    @Test
    fun anAgentHearsNotNow() = runTest {
        enterWithoutTools()
        asks()
        press("choice-1")
        assertEquals(listOf("later"), answers())
    }

    @Test
    fun withoutTheOfferTheRequestSaysWhereTheTermsAre() = runTest {
        enter {}
        asks()
        compose
            .onNodeWithText("https://developer.android.com/studio/terms", substring = true)
            .assertIsDisplayed()
        assertEquals(0, count("read-terms"))
    }

    @Test
    fun theConversationShowsTheProgressWhileTheAgentWaits() = runTest {
        enterWithoutTools()
        val step =
            example(20).changed {
                putJsonObject("tool") {
                    put("kind", "other")
                    put("name", "mcp__whaleshark__device_install_tools")
                    put("summary", null as String?)
                    put("input", "{}")
                    put("output", null as String?)
                    put("outputTruncated", false)
                }
                put("status", "running")
                put("duration", null as Long?)
            }
        fake.publish("s1", step)
        fake.change(FakeMachine.session("s1").sessionData { put("state", "working") })
        devices.installs(progress(900_000_000))
        settle()
        shows("Installing the Android tools")
        shows("0.9 of 2.9 GB, 2 min left")
        press("cancel-tools")
        assertEquals(1, asked("cancelTools").size)
        devices.installs(progress(900_000_000, "15"))
        settle()
        assertEquals(0, count("tools-progress"))
        fake.publish(
            "s1",
            step.changed {
                put("rev", 22)
                put("status", "done")
                put("duration", 95)
            },
        )
        devices.installs(progress(900_000_000))
        settle()
        assertEquals(0, count("tools-progress"))
    }

    @Test
    fun theAnswerIsToldInPlainWords() = runTest {
        enterWithoutTools()
        fun answered(allows: Boolean) =
            request().changed {
                if (!allows) put("rev", 377)
                put("outcome", "answered")
                putJsonObject("choice") {
                    put("label", if (allows) "Accept and install" else "Not now")
                    put("allows", allows)
                }
            }
        fake.publish("s1", answered(true))
        settle()
        compose.onNodeWithContentDescription("You accepted the Android tools").assertIsDisplayed()
        fake.publish("s1", answered(false))
        settle()
        compose
            .onNodeWithContentDescription("You did not want the Android tools now")
            .assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w360dp-h640dp", fontScale = 2f)
    fun largeTextKeepsEverythingInReach() = runTest {
        enterWithoutTools()
        list()
        tag("read-terms").performScrollTo().assertIsDisplayed()
        press("read-terms")
        tag("accept-terms").assertIsDisplayed()
        press("close-terms")
        assertControls()
        devices.installs(progress(900_000_000))
        settle()
        tag("cancel-tools").assertIsDisplayed()
        assertControls()
    }
}
