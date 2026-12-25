package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.Bye
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.dictationAudio
import kotlin.coroutines.ContinuationInterceptor
import kotlin.coroutines.CoroutineContext
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Test

class ProtocolSessionTest {
    @Test
    fun thePhoneAdvertisesDictationAndUsesOnlySharedFeatures() = runTest {
        for (offered in listOf(listOf("other"), listOf("dictation", "other"))) {
            val server = ScriptedServer()
            server.greeting = (server.greeting as Hello).copy(features = offered)
            val link = FakeSshLink(server)
            val scope = backgroundScope
            val carrier = AttachCarrier(scope, link, link, { "Workbench" }, AttachLimits()) {}
            val session = ProtocolSession(carrier, { "Workbench" }, "1.0")
            carrier.start(ByteArray(0))
            link.server.greet()
            scope.launch { session.read(MutableSharedFlow()) }
            val open = checkNotNull(session.start(DirectoryStore(scope)))
            assertEquals(
                listOf(
                    "dictation",
                    "dictation-engines",
                    "read-aloud",
                    "favorites",
                    "grown-items",
                    "phones",
                    "phone-names",
                    "other-computers",
                    "project-icons",
                    "session-links",
                    "image-read",
                    "session-ports",
                    "portForwardStreams",
                    "schedule-checks",
                    "automation-notifications",
                    "guests",
                    "guest-notices",
                    "guest-loans",
                    "change-notices",
                    "conversation-search",
                    "dictation-recommend",
                    "say-instead",
                    "side-chats",
                    "file-names",
                    "go-on",
                    "sessions-go-on",
                    "going-back",
                    "keep-runs",
                    "agent-fields",
                    "github-sign-in",
                    "github-tool",
                    "new-folder",
                    "github-repositories",
                    "shared-projects",
                    "project-places",
                    "project-choices",
                    "saved-settings",
                    "hub",
                    "hub-mcp",
                    "hub-reach",
                    "record",
                    "queue-edits",
                    "terminal-read",
                    "queue-actions",
                    "devices",
                    "device-input",
                    "device-use",
                    "builds",
                    "build-files",
                    "device-start",
                    "device-make",
                    "device-phones",
                    "device-pair",
                    "message-keys",
                    "skills",
                ),
                (server.received.first() as Hello).features,
            )
            assertEquals(offered - "other", open.features)
        }
    }

    @Test
    fun blockedWriterDropsQueuedAudioWhenItsCallEnds() = runTest {
        for (disconnect in listOf(false, true)) {
            val server = ScriptedServer()
            val link = FakeSshLink(server)
            val gate = CompletableDeferred<Unit>()
            var blocked = false
            val command =
                object : SshCommand by link {
                    override suspend fun write(bytes: ByteArray) {
                        if (blocked) gate.await()
                        link.write(bytes)
                    }
                }
            val carrier =
                AttachCarrier(backgroundScope, link, command, { "desk" }, AttachLimits()) {}
            val session = ProtocolSession(carrier, { "desk" }, "1")
            carrier.start(ByteArray(0))
            link.server.greet()
            backgroundScope.launch { session.read(MutableSharedFlow()) }
            assertNotNull(session.start(DirectoryStore(backgroundScope)))
            blocked = true
            val empty = JsonObject(emptyMap())
            backgroundScope.launch {
                try {
                    session.call("ping", empty)
                } catch (_: ConnectionEndedException) {
                    return@launch
                }
            }
            testScheduler.runCurrent()
            val audio =
                List(10) { seq ->
                    backgroundScope.launch {
                        val call = dictationAudio("d", seq.toLong(), "AAA=")
                        try {
                            session.call(call.method.name, call.params)
                        } catch (_: ConnectionEndedException) {
                            return@launch
                        }
                    }
                }
            testScheduler.runCurrent()
            assertEquals(listOf("directory.subscribe"), server.requests.map { it.method })
            if (disconnect) session.end(SessionEnd.Ended("gone")) else audio.forEach { it.cancel() }
            testScheduler.runCurrent()
            gate.complete(Unit)
            testScheduler.runCurrent()
            assertEquals(listOf("directory.subscribe", "ping"), server.requests.map { it.method })
            carrier.close()
        }
    }

    private class HeldDispatcher(private val target: CoroutineDispatcher) : CoroutineDispatcher() {
        private val waiting = ArrayDeque<Pair<CoroutineContext, Runnable>>()
        private var held = false

        override fun dispatch(context: CoroutineContext, block: Runnable) {
            if (held) waiting.add(context to block) else target.dispatch(context, block)
        }

        fun hold() {
            held = true
        }

        fun release() {
            held = false
            while (waiting.isNotEmpty()) {
                val (context, block) = waiting.removeFirst()
                target.dispatch(context, block)
            }
        }
    }

    @Test
    fun aByeTakenButNotYetReadWhenTheCommandEndsIsStillTheReason() = runTest {
        val scope = backgroundScope
        val dispatcher = scope.coroutineContext[ContinuationInterceptor] as CoroutineDispatcher
        val reading = HeldDispatcher(dispatcher)
        val link = FakeSshLink(ScriptedServer())
        val carrier = AttachCarrier(scope, link, link, { "Workbench" }, AttachLimits()) {}
        val session = ProtocolSession(carrier, { "Workbench" }, "1.0")
        carrier.start(ByteArray(0))
        link.server.greet()
        scope.launch(reading) { session.read(MutableSharedFlow<Event>()) }
        scope.launch { session.watchCarrier() }
        assertNotNull(session.start(DirectoryStore(scope)))

        reading.hold()
        link.server.send(Bye("stopping", "The server is stopping"))
        link.stdout.close()
        link.stderr.close()
        carrier.awaitEnd()
        val end = scope.async { session.awaitEnd() }
        delay(1.minutes)
        assertFalse(end.isCompleted)
        reading.release()
        assertEquals("The server is stopping", end.await().message)
    }

    @Test
    fun endedSessionRefusesBeforeQueueingCall() = runTest {
        val server = ScriptedServer()
        val link = FakeSshLink(server)
        val carrier = AttachCarrier(backgroundScope, link, link, { "desk" }, AttachLimits()) {}
        val session = ProtocolSession(carrier, { "desk" }, "1")
        carrier.start(ByteArray(0))
        link.server.greet()
        backgroundScope.launch { session.read(MutableSharedFlow()) }
        assertNotNull(session.start(DirectoryStore(backgroundScope)))
        session.end(SessionEnd.Ended("Ended"))
        val before = server.received.size
        val failure = runCatching { session.call("ping", JsonObject(emptyMap())) }.exceptionOrNull()
        assertEquals(NotConnectedException::class.java, failure?.javaClass)
        assertEquals(before, server.received.size)
    }
}
