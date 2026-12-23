package io.github.wilsonwan.whaleshark.connection

import java.io.Closeable
import java.io.InputStream
import java.io.OutputStream
import java.security.KeyPair
import java.security.PublicKey
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.apache.sshd.common.AttributeRepository
import org.apache.sshd.common.SshConstants
import org.apache.sshd.common.channel.RequestHandler
import org.apache.sshd.common.config.keys.KeyUtils
import org.apache.sshd.common.kex.BuiltinDHFactories
import org.apache.sshd.common.kex.KexProposalOption
import org.apache.sshd.common.keyprovider.KeyPairProvider
import org.apache.sshd.common.session.Session
import org.apache.sshd.common.session.SessionListener
import org.apache.sshd.common.util.buffer.Buffer
import org.apache.sshd.common.util.buffer.ByteArrayBuffer
import org.apache.sshd.core.CoreModuleProperties
import org.apache.sshd.server.Environment
import org.apache.sshd.server.ExitCallback
import org.apache.sshd.server.ServerBuilder
import org.apache.sshd.server.SshServer
import org.apache.sshd.server.auth.AbstractUserAuth
import org.apache.sshd.server.auth.AbstractUserAuthFactory
import org.apache.sshd.server.auth.AsyncAuthException
import org.apache.sshd.server.auth.UserAuthFactory
import org.apache.sshd.server.auth.keyboard.InteractiveChallenge
import org.apache.sshd.server.auth.keyboard.KeyboardInteractiveAuthenticator
import org.apache.sshd.server.auth.keyboard.UserAuthKeyboardInteractiveFactory
import org.apache.sshd.server.auth.password.PasswordAuthenticator
import org.apache.sshd.server.auth.password.UserAuthPasswordFactory
import org.apache.sshd.server.auth.pubkey.PublickeyAuthenticator
import org.apache.sshd.server.auth.pubkey.UserAuthPublicKeyFactory
import org.apache.sshd.server.channel.ChannelSession
import org.apache.sshd.server.channel.ChannelSessionFactory
import org.apache.sshd.server.command.Command
import org.apache.sshd.server.command.CommandFactory
import org.apache.sshd.server.session.ServerSession
import org.junit.Assert.assertEquals

fun ed25519Pair(): KeyPair = KeyUtils.generateKeyPair(KeyPairProvider.SSH_ED25519, 256)

fun ecdsaPair(): KeyPair = KeyUtils.generateKeyPair(KeyPairProvider.ECDSA_SHA2_NISTP256, 256)

fun rsaPair(): KeyPair = KeyUtils.generateKeyPair(KeyPairProvider.SSH_RSA, 3072)

fun sshBlob(key: PublicKey): ByteArray =
    ByteArrayBuffer().apply { putRawPublicKey(key) }.compactData

fun hostKeyOf(pair: KeyPair) = HostKey(KeyUtils.getKeyType(pair.public), sshBlob(pair.public))

data class ServerAuth(
    val none: Boolean = false,
    val publicKeys: List<ByteArray> = emptyList(),
    val takesKey: ((ByteArray) -> Boolean)? = null,
    val keyboard: Keyboard? = null,
    val password: String? = null,
    val banners: List<String> = emptyList(),
    val stallNone: Boolean = false,
    val stallPassword: Boolean = false,
)

data class Keyboard(
    val name: String = "",
    val instruction: String = "",
    val prompts: List<Pair<String, Boolean>>,
    val answers: List<String>,
)

class RemoteCommand(
    val stdin: InputStream,
    val stdout: OutputStream,
    val stderr: OutputStream,
    private val channel: ChannelSession,
) {
    private val exit = LinkedBlockingQueue<Int>()

    val signedInWithKey
        get() = channel.session.getAttribute(BY_KEY) == true

    fun disconnect() {
        channel.session.close(true)
    }

    fun sendEof() {
        val session = channel.session
        val packet = session.createBuffer(SshConstants.SSH_MSG_CHANNEL_EOF)
        packet.putUInt(channel.recipient)
        session.writePacket(packet)
    }

    fun sendStatus(status: Int) {
        val session = channel.session
        val packet = session.createBuffer(SshConstants.SSH_MSG_CHANNEL_REQUEST)
        packet.putUInt(channel.recipient)
        packet.putString("exit-status")
        packet.putBoolean(false)
        packet.putUInt(status.toLong())
        session.writePacket(packet)
    }

    fun exitBySignal() {
        val session = channel.session
        val packet = session.createBuffer(SshConstants.SSH_MSG_CHANNEL_REQUEST)
        packet.putUInt(channel.recipient)
        packet.putString("exit-signal")
        packet.putBoolean(false)
        packet.putString("TERM")
        packet.putBoolean(false)
        packet.putString("")
        packet.putString("")
        session.writePacket(packet)
    }

    fun write(text: String) {
        stdout.write(text.toByteArray())
        stdout.flush()
    }

    fun exit(status: Int) {
        exit.put(status)
    }

    fun awaitExit(): Int = exit.take()
}

