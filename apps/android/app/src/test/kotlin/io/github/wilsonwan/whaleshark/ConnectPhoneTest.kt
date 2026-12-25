package io.github.wilsonwan.whaleshark

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

private const val CODE = "048213"

@OptIn(ExperimentalCoroutinesApi::class)
class ConnectPhoneTest : ShellFixture() {
    private lateinit var fake: FakeMachine

    /** The list of a computer that takes real phones and has no emulators. */
    private suspend fun TestScope.enter(pairs: Boolean = true, setUp: () -> Unit = {}) {
        fake =
            FakeMachine(
                backgroundScope,
                listOf(FakeMachine.project(), FakeMachine.session("s1")),
            )
        fake.devices.offer()
        fake.devices.offerPhones(pairs)
        fake.answers("devices.connect") { JsonObject(emptyMap()) }
        setUp()
        openList(fake)
        tap("session-s1")
        settle()
        tap("menu-New session")
        press("session-device")
    }

    private fun answersPair(vararg states: String) {
        val left = ArrayDeque(states.toList())
        fake.answers("devices.pair") {
            JsonObject(mapOf("state" to JsonPrimitive(left.removeFirst())))
        }
    }

    private fun TestScope.settle() {
        repeat(3) {
            testScheduler.advanceTimeBy(200)
            flush()
        }
    }

    private fun TestScope.press(name: String) {
        tap(name)
        settle()
    }

    private fun TestScope.type(name: String, text: String) {
        tag(name).performScrollTo().performTextInput(text)
        settle()
    }

    private fun asked(method: String) =
        fake.params("devices.$method").map { params ->
            params.mapValues { (it.value as JsonPrimitive).content }
        }

    private fun count(name: String) =
        compose.onAllNodes(hasTestTag(name)).fetchSemanticsNodes().size

    @Test
    fun aPhoneIsConnectedByItsCodeAlone() = runTest {
        enter()
        answersPair("connected")
        press("connect-phone")
        compose
            .onNodeWithText("For another phone than this one", substring = true)
            .assertIsDisplayed()
        type("phone-code", "04 82")
        assertEquals(0, asked("pair").size)
        type("phone-code", "13")
        assertEquals(listOf(mapOf("code" to CODE)), asked("pair"))
        assertEquals(0, count("connect-phone-sheet"))
    }

    @Test
    fun aPhoneThatIsNotFoundNeedsItsAddresses() = runTest {
        enter { fake.devices.addPhone("phone-1", "Pixel 6") }
        answersPair("not-found", "paired")
        press("connect-phone")
        assertEquals(0, count("phone-address"))
        type("phone-code", CODE)
        compose
            .onNodeWithText(
                "The phone was not found. Type the address that it shows under the code."
            )
            .assertExists()
        tag("phone-send").assertIsNotEnabled().assertTextContains("Pair")
        type("phone-address", " 192.168.0.7:37123 ")
        tag("phone-send").performScrollTo().assertIsEnabled()
        press("phone-send")
        assertEquals(mapOf("code" to CODE, "address" to "192.168.0.7:37123"), asked("pair").last())
        assertEquals(0, count("phone-code"))
        tag("phone-send").assertIsNotEnabled().assertTextContains("Connect")
        type("phone-address", "192.168.0.7:41235")
        press("phone-send")
        assertEquals(listOf(mapOf("address" to "192.168.0.7:41235")), asked("connect"))
        assertEquals(0, count("connect-phone-sheet"))
    }

    @Test
    fun aWrongCodeIsTypedAgain() = runTest {
        enter()
        val answer = CompletableDeferred<Unit>()
        fake.sends("devices.pair") {
            answer.await()
            ReplyError("failed", "The phone did not take the code.").takeIf {
                asked("pair").size == 1
            }
        }
        answersPair("connected")
        press("connect-phone")
        type("phone-code", CODE)
        tag("phone-status").assertTextContains("Looking for the phone…")
        answer.complete(Unit)
        settle()
        tag("phone-status").assertTextContains("The phone did not take the code.")
        type("phone-code", "111222")
        assertEquals("111222", asked("pair").last()["code"])
        assertEquals(0, count("connect-phone-sheet"))
    }

    @Test
    fun aPhoneThatLinuxKeepsAwaySaysWhatIsMissing() = runTest {
        enter { fake.devices.addPhone("phone-1", "Pixel 6", "offline", "cable") }
        tag("device-phone-1").assertTextContains("Android 17 by cable · Not reachable")
        fake.devices.has("phone-1", "problem" to JsonPrimitive("usb-rules"))
        settle()
        tag("device-phone-1").assertTextContains("Linux needs the USB rules for Android")
    }

    @Test
    fun aServerThatTakesNoCodeShowsOnlyTheCable() = runTest {
        enter(pairs = false)
        press("connect-phone")
        compose.onNodeWithText("With a cable").assertIsDisplayed()
        assertEquals(0, count("phone-code"))
    }
}
