package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.watch.NoticeDelivery
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowLog

internal fun notice(id: String, cause: String = "finished", session: String = "s") =
    buildJsonObject {
        put("id", id)
        put("session", session)
        put("cause", cause)
        put("at", id.toLong())
        if (cause == "needs-you")
            putJsonObject("request") {
                put("id", "r")
                put("kind", "question")
            }
        else put("request", JsonNull)
    }

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class NoticeFeedTest {
    private val method = "notifications.subscribe"

    @Test
    fun orderReconnectAndLateReply() = runTest {
        val fake = FakeMachine(backgroundScope)
        val seen = mutableListOf<Pair<String, NoticeDelivery>>()
        lateinit var feed: NoticeFeed
        feed =
            NoticeFeed(backgroundScope, fake, { feed.drain(fake.directory.snapshot.value) }) {
                n,
                mode ->
                seen.add(n.id to mode)
                false
            }
        suspend fun connect() {
            fake.connect()
            feed.follow(fake.state.value as Connected)
            testScheduler.runCurrent()
        }
        fake.standing.add(notice("1", "needs-you"))
        val gate = fake.hold(method)
        connect()
        fake.notifySession(notice("2"))
        testScheduler.runCurrent()
        assertTrue(seen.isEmpty())
        gate.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(listOf("1" to NoticeDelivery.SILENT, "2" to NoticeDelivery.ALERT), seen)
        fake.drop()
        connect()
        assertEquals(2, seen.size)
        fake.drop()
        fake.notifySession(notice("3"))
        connect()
        assertEquals("3" to NoticeDelivery.ALERT, seen.last())
        val late = fake.hold(method)
        feed.follow(fake.state.value as Connected, true)
        testScheduler.runCurrent()
        fake.notifySession(notice("4"))
        fake.drop()
        feed.closed()
        connect()
        late.complete(Unit)
        testScheduler.runCurrent()
        assertEquals("4" to NoticeDelivery.SKIP, seen.last())
        assertEquals(4, seen.size)
        assertEquals(5, fake.calls.count { it.method == method })
    }

    @Test fun retryBusyWithoutHoldingCollectorThenFailOncePerConnection() = retryBusy(false)

    @Test fun busyRetryRechecksElapsedTimeAfterEarlyWake() = retryBusy(true)

    private fun retryBusy(early: Boolean) = runTest {
        val fake = FakeMachine(backgroundScope)
        fake.connect()
        val link =
            object : MachineLink by fake {
                var attempts = 0

                override suspend fun callOn(
                    connection: Connected,
                    method: String,
                    params: JsonObject,
                ): JsonObject {
                    if (++attempts == 1) throw CallException(CallFailure.TooManyWaiting)
                    return fake.callOn(connection, method, params)
                }
            }
        fake.failNext(method, "unknown_method", "private peer data")
        var elapsed = 0L
        val feed =
            NoticeFeed(backgroundScope, link, {}, { elapsed }) { _, _ ->
                error("unexpected delivery")
            }
        val connection = link.state.value as Connected
        feed.follow(connection)
        testScheduler.runCurrent()
        fake.notifySession(notice("1"))
        kotlinx.coroutines.delay(999)
        assertEquals(1, link.attempts)
        if (early) {
            elapsed = 999
            kotlinx.coroutines.delay(1)
            testScheduler.runCurrent()
            assertEquals(1, link.attempts)
        }
        elapsed = 1000
        kotlinx.coroutines.delay(1)
        testScheduler.runCurrent()
        assertTrue(feed.failed)
        feed.follow(connection, true)
        testScheduler.runCurrent()
        assertEquals(2, link.attempts)
        assertEquals(
            "subscription unsupported",
            ShadowLog.getLogsForTag("WhalesharkWatch").single().msg,
        )
    }

    @Test
    fun droppedGrantSubscriptionDoesNotSilenceMissedFinish() = runTest {
        val fake = FakeMachine(backgroundScope)
        val seen = mutableListOf<NoticeDelivery>()
        lateinit var feed: NoticeFeed
        feed =
            NoticeFeed(backgroundScope, fake, { feed.drain(fake.directory.snapshot.value) }) {
                _,
                mode ->
                seen.add(mode)
                false
            }
        fake.connect()
        feed.follow(fake.state.value as Connected)
        testScheduler.runCurrent()
        val reply = fake.hold(method)
        feed.follow(fake.state.value as Connected, true)
        testScheduler.runCurrent()
        assertEquals(2, fake.calls.count { it.method == method })
        fake.drop()
        feed.follow(null)
        fake.notifySession(notice("2"))
        fake.connect()
        feed.follow(fake.state.value as Connected)
        reply.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(listOf(NoticeDelivery.ALERT), seen)
    }
}
