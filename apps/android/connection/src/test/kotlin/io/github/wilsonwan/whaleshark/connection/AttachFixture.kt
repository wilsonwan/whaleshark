package io.github.wilsonwan.whaleshark.connection

import java.io.ByteArrayOutputStream
import java.io.Closeable
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.rules.TemporaryFolder

class RecordingLog : ConnectionLog {
    private val lines = CopyOnWriteArrayList<String>()

    override fun line(text: String) {
        lines.add(text)
    }

    fun lines(): List<String> = lines.toList()

    fun text(): String = lines.joinToString("\n")
}

/** Records what it is asked. Each callback fails the test unless the test sets it. */
class ScriptedPrompts : PersonPrompts {
    val hostKeyQuestions = CopyOnWriteArrayList<HostKeyQuestion>()
    val questions = CopyOnWriteArrayList<SignInQuestion>()
    val notices = CopyOnWriteArrayList<SignInNotice>()

    @Volatile var onHostKey: suspend (HostKeyQuestion) -> Boolean = { unexpected("host key") }
    @Volatile var onQuestion: suspend (SignInQuestion) -> String? = { unexpected("question") }
    @Volatile var onNotice: (SignInNotice) -> Unit = { unexpected("notice") }

    private fun unexpected(what: String): Nothing = throw AssertionError("Unexpected $what prompt")

    override suspend fun trustHostKey(question: HostKeyQuestion): Boolean {
        hostKeyQuestions.add(question)
        return onHostKey(question)
    }

    override suspend fun answer(question: SignInQuestion): String? {
        questions.add(question)
        return onQuestion(question)
    }

    override fun notice(notice: SignInNotice) {
        notices.add(notice)
        onNotice(notice)
    }

    fun askedNothing() {
        assertEquals(emptyList<Any>(), hostKeyQuestions + questions + notices)
    }
}

/** Everything one phone keeps and one machine entry, with a scope for its carriers. */
class AttachFixture(temporary: TemporaryFolder) : Closeable {
    val log = RecordingLog()
    val prompts = ScriptedPrompts()
    val keysFolder = temporary.newFolder("keys")
    val keys = PhoneKeys(keysFolder, SoftwareSealer(), "Pixel 9")
    val knownHosts = KnownHosts(temporary.newFolder("hosts"))
    val scopeJob: Job = SupervisorJob()
    val scope = CoroutineScope(scopeJob + Dispatchers.Default)

    fun entry(address: Address) = MachineEntry("machine-1", "Workbench", "me", listOf(address))

    fun attacher(limits: AttachLimits = AttachLimits(), client: SshClient = SshlibClient()) =
        Attacher(scope, client, keys, knownHosts, prompts, log, APP_VERSION, limits)

    /** Waits are as short as they can be. */
    fun parts(limits: AttachLimits = AttachLimits()) =
        ConnectionParts(
            SshlibClient(),
            keys,
            knownHosts,
            prompts,
            { false },
            log,
            APP_VERSION,
            limits,
            random = { 1.0 },
        )

    fun pin(server: TestSshServer) {
        knownHosts.trust("machine-1", server.address, server.hostKey)
    }

    suspend fun attach(
        address: Address,
        person: Boolean = false,
        limits: AttachLimits = AttachLimits(),
    ): AttachResult = attacher(limits).attachTo(entry(address), address, person)

    suspend fun carrier(
        address: Address,
        person: Boolean = false,
        limits: AttachLimits = AttachLimits(),
    ): AttachCarrier {
        val result = attach(address, person, limits)
        return (result as? AttachResult.Attached)?.carrier ?: error("Not attached: $result")
    }

    /** Nothing launched for a carrier or an attempt is left. */
    fun awaitNothingRunning() {
        runBlocking {
            withTimeout(WAIT_SECONDS.seconds) { scopeJob.children.forEach { it.join() } }
        }
        ClientThreads.awaitNone()
    }

    override fun close() {
        scope.cancel()
    }

    companion object {
        const val APP_VERSION = "9.8.7"
    }
}

/** Reads from [channel] until [count] bytes came, and fails when it closes first. */
suspend fun readBytes(channel: ReceiveChannel<ByteArray>, count: Int): ByteArray {
    val read = ByteArrayOutputStream()
    withTimeout(WAIT_SECONDS.seconds) { while (read.size() < count) read.write(channel.receive()) }
    return read.toByteArray()
}
