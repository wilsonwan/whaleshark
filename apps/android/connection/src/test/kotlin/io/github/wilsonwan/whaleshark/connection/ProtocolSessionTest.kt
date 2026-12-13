package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.Bye
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hello
import kotlin.coroutines.ContinuationInterceptor
import kotlin.coroutines.CoroutineContext
import kotlin.time.Duration.Companion.minutes
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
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
            val carrier = AttachCarrier(scope, link, link, "Workbench", AttachLimits()) {}
            val session = ProtocolSession(carrier, "Workbench", "1.0")
            carrier.start(ByteArray(0))
            link.server.greet()
            scope.launch { session.read(MutableSharedFlow()) }
            val open = checkNotNull(session.start(DirectoryStore(scope)))
            assertEquals(listOf("dictation"), (server.received.first() as Hello).features)
            assertEquals(offered - "other", open.features)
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
        val carrier = AttachCarrier(scope, link, link, "Workbench", AttachLimits()) {}
        val session = ProtocolSession(carrier, "Workbench", "1.0")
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
}
