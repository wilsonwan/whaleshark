package io.github.wilsonwan.whaleshark

import android.Manifest
import android.os.Looper
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performTextReplacement
import io.github.wilsonwan.whaleshark.connection.Address
import io.github.wilsonwan.whaleshark.connection.AttachResult
import io.github.wilsonwan.whaleshark.connection.HostKey
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.OneTimeKey
import io.github.wilsonwan.whaleshark.connection.PairingResult
import io.github.wilsonwan.whaleshark.connection.PhoneKey
import io.github.wilsonwan.whaleshark.connection.SignInResult
import io.github.wilsonwan.whaleshark.connection.SshCommand
import io.github.wilsonwan.whaleshark.connection.UnreachableKind
import io.github.wilsonwan.whaleshark.connection.phoneNumber
import io.github.wilsonwan.whaleshark.protocol.Phones
import java.util.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private val seed = ByteArray(32) { 5 }
private val onceLine = "once ${Base64.getEncoder().withoutPadding().encodeToString(seed)}\n"
private val oneTimePublic = OneTimeKey(seed).publicKey
private val lan = Address("192.168.1.20", 22)

class LettingInTest {
    private class Asked(val pins: Map<Address, HostKey>, val once: OneTimeKey) {
        val answer = CompletableDeferred<PairingResult>()
        lateinit var waiting: (String) -> Unit
    }

    private val asked = mutableListOf<Asked>()
    private val done = mutableListOf<Boolean>()
    private var allowed = true

    private fun letting() =
        LettingIn(
            CoroutineScope(Dispatchers.Unconfined),
            { allowed },
            { _, pins, once, waiting ->
                val request = Asked(pins, once).also { it.waiting = waiting }
                asked += request
                request.answer.await()
            },
        ) { _, _, already ->
            done += already
        }

    private fun code() = parsePairing(EXAMPLE + onceLine)

    private fun forgotten(key: OneTimeKey) {
        val field = OneTimeKey::class.java.getDeclaredField("seed").apply { isAccessible = true }
        assertArrayEquals(ByteArray(32), field.get(key) as ByteArray)
    }

    @Test
    fun aRequestShowsItsNumberAndEndsWhenThePhoneIsIn() {
        val letting = letting()
        letting.start(code())
        assertEquals(LetInRequest("studio", LetInStep.Connecting), letting.request.value)
        asked.single().waiting("042917")
        assertEquals(LetInStep.Waiting("042917"), letting.request.value?.step)
        asked.single().answer.complete(PairingResult.LetIn(lan))
        assertNull(letting.request.value)
        assertEquals(listOf(false), done)
        forgotten(asked.single().once)
    }

    @Test
    fun aRefusalStaysUntilItIsClosed() {
        val letting = letting()
        letting.start(code())
        asked.single().answer.complete(PairingResult.Refused)
        assertEquals(LetInStep.Over(PairingResult.Refused), letting.request.value?.step)
        letting.stop()
        assertNull(letting.request.value)
        assertTrue(done.isEmpty())
    }

    @Test
    fun aStoppedRequestIsTakenBackAndForgotten() {
        val letting = letting()
        letting.start(code())
        letting.stop()
        assertNull(letting.request.value)
        assertFalse(asked.single().answer.complete(PairingResult.LetIn(lan)) && done.isNotEmpty())
        forgotten(asked.single().once)
    }

    @Test
    fun anErrorWhileAskingIsTold() {
        val letting = letting()
        letting.start(code())
        asked.single().answer.completeExceptionally(IllegalStateException())
        assertEquals(LetInStep.Over(PairingResult.ConnectionFailed), letting.request.value?.step)
    }

    @Test
    fun onlyAllowedAddressesAreUsedWithoutTheLocalNetwork() {
        allowed = false
        val letting = letting()
        letting.start(code())
        assertEquals(LetInStep.LocalNetwork, letting.request.value?.step)
        assertTrue(asked.isEmpty())
        letting.proceed()
        assertEquals(listOf("100.101.102.103"), asked.single().pins.keys.map { it.host })
        letting.proceed()
        assertEquals(1, asked.size)
    }

    @Test
    fun aComputerOnlyOnTheLocalNetworkNeedsThePermission() {
        allowed = false
        val letting = letting()
        val code = parsePairing(EXAMPLE.replace("100.101.102.103", "10.0.0.7") + onceLine)
        letting.start(code)
        letting.proceed()
        assertEquals(LetInStep.LocalNetworkRefused, letting.request.value?.step)
        assertTrue(asked.isEmpty())
        forgotten(checkNotNull(code.once))
    }

