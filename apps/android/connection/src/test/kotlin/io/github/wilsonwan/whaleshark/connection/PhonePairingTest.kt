package io.github.wilsonwan.whaleshark.connection

import java.util.concurrent.CopyOnWriteArrayList
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PhonePairingTest {
    @get:Rule val temporary = TemporaryFolder()
    private lateinit var phone: AttachFixture
    private val servers = mutableListOf<TestSshServer>()
    private val numbers = CopyOnWriteArrayList<String>()
    private val once = OneTimeKey(ByteArray(32) { 7 })
    private val onceBlob = sshString(SSH_KEY_TYPE) + sshString(once.publicKey)

    @Before
    fun start() {
        phone = AttachFixture(temporary)
    }

    @After
    fun stop() {
        phone.close()
        servers.forEach { it.awaitNoSessions() }
        phone.awaitNothingRunning()
        servers.forEach { it.close() }
    }

    private fun server(vararg keys: ByteArray = arrayOf(onceBlob), pair: CommandBehaviour? = null) =
        TestSshServer(auth = ServerAuth(publicKeys = keys.toList()), pair = pair).also {
            servers += it
        }

    private fun answering(vararg statuses: String): CommandBehaviour = { command ->
        command.stdin.bufferedReader().readLine()
        command.write(statuses.joinToString("") { "$it\n" })
        0
    }

    private fun pairTest(body: suspend CoroutineScope.() -> Unit) =
        runBlocking<Unit> { withTimeout(WAIT_SECONDS.seconds) { body() } }

    private suspend fun ask(vararg pins: Pair<Address, HostKey>, name: String = "Pixel 11") =
        PhonePairing(SshlibClient(), phone.keys, name).ask("me", mapOf(*pins), once) {
            numbers += it
        }

    private val TestSshServer.pin
        get() = address to hostKey

    private val free = Address("127.0.0.1", 1)

    @Test
    fun theNumberIsTheOneTheServerShows() {
        assertEquals("991126", phoneNumber(ByteArray(32) { 7 }, ByteArray(32) { 2 }))
    }

    @Test
    fun aPhoneIsLetInAfterItWaited() = pairTest {
        val asked = CompletableDeferred<String>()
        val server = server { command ->
            asked.complete(command.stdin.bufferedReader().readLine())
            command.write("Welcome\nWHALESHARK-PAIR 1 waiting\nWHALESHARK-PAIR 1 let-in\n")
            0
        }
        assertEquals(
            PairingResult.LetIn(server.address),
            ask(free to server.hostKey, server.pin, name = "Pixel\n\"11\""),
        )
        val own = phone.keys.getOrMake().publicKey
        assertEquals(listOf(phoneNumber(once.publicKey, own)), numbers)
        val request = Json.parseToJsonElement(asked.await()).jsonObject
        assertEquals("Pixel \"11\"", request.getValue("name").jsonPrimitive.content)
        assertEquals(
            java.util.Base64.getEncoder().encodeToString(own),
            request.getValue("key").jsonPrimitive.content,
        )
    }

    @Test
    fun aPhoneWhoseOwnKeyWorksAsksNobody() = pairTest {
        val server = server(onceBlob, phone.keys.getOrMake().blob)
        assertEquals(PairingResult.AlreadyIn(server.address), ask(server.pin))
        assertEquals(emptyList<String>(), numbers)
    }

    @Test
    fun eachAnswerIsTold() {
        val answers =
            mapOf(
                "refused" to PairingResult.Refused,
                "closed" to PairingResult.CodeOver,
                "expired" to PairingResult.CodeOver,
                "used" to PairingResult.CodeOver,
                "failed" to PairingResult.NotAdded,
                "not-running" to PairingResult.NotRunning,
                "something-new" to PairingResult.ConnectionFailed,
            )
        for ((status, result) in answers) pairTest {
            val server = server(pair = answering("WHALESHARK-PAIR 1 $status"))
            val key = OneTimeKey(ByteArray(32) { 7 })
            val told =
                PhonePairing(SshlibClient(), phone.keys, "Pixel").ask(
                    "me",
                    mapOf(server.pin),
                    key,
                ) {}
            assertEquals(status, result, told)
        }
    }

    @Test
    fun aCodeThatIsOverIsTold() = pairTest {
        assertEquals(PairingResult.CodeOver, ask(server(ByteArray(1)).pin))
    }

    @Test
    fun anotherHostKeyGetsNoKeyAndNoQuestion() = pairTest {
        val server = server()
        val other = hostKeyOf(ed25519Pair())
        assertEquals(PairingResult.OtherComputer(server.address), ask(server.address to other))
        assertEquals(0, server.authCalls.get())
        phone.prompts.askedNothing()
    }

    @Test
    fun noAddressThatAnswersIsTold() = pairTest {
        val result = ask(free to hostKeyOf(ed25519Pair()))
        assertEquals(
            PairingResult.Unreachable(
                listOf(AttachResult.Unreachable(free, UnreachableKind.Refused))
            ),
            result,
        )
    }

    @Test
    fun aComputerThatSaysNothingUsefulIsNotReadForever() = pairTest {
        val server = server { command ->
            quietly { while (true) command.write("x".repeat(1024) + "\n") }
            0
        }
        assertEquals(PairingResult.ConnectionFailed, ask(server.pin))
    }

    @Test
    fun leavingEndsTheRequest() = pairTest {
        val waiting = CompletableDeferred<Unit>()
        val ended = CompletableDeferred<Unit>()
        val server = server { command ->
            command.stdin.bufferedReader().readLine()
            command.write("WHALESHARK-PAIR 1 waiting\n")
            waiting.complete(Unit)
            quietly { command.stdin.read() }
            ended.complete(Unit)
            0
        }
        val request = async { ask(server.pin) }
        waiting.await()
        request.cancelAndJoin()
        ended.await()
        assertEquals(2, server.sessionsOpened.get())
    }

    @Test
    fun theOneTimeKeyIsForgotten() = pairTest {
        val data = byteArrayOf(1)
        val before = once.sign(data)
        ask(server(pair = answering("WHALESHARK-PAIR 1 refused")).pin)
        assertFalse(before.contentEquals(once.sign(data)))
    }
}
