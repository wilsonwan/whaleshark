package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.PortStream
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NoRouteToHostException
import java.net.StandardSocketOptions
import java.net.UnknownHostException
import java.nio.ByteBuffer
import java.nio.channels.SocketChannel
import java.util.Locale
import java.util.concurrent.CompletableFuture
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.future.await
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import org.connectbot.sshlib.AuthHandler
import org.connectbot.sshlib.AuthPublicKey
import org.connectbot.sshlib.AuthResult
import org.connectbot.sshlib.ConnectResult
import org.connectbot.sshlib.HostKeyVerifier
import org.connectbot.sshlib.KeyboardInteractiveCallback
import org.connectbot.sshlib.PublicKey
import org.connectbot.sshlib.SessionExit
import org.connectbot.sshlib.SshClient as LibraryClient
import org.connectbot.sshlib.SshClientConfig
import org.connectbot.sshlib.SshSession
import org.connectbot.sshlib.transport.Transport
import org.connectbot.sshlib.transport.TransportException
import org.connectbot.sshlib.transport.TransportFactory

private const val READ_BUFFER_BYTES = 64 * 1024
/** How sshlib's message about this one kind of mismatch starts. */
private const val NO_HOST_KEY_ALGORITHM = "No matching host key algorithm"
private const val PROBE_NAME = "WHALESHARK_KEEPALIVE"

class SshlibClient internal constructor(private val open: suspend (address: Address) -> SshSocket) :
    SshClient {
    init {
        Ed25519Verification.install()
    }

    constructor() : this(SocketTransport::open)

    override suspend fun connect(
        address: Address,
        hostKeyType: String?,
        trusts: (HostKey) -> Boolean,
    ): SshConnectResult {
        lateinit var transport: SshSocket
        val config = SshClientConfig {
            transportFactory = TransportFactory { open(address).also { transport = it } }
            hostKeyVerifier =
                object : HostKeyVerifier {
                    override suspend fun verify(key: PublicKey): Boolean =
                        try {
                            trusts(HostKey(key.type, key.encoded))
                        } catch (_: IllegalArgumentException) {
                            false
                        }
                }
            hostKeyAlgorithms = algorithmsFor(hostKeyType, hostKeyAlgorithms)
            handshakeTimeoutMs = 0
            keepAliveIntervalMs = 0
            autoDisconnectOnLastChannelClose = false
        }
        val client = LibraryClient(config)
        return when (val result = client.connect()) {
            ConnectResult.Success -> SshConnectResult.Connected(SshlibConnection(client, transport))
            is ConnectResult.HostKeyRejected -> SshConnectResult.HostKeyRefused
            is ConnectResult.AlgorithmMismatch ->
                if (hostKeyType != null && result.message.startsWith(NO_HOST_KEY_ALGORITHM)) {
                    SshConnectResult.NoHostKeyOfType
                } else {
                    SshConnectResult.NoCommonAlgorithm
                }
            is ConnectResult.TransportError ->
                (result.cause as? SocketNotOpened)?.let { SshConnectResult.Unreachable(it.kind) }
                    ?: SshConnectResult.Failed
            is ConnectResult.ProtocolError -> SshConnectResult.Failed
        }
    }
}

internal fun algorithmsFor(hostKeyType: String?, algorithms: String): String {
    if (hostKeyType == null) return algorithms
    return algorithms.split(',').filter { keyTypeOf(it) == hostKeyType }.joinToString(",")
}

private fun keyTypeOf(algorithm: String) =
    if (algorithm.startsWith("rsa-sha2-")) "ssh-rsa" else algorithm

internal fun unreachableKind(failure: IOException): UnreachableKind =
    when (failure) {
        is UnknownHostException -> UnreachableKind.Dns
        is NoRouteToHostException -> UnreachableKind.Unreachable
        is InterruptedIOException -> UnreachableKind.TimeOut
        is ConnectException ->
            if (failure.message.orEmpty().lowercase(Locale.ROOT).contains("timed out")) {
                UnreachableKind.TimeOut
            } else {
                UnreachableKind.Refused
            }
        else -> UnreachableKind.Unreachable
    }