    @Test
    fun everyEndSaysWhatToDo() {
        val ends =
            listOf(
                PairingResult.Refused,
                PairingResult.CodeOver,
                PairingResult.OtherComputer(lan),
                PairingResult.Unreachable(
                    listOf(AttachResult.Unreachable(lan, UnreachableKind.TimeOut))
                ),
                PairingResult.Unreachable(
                    listOf(AttachResult.Unreachable(lan, UnreachableKind.Refused))
                ),
                PairingResult.KeyUnreadable,
                PairingResult.NotRunning,
                PairingResult.NotAdded,
                PairingResult.ConnectionFailed,
            )
        val words = ends.map { letInWords("studio", LetInStep.Over(it)) }
        assertEquals(ends.size, words.map { it.title }.toSet().size)
        assertTrue(words.all { it.text.isNotEmpty() })
        assertTrue(words[3].text.contains("same network") && words[3].text.contains("Tailscale"))
        assertTrue(words[4].text.contains("SSH server"))
    }

    @Test
    fun aCodeMayLoseItsLastLineBreak() {
        assertArrayEquals(oneTimePublic, readCode((EXAMPLE + onceLine).trim()).once?.publicKey)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class, qualifiers = "w400dp-h900dp")
class LetInTest : ShellFixture() {
    private val hostKey = "ssh-ed25519 $PUBLIC"

    private fun code(host: String = "work.example") =
        "whaleshark-pair 1\nname studio\nuser sam\naddr $host 22 $hostKey\n$onceLine"

    private inner class PairCommand : SshCommand {
        override val stdout = Channel<ByteArray>(Channel.UNLIMITED)
        override val stderr = Channel<ByteArray>(Channel.UNLIMITED)
        @Volatile var sent = ""
        @Volatile var released = false

        fun say(status: String) {
            stdout.trySend("WHALESHARK-PAIR 1 $status\n".toByteArray())
        }

        override suspend fun write(bytes: ByteArray) {
            sent += bytes.decodeToString()
        }

        override suspend fun finishInput() = Unit

        override suspend fun awaitClose() = Unit

        override fun release() {
            released = true
        }

        override suspend fun probe() = Unit

        override suspend fun exitStatus() = 0
    }

    private fun takesOnlyTheOneTimeKey(): PairCommand {
        val command = PairCommand()
        app.signIn = { handler ->
            val once = handler.publicKey()?.takeLast(32) == oneTimePublic.toList()
            if (once) SignInResult.Success else SignInResult.Rejected
        }
        app.runs = { if (it == "pair") command else null }
        return command
    }

    private fun paste(text: String) {
        tap("start-scan")
        tag("paste").performTextReplacement(text)
    }

    private fun awaitTitle(text: String) =
        compose.waitUntil(10000) {
            compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
        }

    @Test
    fun aCodeAsksWaitsAndOpensTheComputer() {
        val command = takesOnlyTheOneTimeKey()
        paste(code())
        awaitTitle("Connecting to studio")
        compose.waitUntil(10000) { compose.runOnIdle { command.sent.endsWith("\n") } }
        command.say("waiting")
        awaitTitle("Waiting for you to let this phone in on studio")
        val keys = shell.keys
        val phoneKey = runBlocking(Dispatchers.IO) { keys.getOrMake().publicKey }
        val number = phoneNumber(oneTimePublic, phoneKey)
        tag("let-in-number").assertTextEquals("${number.take(3)}\u00A0${number.drop(3)}")
        assertTrue(shell.machines.value!!.isEmpty())
        command.say("let-in")
        compose.waitUntil(10000) { shell.machines.value!!.isNotEmpty() }
        compose.waitForIdle()
        val saved = shell.machines.value!!.single().entry
        assertEquals("studio", saved.name)
        assertEquals("sam", saved.user)
        assertEquals(app.offered, runBlocking { shell.pins(saved) }.values.single())
        tag("let-in").assertDoesNotExist()
        tag("paste").assertDoesNotExist()
        assertNull(shell.lettingIn.request.value)
    }

    @Test
    fun aRefusalIsToldAndCancelledRequestsAreTakenBack() {
        val command = takesOnlyTheOneTimeKey()
        paste(code())
        command.say("refused")
        awaitTitle("This phone was not let in")
        tag("let-in-text").assertTextContains("make a new code", substring = true)
        tap("let-in-stop")
        tag("paste").assertIsDisplayed()
        val second = takesOnlyTheOneTimeKey()
        tag("paste").performTextReplacement(code())
        second.say("waiting")
        awaitTag("let-in-number")
        systemBack()
        awaitTag("paste")
        compose.waitUntil(10000) { shell.lettingIn.request.value == null }
        assertTrue(shell.machines.value!!.isEmpty())
    }

