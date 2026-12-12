package io.github.wilsonwan.whaleshark.connection

import java.io.Closeable
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.KeyPair
import java.security.PublicKey
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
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

/** What the server accepts. With nothing set, it offers only a public key that matches nothing. */
data class ServerAuth(
    val none: Boolean = false,
    val publicKeys: List<ByteArray> = emptyList(),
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

/** The command's three streams; the behaviour that got it returns the exit status. */
class RemoteCommand(val stdin: InputStream, val stdout: OutputStream, val stderr: OutputStream) {
    private val exit = LinkedBlockingQueue<Int>()

    fun write(text: String) {
        stdout.write(text.toByteArray())
        stdout.flush()
    }

    fun exit(status: Int) {
        exit.put(status)
    }

    fun awaitExit(): Int = exit.take()
}

typealias CommandBehaviour = (RemoteCommand) -> Int

private fun copy(from: InputStream, to: OutputStream) {
    val buffer = ByteArray(32 * 1024)
    while (true) {
        val read = from.read(buffer)
        if (read < 0) return
        to.write(buffer, 0, read)
        to.flush()
    }
}

/** Sends back what it reads until its input ends. */
fun echoInput(command: RemoteCommand) = copy(command.stdin, command.stdout)

val echo: CommandBehaviour = { command ->
    echoInput(command)
    0
}

/**
 * Prints [before], [line] with its line feed when set, and [stderr], then runs [peer] when set and
 * exits with [exit].
 */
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

/**
 * Apache MINA SSHD in this JVM on a free loopback port, with host keys the test made. Every command
 * other than [ATTACH_COMMAND] is recorded and fails the test at [close].
 */
class TestSshServer(
    val hostKeys: List<KeyPair> = listOf(ed25519Pair()),
    val auth: ServerAuth = ServerAuth(none = true),
    keyExchanges: List<BuiltinDHFactories>? = null,
    rekeyBytes: Long? = null,
    @Volatile var behaviour: CommandBehaviour = scripted(),
) : Closeable {
    private val server = SshServer.setUpDefaultServer()
    private val unexpectedCommands = CopyOnWriteArrayList<String>()
    private val openSessions = Counter()

    val authCalls = AtomicInteger()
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
        server.publickeyAuthenticator = PublickeyAuthenticator { _, key, _ ->
            authCalls.incrementAndGet()
            auth.publicKeys.any { it.contentEquals(sshBlob(key)) }
        }
        server.passwordAuthenticator = PasswordAuthenticator { _, password, _ ->
            authCalls.incrementAndGet()
            if (auth.stallPassword) throw AsyncAuthException()
            password == auth.password
        }
        server.keyboardInteractiveAuthenticator = keyboardAuthenticator()
        server.channelFactories = listOf(RecordingSessions())
        server.commandFactory = CommandFactory { _, text ->
            if (text != ATTACH_COMMAND) unexpectedCommands.add(text)
            BehaviourCommand(if (text == ATTACH_COMMAND) behaviour else { _ -> 127 })
        }
        server.addSessionListener(Sessions())
        server.start()
    }

    /** Hands each command to the test through [remoteCommands]; it ends when the test exits it. */
    fun handOver(): CommandBehaviour = { command ->
        remoteCommands.put(command)
        command.awaitExit()
    }

    fun nextRemoteCommand(): RemoteCommand =
        remoteCommands.poll(30, TimeUnit.SECONDS) ?: error("No command was started")

    fun openSessionCount() = openSessions.get()

    /** Cuts every connection without a word. */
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
            "Commands other than the attach command",
            emptyList<String>(),
            unexpectedCommands,
        )
    }

    private fun authFactories(): List<UserAuthFactory> {
        val factories = mutableListOf<UserAuthFactory>(NoneFactory())
        if (auth.publicKeys.isNotEmpty() || (auth.keyboard == null && auth.password == null)) {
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

    /** Sends the configured banners, then accepts or refuses "none", or never answers. */
    private inner class NoneFactory : AbstractUserAuthFactory("none") {
        override fun createUserAuth(session: ServerSession) =
            object : AbstractUserAuth("none") {
                override fun doAuth(buffer: Buffer, init: Boolean): Boolean? {
                    authCalls.incrementAndGet()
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

/**
 * Runs a behaviour on its own thread; destroying the channel interrupts it and closes its streams.
 */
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
                                behaviour(RemoteCommand(stdin, stdout, stderr))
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
        ended.await(30, TimeUnit.SECONDS)
    }
}

/** Runs [ATTACH_COMMAND] under `/bin/sh -c` with only `HOME` and, when set, `XDG_DATA_HOME`. */
fun realCommand(
    home: File,
    xdgDataHome: String? = null,
    workFolder: File = home,
): CommandBehaviour = { command ->
    val builder = ProcessBuilder("/bin/sh", "-c", ATTACH_COMMAND).directory(workFolder)
    builder.environment().clear()
    builder.environment()["HOME"] = home.path
    if (xdgDataHome != null) builder.environment()["XDG_DATA_HOME"] = xdgDataHome
    val process = builder.start()
    try {
        val input =
            Thread(
                    {
                        quietly {
                            process.outputStream.use { copy(command.stdin, it) }
                        }
                    },
                    "test-real-stdin",
                )
                .apply { start() }
        val errors =
            Thread(
                    {
                        quietly { copy(process.errorStream, command.stderr) }
                    },
                    "test-real-stderr",
                )
                .apply { start() }
        copy(process.inputStream, command.stdout)
        errors.join()
        val status = process.waitFor()
        input.interrupt()
        status
    } finally {
        process.destroyForcibly()
    }
}

private fun quietly(block: () -> Unit) {
    try {
        block()
    } catch (_: Exception) {
        return
    }
}