/** By default, TCP holds a small write back until the one before it is acknowledged. */
internal fun SocketChannel.connectAtOnce(address: InetSocketAddress) {
    setOption(StandardSocketOptions.TCP_NODELAY, true)
    connect(address)
}

internal class SocketNotOpened(val kind: UnreachableKind) : Exception(kind.name)

/** Null when something accepts a TCP connection at [address], which is closed again at once. */
internal suspend fun knockAt(address: Address): UnreachableKind? =
    try {
        SocketTransport.open(address).close()
        null
    } catch (e: SocketNotOpened) {
        e.kind
    }

/** What SSH runs over. */
internal interface SshSocket : Transport {
    val end: ConnectionEnd

    fun abort()

    override suspend fun close() = abort()
}

/** SSH inside a stream that another connection carries. */
internal class StreamSocket(private val stream: PortStream) : SshSocket {
    override val end = ConnectionEnd()
    private var inbound = ByteBuffer.allocate(0)
    @Volatile private var closed = false

    override val isConnected
        get() = !closed

    override suspend fun read(count: Int): ByteArray {
        val bytes = ByteArray(count)
        var filled = 0
        while (filled < count) {
            if (!inbound.hasRemaining()) {
                val next = failing { stream.read() }
                inbound =
                    ByteBuffer.wrap(
                        next ?: throw TransportException("The server closed the connection")
                    )
            }
            val taken = minOf(inbound.remaining(), count - filled)
            inbound.get(bytes, filled, taken)
            filled += taken
        }
        return bytes
    }

    override suspend fun write(data: ByteArray) = failing { stream.write(data) }

    private inline fun <T> failing(act: () -> T): T =
        try {
            act()
        } catch (e: IOException) {
            throw TransportException("The connection failed", e)
        }

    override fun abort() {
        closed = true
        try {
            stream.close()
        } finally {
            end.reach()
        }
    }
}

private class SocketTransport(private val channel: SocketChannel) : SshSocket {
    private val inbound = ByteBuffer.allocate(READ_BUFFER_BYTES).flip()
    override val end = ConnectionEnd()

    override val isConnected: Boolean
        get() = channel.isOpen && channel.isConnected

    override suspend fun read(count: Int): ByteArray =
        withContext(Dispatchers.IO) {
            val bytes = ByteArray(count)
            var filled = 0
            while (filled < count) {
                if (!inbound.hasRemaining()) {
                    inbound.clear()
                    val read =
                        try {
                            channel.read(inbound)
                        } catch (e: IOException) {
                            throw TransportException("The connection failed", e)
                        } finally {
                            inbound.flip()
                        }
                    if (read < 0) throw TransportException("The server closed the connection")
                }
                val taken = minOf(inbound.remaining(), count - filled)
                inbound.get(bytes, filled, taken)
                filled += taken
            }
            bytes
        }

    override suspend fun write(data: ByteArray) {
        withContext(Dispatchers.IO) {
            val buffer = ByteBuffer.wrap(data)
            try {
                while (buffer.hasRemaining()) channel.write(buffer)
            } catch (e: IOException) {
                throw TransportException("The connection failed", e)
            }
        }
    }

    override fun abort() {
        try {
            channel.close()
        } finally {
            end.reach()
        }
    }

    companion object {
        suspend fun open(address: Address): SocketTransport {
            val hosts =
                try {
                    CompletableFuture.supplyAsync(
                            { InetAddress.getAllByName(address.host) },
                            Dispatchers.IO.asExecutor(),
                        )
                        .await()
                } catch (e: UnknownHostException) {
                    throw SocketNotOpened(unreachableKind(e))
                }
            var failure: IOException = UnknownHostException(address.host)
            for (host in hosts) {
                var opened: SocketChannel? = null
                try {
                    runInterruptible(Dispatchers.IO) {
                        SocketChannel.open().also {
                            opened = it
                            it.connectAtOnce(InetSocketAddress(host, address.port))
                        }
                    }
                    return SocketTransport(checkNotNull(opened))
                } catch (e: IOException) {
                    opened?.close()
                    currentCoroutineContext().ensureActive()
                    failure = e
                } catch (e: Throwable) {
                    opened?.close()
                    throw e
                }
            }
            throw SocketNotOpened(unreachableKind(failure))
        }
    }
}