    @Test
    fun theSecretOfACodeNeverStaysOnThePage() {
        app.signIn = { SignInResult.Rejected }
        paste(code())
        awaitTitle("This code no longer works")
        tap("let-in-stop")
        tag("paste").assertTextContains("")
        tag("paste").performTextReplacement(code().replace("user sam", "user !"))
        compose.onNodeWithText("Invalid pairing code at line 3: user !").assertExists()
        assertTrue(
            compose
                .onAllNodesWithText(onceLine.trim(), substring = true)
                .fetchSemanticsNodes()
                .isEmpty()
        )
    }

    @Test
    fun anotherHostKeyIsNotTrusted() {
        val other = Base64.getEncoder().encodeToString(PhoneKey(ByteArray(32) { 9 }).blob)
        paste(code().replace(hostKey, "ssh-ed25519 $other"))
        awaitTitle("This is not the computer in the code")
        assertFalse(app.received.isCompleted)
        assertTrue(compose.onAllNodesWithTag("answer").fetchSemanticsNodes().isEmpty())
    }

    @Test
    fun pairingAgainKeepsTheWorkingAddressAfterRestart() {
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_LOCAL_NETWORK)
        val tail = Address("100.101.102.103", 22)
        fun prepare(phone: ScriptedApp) {
            phone.offlineAddress = tail
            phone.signIn = { SignInResult.Success }
            phone.runs = PanelPeer(listOf("phones"))::run
        }
        prepare(app)
        compose.runOnUiThread {
            shell.add(Form("Desk", "sam", listOf(Endpoint(tail))), mapOf(tail to app.offered))
        }
        compose.waitUntil(10000) { shell.machines.value!!.isNotEmpty() }
        compose.waitForIdle()
        val saved = shell.machines.value!!.single().entry
        compose.runOnUiThread { shell.lettingIn.start(readCode(EXAMPLE + onceLine)) }
        compose.waitUntil(10000) {
            compose.runOnIdle {
                shell.lettingIn.request.value == null && shell.addState.value == AddState.Idle
            }
        }
        fun checkConnection(phone: ScriptedApp) {
            val machine = phone.shell.machines.value!!.single()
            assertEquals(saved.copy(addresses = listOf(tail, lan)), machine.entry)
            assertEquals(phone.offered, runBlocking { phone.shell.pins(machine.entry) }[lan])
            compose.waitUntil(10000) {
                shadowOf(Looper.getMainLooper()).idle()
                machine.connection?.state?.value is MachineState.Connected
            }
        }
        checkConnection(app)
        val fresh = ScriptedApp()
        prepare(fresh)
        fresh.restartWith(app)
        try {
            compose.waitUntil(10000) {
                shadowOf(Looper.getMainLooper()).idle()
                fresh.shell.machines.value != null
            }
            compose.runOnUiThread { fresh.shell.connect(saved.id) }
            checkConnection(fresh)
        } finally {
            fresh.onTerminate()
        }
    }

    @Test
    fun aSavedComputerIsOpenedAndNotSavedTwice() {
        val command = takesOnlyTheOneTimeKey()
        paste(code())
        command.say("let-in")
        compose.waitUntil(10000) { shell.machines.value!!.size == 1 }
        val first = shell.machines.value!!.single().entry
        compose.waitForIdle()
        app.signIn = { SignInResult.Success }
        compose.runOnUiThread { shell.lettingIn.start(readCode(code())) }
        compose.waitUntil(10000) { shell.lettingIn.request.value == null }
        compose.waitForIdle()
        assertEquals(first, shell.machines.value!!.single().entry)
    }

    @Test
    fun theLocalNetworkIsAskedForBeforeThePhoneAsks() {
        val command = takesOnlyTheOneTimeKey()
        paste(code("192.168.1.20"))
        awaitPermission(Manifest.permission.ACCESS_LOCAL_NETWORK)
        val request = shadowOf(compose.activity).lastRequestedPermission
        assertEquals(
            listOf(Manifest.permission.ACCESS_LOCAL_NETWORK),
            request.requestedPermissions.toList(),
        )
        assertEquals("", command.sent)
        compose.runOnUiThread {
            compose.activity.activityResultRegistry.dispatchResult(request.requestCode, false)
        }
        awaitTitle("This phone cannot reach studio")
        tag("app-settings").assertExists()
    }

    @Test
    fun aPhoneThatIsAlreadyInTellsTheComputer() {
        val peer = PanelPeer(listOf("phones"))
        app.signIn = { SignInResult.Success }
        app.runs = peer::run
        paste(code())
        compose.waitUntil(10000) {
            compose.runOnIdle { peer.requests.any { it.method == "phones.arrived" } }
        }
        val told = peer.requests.single { it.method == "phones.arrived" }
        assertEquals(Phones.arrived(oneTimePublic).params, told.params)
        assertEquals("studio", shell.machines.value!!.single().entry.name)
    }
}