private val BY_KEY = AttributeRepository.AttributeKey<Boolean>()

typealias CommandBehaviour = (RemoteCommand) -> Int

fun copyFlushing(from: InputStream, to: OutputStream) {
    val buffer = ByteArray(32 * 1024)
    while (true) {
        val read = from.read(buffer)
        if (read < 0) return
        to.write(buffer, 0, read)
        to.flush()
    }
}

fun echoInput(command: RemoteCommand) = copyFlushing(command.stdin, command.stdout)

val echo: CommandBehaviour = { command ->
    echoInput(command)
    0
}

fun scripted(
    before: ByteArray = ByteArray(0),
    line: String? = "WHALESHARK-ATTACH 1 ok",
    stderr: ByteArray = ByteArray(0),
    exit: Int = 0,
    peer: ((RemoteCommand) -> Unit)? = null,
): CommandBehaviour = { command ->
    command.stdout.write(before)
    if (line != null) command.stdout.write("$line\n".toByteArray())
    command.stdout.flush()
    command.stderr.write(stderr)
    command.stderr.flush()
    peer?.invoke(command)
    exit
}

class TestSshServer(
    val hostKeys: List<KeyPair> = listOf(ed25519Pair()),
    val auth: ServerAuth = ServerAuth(none = true),
    keyExchanges: List<BuiltinDHFactories>? = null,
    rekeyBytes: Long? = null,
    @Volatile var behaviour: CommandBehaviour? = scripted(),
    @Volatile var setup: CommandBehaviour? = null,
    @Volatile var pair: CommandBehaviour? = null,
) : Closeable {
    private val server = SshServer.setUpDefaultServer()
    private val unexpectedCommands = CopyOnWriteArrayList<String>()
    private val openSessions = Counter()

    val authCalls = AtomicInteger()
    val users = CopyOnWriteArraySet<String>()
    val keyboardAnswers = CopyOnWriteArrayList<List<String>>()
    val channelRequests: MutableList<String> = Collections.synchronizedList(mutableListOf())
    val probes = Counter()
    val keysEstablished = AtomicInteger()
    val sessionsOpened = AtomicInteger()
    val remoteCommands = LinkedBlockingQueue<RemoteCommand>()

    @Volatile var negotiatedKex: String? = null

    val hostKey: HostKey
        get() = hostKeyOf(hostKeys.first())

    val port: Int
        get() = server.port

    val address: Address
        get() = Address("127.0.0.1", port)

    init {
        server.host = "127.0.0.1"
        server.port = 0
        server.keyPairProvider = KeyPairProvider.wrap(hostKeys)
        if (keyExchanges != null) {
            server.keyExchangeFactories = keyExchanges.map { ServerBuilder.DH2KEX.apply(it) }
        }
        if (rekeyBytes != null) CoreModuleProperties.REKEY_BYTES_LIMIT.set(server, rekeyBytes)
        server.userAuthFactories = authFactories()
        server.publickeyAuthenticator = PublickeyAuthenticator { user, key, session ->
            users.add(user)
            authCalls.incrementAndGet()
            val blob = sshBlob(key)
            val taken =
                auth.publicKeys.any { it.contentEquals(blob) } ||
                    auth.takesKey?.invoke(blob) == true
            session.setAttribute(BY_KEY, taken)
            taken
        }
        server.passwordAuthenticator = PasswordAuthenticator { user, password, _ ->
            users.add(user)
            authCalls.incrementAndGet()
            if (auth.stallPassword) throw AsyncAuthException()
            password == auth.password
        }
        server.keyboardInteractiveAuthenticator = keyboardAuthenticator()
        server.channelFactories = listOf(RecordingSessions())
        server.commandFactory = CommandFactory { _, text ->
            val handler =
                when (text) {
                    ATTACH_COMMAND -> behaviour
                    "sh -s" -> setup
                    "pair" -> pair
                    else -> null
                }
            if (handler == null) unexpectedCommands.add(text)
            BehaviourCommand(handler ?: { _ -> 127 })
        }
        server.addSessionListener(Sessions())
        server.start()
    }

    fun handOver(): CommandBehaviour = { command ->
        remoteCommands.put(command)
        command.awaitExit()
    }

    fun nextRemoteCommand(): RemoteCommand =
        remoteCommands.poll(WAIT_SECONDS, TimeUnit.SECONDS) ?: error("No command was started")

    fun openSessionCount() = openSessions.get()

    fun cutConnections() = server.activeSessions.forEach { it.close(true) }

    fun awaitNoSessions() {
        openSessions.await("MINA to see every session closed") { it == 0 }
    }

    fun awaitProbes(count: Int) {
        probes.await("MINA to see $count probes") { it >= count }
    }

    override fun close() {
        server.stop(true)
        assertEquals(
            "Unexpected commands",
            emptyList<String>(),
            unexpectedCommands,
        )
    }

    private fun authFactories(): List<UserAuthFactory> {
        val factories = mutableListOf<UserAuthFactory>(NoneFactory())
        val takesKeys = auth.publicKeys.isNotEmpty() || auth.takesKey != null
        if (takesKeys || (auth.keyboard == null && auth.password == null)) {
            factories.add(UserAuthPublicKeyFactory.INSTANCE)
        }
        if (auth.keyboard != null) factories.add(UserAuthKeyboardInteractiveFactory.INSTANCE)
        if (auth.password != null || auth.stallPassword) {
            factories.add(UserAuthPasswordFactory.INSTANCE)
        }
        return factories
    }

    private fun keyboardAuthenticator() =
        object : KeyboardInteractiveAuthenticator {
            override fun generateChallenge(
                session: ServerSession,
                username: String,
                lang: String,
                subMethods: String,
            ): InteractiveChallenge {
                authCalls.incrementAndGet()
                users.add(username)
                val keyboard = checkNotNull(auth.keyboard)
                return InteractiveChallenge().apply {
                    interactionName = keyboard.name
                    interactionInstruction = keyboard.instruction
                    for ((text, echo) in keyboard.prompts) addPrompt(text, echo)
                }
            }

            override fun authenticate(
                session: ServerSession,
                username: String,
                responses: List<String>,
            ): Boolean {
                keyboardAnswers.add(responses)
                return responses == auth.keyboard?.answers
            }
        }

    private inner class NoneFactory : AbstractUserAuthFactory("none") {
        override fun createUserAuth(session: ServerSession) =
            object : AbstractUserAuth("none") {
                override fun doAuth(buffer: Buffer, init: Boolean): Boolean? {
                    authCalls.incrementAndGet()
                    users.add(username)
                    for (text in auth.banners) {
                        val banner = session.createBuffer(SshConstants.SSH_MSG_USERAUTH_BANNER)
                        banner.putString(text)
                        banner.putString("en")
                        session.writePacket(banner)
                    }
                    return if (auth.stallNone) null else auth.none
                }
            }
    }

    private inner class RecordingSessions : ChannelSessionFactory() {
        override fun createChannel(session: Session) =
            object : ChannelSession(emptyList()) {
                override fun handleInternalRequest(
                    requestType: String,
                    wantReply: Boolean,
                    buffer: Buffer,
                ): RequestHandler.Result {
                    channelRequests.add(requestType)
                    if (requestType == "env") probes.add(1)
                    return super.handleInternalRequest(requestType, wantReply, buffer)
                }
            }
    }

    private inner class Sessions : SessionListener {
        override fun sessionCreated(session: Session) {
            sessionsOpened.incrementAndGet()
            openSessions.add(1)
        }

        override fun sessionEvent(session: Session, event: SessionListener.Event) {
            if (event == SessionListener.Event.KeyEstablished) {
                keysEstablished.incrementAndGet()
                negotiatedKex = session.getNegotiatedKexParameter(KexProposalOption.ALGORITHMS)
            }
        }

        override fun sessionClosed(session: Session) {
            openSessions.add(-1)
        }
    }
}