private class SshlibConnection(
    private val client: LibraryClient,
    private val transport: SshSocket,
) : SshConnection {
    override fun abort() = transport.abort()

    override suspend fun signIn(user: String, handler: SignInHandler): SignInResult {
        val callbacks = Callbacks(handler)
        var result = client.authenticate(user, callbacks)
        currentCoroutineContext().ensureActive()
        // sshlib never tries a password after a keyboard-interactive challenge.
        if (
            result is AuthResult.Failure &&
                "password" in result.allowedMethods &&
                !callbacks.askedForPassword
        ) {
            val password =
                try {
                    handler.password()
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    return SignInResult.Failed(e)
                }
            if (password != null) result = client.authenticatePassword(user, password)
            currentCoroutineContext().ensureActive()
        }
        return when (result) {
            AuthResult.Success -> SignInResult.Success
            is AuthResult.Failure -> SignInResult.Rejected
            is AuthResult.Error -> SignInResult.Failed(result.cause)
        }
    }

    override suspend fun run(command: String): SshCommand? = transport.end.cuts { open(command) }

    private suspend fun open(command: String): SshCommand? {
        val session = client.openSession() ?: return null
        val started =
            try {
                currentCoroutineContext().ensureActive()
                session.requestExec(command)
            } catch (e: Throwable) {
                session.close()
                throw e
            }
        if (!started) {
            session.close()
            return null
        }
        return SshlibCommand(session, client, transport.end)
    }

    override suspend fun close() {
        client.disconnect()
    }
}

private class Callbacks(private val handler: SignInHandler) : AuthHandler {
    var askedForPassword = false
        private set

    override suspend fun onPublicKeysNeeded(): List<AuthPublicKey> {
        val blob = handler.publicKey() ?: return emptyList()
        return listOf(AuthPublicKey(blobType(blob), blob))
    }

    override suspend fun onSignatureRequest(key: AuthPublicKey, dataToSign: ByteArray) =
        handler.sign(dataToSign)

    override suspend fun onKeyboardInteractivePrompt(
        name: String,
        instruction: String,
        prompts: List<KeyboardInteractiveCallback.Prompt>,
    ): List<String>? =
        handler.answer(name, instruction, prompts.map { SignInPrompt(it.text, it.echo) })

    override suspend fun onPasswordNeeded(): String? {
        askedForPassword = true
        return handler.password()
    }

    override suspend fun onBanner(message: String) {
        handler.banner(message)
    }
}

private fun blobType(blob: ByteArray): String {
    val buffer = ByteBuffer.wrap(blob)
    val length = buffer.int
    return String(blob, Int.SIZE_BYTES, length, Charsets.US_ASCII)
}

private class SshlibCommand(
    private val session: SshSession,
    private val client: LibraryClient,
    private val end: ConnectionEnd,
) : SshCommand {
    override val stdout: ReceiveChannel<ByteArray> = session.stdout
    override val stderr: ReceiveChannel<ByteArray> = session.stderr

    override suspend fun write(bytes: ByteArray) {
        end.cuts { session.write(bytes) }
    }

    override suspend fun finishInput() = end.cuts { session.sendEof() }

    override suspend fun awaitClose() {
        // sshlib 0.6.16 ends both streams at EOF. It exposes CLOSE only through isOpen,
        // and on disconnect closes the transport before marking the channels closed.
        while (session.isOpen) delay(10)
        if (!client.isAuthenticated) throw IOException()
    }

    override fun release() = session.close()

    override suspend fun probe() {
        try {
            end.cuts { session.requestEnv(PROBE_NAME, "1") }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return
        }
    }

    override suspend fun exitStatus(): Int? =
        (session.exitInfo.await() as? SessionExit.Status)?.code?.toInt()
}
