package io.github.wilsonwan.whaleshark.connection

import java.io.IOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NoRouteToHostException
import java.net.ServerSocket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.StandardSocketOptions
import java.net.UnknownHostException
import java.nio.channels.SocketChannel
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import kotlin.random.Random
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.apache.sshd.common.kex.BuiltinDHFactories
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SshlibClientTest {
    @get:Rule val temporary = TemporaryFolder()

    private val servers = mutableListOf<TestSshServer>()

    @After
    fun stopServers() {
        servers.forEach { it.close() }
    }

    private fun server(
        auth: ServerAuth = ServerAuth(none = true),
        keyExchanges: List<BuiltinDHFactories>? = null,
        rekeyBytes: Long? = null,
        behaviour: CommandBehaviour = scripted(),
    ) =
        TestSshServer(
                auth = auth,
                keyExchanges = keyExchanges,
                rekeyBytes = rekeyBytes,
                behaviour = behaviour,
            )
            .also { servers.add(it) }

    private suspend fun connect(server: TestSshServer): SshConnection {
        val result = SshlibClient().connect(server.address, null) { it == server.hostKey }
        return (result as SshConnectResult.Connected).connection
    }

    @Test
    fun eofLeavesTheReplyAndTheNextChannelIntact() = runBlocking {
        withTimeout(WAIT_SECONDS.seconds) {
            val server = server()
            server.behaviour = null
            server.setup = { remote ->
                val bytes = remote.stdin.readBytes()
                remote.stdout.write(bytes + 42)
                remote.stdout.flush()
                remote.stderr.write(bytes + 17)
                remote.stderr.flush()
                bytes.size
            }
            val connection = connect(server)
            try {
                assertEquals(SignInResult.Success, connection.signIn("me", RefusingHandler()))
                for (input in listOf(byteArrayOf(0, -1, 65), byteArrayOf())) {
                    val channel = checkNotNull(connection.run("sh -s"))
                    if (input.isNotEmpty()) channel.write(input)
                    channel.finishInput()
                    assertArrayEquals(input + 42, readBytes(channel.stdout, input.size + 1))
                    assertArrayEquals(input + 17, readBytes(channel.stderr, input.size + 1))
                    assertTrue(channel.stdout.receiveCatching().isClosed)
                    assertTrue(channel.stderr.receiveCatching().isClosed)
                    assertEquals(input.size, channel.exitStatus())
                    channel.release()
                }
                val inputFinished = CountDownLatch(1)
                server.setup = { remote ->
                    check(remote.stdin.read() == -1)
                    inputFinished.await()
                    remote.disconnect()
                    -1
                }
                val lost = checkNotNull(connection.run("sh -s"))
                try {
                    lost.finishInput()
                } finally {
                    inputFinished.countDown()
                }
                assertEquals(null, lost.exitStatus())
                lost.release()
                assertEquals(1, server.sessionsOpened.get())
                assertEquals(1, server.authCalls.get())
                assertEquals(List(3) { "exec" }, server.channelRequests)
            } finally {
                connection.close()
            }
            server.awaitNoSessions()
            ClientThreads.awaitNone()
        }
    }

    @Test
    fun statusAndBothStreamEndsCanPrecedeChannelClose() = runBlocking {
        withTimeout(WAIT_SECONDS.seconds) {
            val server = server()
            val command = CompletableDeferred<RemoteCommand>()
            server.setup = {
                check(it.stdin.read() == -1)
                it.sendStatus(0)
                it.sendEof()
                command.complete(it)
                it.awaitExit()
            }
            val connection = connect(server)
            try {
                assertEquals(SignInResult.Success, connection.signIn("me", RefusingHandler()))
                val channel = checkNotNull(connection.run("sh -s"))
                channel.finishInput()
                assertEquals(0, channel.exitStatus())
                assertTrue(channel.stdout.receiveCatching().isClosed)
                assertTrue(channel.stderr.receiveCatching().isClosed)
                val closed =
                    async(start = CoroutineStart.UNDISPATCHED) {
                        thrown<IOException> { channel.awaitClose() }
                    }
                assertFalse(closed.isCompleted)
                command.await().disconnect()
                closed.await()
                assertEquals(0, channel.exitStatus())
                channel.release()
            } finally {
                connection.close()
            }
            server.awaitNoSessions()
            ClientThreads.awaitNone()
        }
    }

    @Test
    fun abortReleasesBothWaitsWhenNoExitStatusArrived() = runBlocking {
        withTimeout(WAIT_SECONDS.seconds) {
            val server = server(behaviour = scripted(peer = { it.awaitExit() }))
            val connection = connect(server)
            try {
                assertEquals(SignInResult.Success, connection.signIn("me", RefusingHandler()))
                val channel = checkNotNull(connection.run(ATTACH_COMMAND))
                val status = async(start = CoroutineStart.UNDISPATCHED) { channel.exitStatus() }
                val closed =
                    async(start = CoroutineStart.UNDISPATCHED) {
                        thrown<IOException> { channel.awaitClose() }
                    }
                assertFalse(status.isCompleted)
                assertFalse(closed.isCompleted)
                connection.abort()
                assertNull(status.await())
                closed.await()
                thrown<IOException> { connection.run(ATTACH_COMMAND) }
                channel.release()
            } finally {
                connection.close()
            }
            server.awaitNoSessions()
            ClientThreads.awaitNone()
        }
    }

    @Test
    fun theNoneSignInIsAccepted() = runBlocking {
        val server = server()
        val connection = connect(server)
        assertEquals(SignInResult.Success, connection.signIn("me", RefusingHandler()))
        connection.close()
        server.awaitNoSessions()
    }

    @Test
    fun theServerAcceptsThePhoneKeySignedThroughTheCallback() = runBlocking {
        val keys = PhoneKeys(temporary.newFolder("keys"), SoftwareSealer(), "Pixel")
        val key = keys.getOrMake()
        val server = server(ServerAuth(publicKeys = listOf(key.blob)))
        val connection = connect(server)
        var signed = 0
        val handler =
            object : RefusingHandler() {
                override suspend fun publicKey() = key.blob

                override suspend fun sign(data: ByteArray): ByteArray {
                    signed++
                    return sshString(SSH_KEY_TYPE) + sshString(keys.sign(data))
                }
            }
        assertEquals(SignInResult.Success, connection.signIn("me", handler))
        assertEquals(1, signed)
        connection.close()
    }

    @Test
    fun sixtyFourMebibytesEachWayArriveWholeWhileTheServerRekeysEveryMebibyte() = runBlocking {
        val server = server(rekeyBytes = 1024L * 1024, behaviour = echo)
        val connection = connect(server)
        connection.signIn("me", RefusingHandler())
        val command = checkNotNull(connection.run(ATTACH_COMMAND))
        val total = 64 * 1024 * 1024
        val chunk = 256 * 1024
        val random = Random(110)
        val sent = MessageDigest.getInstance("SHA-256")
        val received = async {
            val digest = MessageDigest.getInstance("SHA-256")
            var count = 0
            while (count < total) {
                val bytes = command.stdout.receive()
                digest.update(bytes)
                count += bytes.size
            }
            assertEquals(total, count)
            digest.digest()
        }
        repeat(total / chunk) {
            val bytes = random.nextBytes(chunk)
            sent.update(bytes)
            command.write(bytes)
        }
        assertArrayEquals(sent.digest(), received.await())
        assertTrue("Rekeys: ${server.keysEstablished.get()}", server.keysEstablished.get() >= 32)
        connection.close()
    }

    @Test
    fun theProbeIsAnsweredByTheServer() = runBlocking {
        val server = server(behaviour = scripted(peer = { it.stdin.read() }))
        val connection = connect(server)
        connection.signIn("me", RefusingHandler())
        val command = checkNotNull(connection.run(ATTACH_COMMAND))
        command.probe()
        command.probe()
        assertEquals(2, server.probes.get())
        assertEquals(listOf("exec", "env", "env"), server.channelRequests)
        connection.close()
    }

    private fun assertKeyExchange(factory: BuiltinDHFactories, name: String) = runBlocking {
        val server = server(keyExchanges = listOf(factory))
        val connection = connect(server)
        assertEquals(name, server.negotiatedKex)
        connection.close()
    }

    @Test
    fun theMlKemHybridKeyExchangeIsUsedWhenItIsAllTheServerOffers() =
        assertKeyExchange(BuiltinDHFactories.mlkem768x25519, "mlkem768x25519-sha256")

    @Test
    fun theSntrupHybridKeyExchangeIsUsedWhenItIsAllTheServerOffers() =
        assertKeyExchange(BuiltinDHFactories.sntrup761x25519, "sntrup761x25519-sha512")

    @Test
    fun aSmallRequestDoesNotWaitForTheAnswerToTheOneBefore() {
        ServerSocket(0, 1, InetAddress.getLoopbackAddress()).use { server ->
            SocketChannel.open().use { channel ->
                channel.connectAtOnce(InetSocketAddress(server.inetAddress, server.localPort))
                assertTrue(channel.isConnected)
                assertTrue(channel.getOption(StandardSocketOptions.TCP_NODELAY))
            }
        }
    }

    @Test
    fun aClosedPortIsRefused() = runBlocking {
        val port = ServerSocket(0).use { it.localPort }
        val result = SshlibClient().connect(Address("127.0.0.1", port), null) { true }
        assertEquals(SshConnectResult.Unreachable(UnreachableKind.Refused), result)
    }

    @Test
    fun socketFailuresAreClassified() {
        val cases =
            mapOf<IOException, UnreachableKind>(
                UnknownHostException("nowhere") to UnreachableKind.Dns,
                ConnectException("Connection refused") to UnreachableKind.Refused,
                ConnectException("Connection timed out") to UnreachableKind.TimeOut,
                SocketTimeoutException("connect timed out") to UnreachableKind.TimeOut,
                NoRouteToHostException("No route to host") to UnreachableKind.NoRoute,
                SocketException("Network is unreachable") to UnreachableKind.Unreachable,
            )
        for ((failure, kind) in cases) assertEquals(failure.message, kind, unreachableKind(failure))
    }

    @Test
    fun onlyAlgorithmsOfTheKnownKeyTypeAreOffered() {
        val all = "ssh-ed25519,ecdsa-sha2-nistp256,ecdsa-sha2-nistp384,rsa-sha2-256,rsa-sha2-512"
        val offered =
            mapOf(
                null to all,
                "ssh-ed25519" to "ssh-ed25519",
                "ecdsa-sha2-nistp256" to "ecdsa-sha2-nistp256",
                "ssh-rsa" to "rsa-sha2-256,rsa-sha2-512",
                "ssh-dss" to "",
            )
        for ((type, algorithms) in offered) assertEquals(algorithms, algorithmsFor(type, all))
    }
}

open class RefusingHandler : SignInHandler {
    override suspend fun publicKey(): ByteArray? = null

    override suspend fun sign(data: ByteArray): ByteArray = error("Nothing to sign with")

    override suspend fun answer(
        name: String,
        instruction: String,
        prompts: List<SignInPrompt>,
    ): List<String>? = error("Asked a question")

    override suspend fun password(): String? = error("Asked for a password")

    override suspend fun banner(text: String) {}
}