private class BehaviourCommand(private val behaviour: CommandBehaviour) : Command {
    private lateinit var stdin: InputStream
    private lateinit var stdout: OutputStream
    private lateinit var stderr: OutputStream
    private lateinit var exit: ExitCallback
    private var thread: Thread? = null
    private val ended = CountDownLatch(1)

    override fun setInputStream(input: InputStream) {
        stdin = input
    }

    override fun setOutputStream(output: OutputStream) {
        stdout = output
    }

    override fun setErrorStream(error: OutputStream) {
        stderr = error
    }

    override fun setExitCallback(callback: ExitCallback) {
        exit = callback
    }

    override fun start(channel: ChannelSession, env: Environment) {
        thread =
            Thread(
                    {
                        val status =
                            try {
                                behaviour(RemoteCommand(stdin, stdout, stderr, channel))
                            } catch (_: Exception) {
                                -1
                            }
                        ended.countDown()
                        if (status >= 0) exit.onExit(status)
                    },
                    "test-command",
                )
                .apply { start() }
    }

    override fun destroy(channel: ChannelSession) {
        thread?.interrupt()
        quietly { stdin.close() }
        quietly { stdout.close() }
        quietly { stderr.close() }
        ended.await(WAIT_SECONDS, TimeUnit.SECONDS)
    }
}

fun quietly(block: () -> Unit) {
    try {
        block()
    } catch (_: Exception) {
        return
    }
}
