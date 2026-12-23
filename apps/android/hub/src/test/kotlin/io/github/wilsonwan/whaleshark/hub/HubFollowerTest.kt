package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.connection.AttachResult
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.QuietEnd
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.HubCursor
import io.github.wilsonwan.whaleshark.protocol.KeptHubNotice
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.minutes
import kotlin.time.TimeMark
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HubFollowerTest {
    private val arrived = mutableListOf<Pair<List<Long>, Boolean>>()
    private var awake = 0
    private var attempts = 0
    private var way: HubWay = { QuietEnd.Refused(AttachResult.Failed("No way there.")) }
    private lateinit var choice: HubChoice
    private lateinit var start: TimeMark

    private fun through(hub: ScriptedHub): HubWay = { work ->
        coroutineScope {
            val done = async { work(hub) }
            select {
                done.onAwait { QuietEnd.Done }
                hub.ended.onAwait { QuietEnd.Lost("The connection was lost.") }
            }
                .also { done.cancel() }
        }
    }

    private suspend fun TestScope.follower(): HubFollower {
        choice = choice().first
        start = testScheduler.timeSource.markNow()
        choice.choose(KILN)
        return HubFollower(
            choice,
            { work ->
                attempts++
                way(work)
            },
            {
                awake++
                var held = true
                {
                    if (held) awake--
                    held = false
                }
            },
            { start.elapsedNow().inWholeMilliseconds },
        ) { notices: List<KeptHubNotice>, first ->
            assertTrue("the phone could sleep while a notice comes", awake > 0)
            arrived += notices.map { it.seq } to first
        }
    }

    private val notices =
        """{"epoch":"e","notices":[{"seq":7,"computer":"$LAMP","notice":{"id":"3f1c2b7a-9d4e-4f60-8a15-6b2c7d8e9f01","session":"s","ended":true}}]}"""

    @Test
    fun itFetchesWhatWasMissedAndGoesOnFromThere() = runTest {
        val first = ScriptedHub()
        first.follow = { kept("e", 5) }
        way = through(first)
        val follower = follower()
        backgroundScope.launch { follower.run() }
        testScheduler.runCurrent()
        assertEquals(HubFollowing.Connected, follower.state.value)
        assertEquals("nothing keeps the phone awake", 0, awake)
        first.events.emit(Event(Hub.NOTICES, json(notices)))
        testScheduler.runCurrent()
        assertEquals(listOf(listOf(5L) to true, listOf(7L) to false), arrived)
        assertEquals(HubCursor("e", 7), choice.cursor)
        val second = ScriptedHub()
        second.follow = { kept("new", 1) }
        way = through(second)
        first.ended.complete(Unit)
        testScheduler.advanceTimeBy(5_001.milliseconds)
        assertEquals(json("""{"after":{"epoch":"e","seq":7}}"""), second.calls.single())
        assertEquals("a restarted hub counts anew", HubCursor("new", 1), choice.cursor)
        assertEquals(listOf(1L) to false, arrived.last())
        assertEquals(0, awake)
    }

    @Test
    fun aNudgeFindsOutThatTheHubIsGone() = runTest {
        val dead = ScriptedHub()
        way = through(dead)
        val follower = follower()
        backgroundScope.launch { follower.run() }
        testScheduler.runCurrent()
        follower.nudge()
        testScheduler.runCurrent()
        assertEquals(1, dead.checks)
        assertEquals(1, attempts)
        dead.alive = false
        val next = ScriptedHub()
        way = through(next)
        follower.nudge()
        testScheduler.runCurrent()
        assertEquals("it connects again at once", 1, next.calls.size)
        assertEquals(0, awake)
    }

    @Test
    fun aNewNetworkCountsAlsoWhenTheOldConnectionEndsWithIt() = runTest {
        val old = ScriptedHub()
        val follower = follower()
        backgroundScope.launch { follower.run() }
        testScheduler.runCurrent()
        testScheduler.advanceTimeBy(20_001.milliseconds)
        assertEquals(3, attempts)
        way = through(old)
        follower.nudge()
        testScheduler.runCurrent()
        assertEquals(HubFollowing.Connected, follower.state.value)
        way = { QuietEnd.Refused(AttachResult.Failed("No way there.")) }
        old.ended.complete(Unit)
        follower.nudge(newNetwork = true)
        testScheduler.runCurrent()
        assertEquals("it tries at once", 5, attempts)
        testScheduler.advanceTimeBy(5_001.milliseconds)
        assertEquals("the pauses are short again", 6, attempts)
        assertEquals(0, awake)
    }

    @Test
    fun aNewNetworkDuringAnAttemptStartsAnother() = runTest {
        val stuck = CompletableDeferred<Unit>()
        way = {
            stuck.await()
            QuietEnd.Refused(AttachResult.Failed("No way there."))
        }
        val follower = follower()
        backgroundScope.launch { follower.run() }
        testScheduler.runCurrent()
        follower.nudge(newNetwork = true)
        stuck.complete(Unit)
        testScheduler.runCurrent()
        assertEquals(2, attempts)
        assertEquals(0, awake)
    }

    @Test
    fun pausesGrowAndANudgeEndsThem() = runTest {
        val follower = follower()
        backgroundScope.launch { follower.run() }
        testScheduler.runCurrent()
        assertEquals(HubFollowing.Waiting("No way there."), follower.state.value)
        testScheduler.advanceTimeBy(5_001.milliseconds)
        assertEquals(2, attempts)
        testScheduler.advanceTimeBy(15_000.milliseconds)
        assertEquals(3, attempts)
        testScheduler.advanceTimeBy(59_000.milliseconds)
        assertEquals(3, attempts)
        follower.nudge()
        testScheduler.runCurrent()
        assertEquals(4, attempts)
        testScheduler.advanceTimeBy(86_400_000.milliseconds)
        assertTrue("$attempts", attempts in 140..160)
        assertEquals(0, awake)
    }

    @Test
    fun itStopsWhereTryingAgainWouldNotHelp() = runTest {
        val changed = NeedsPersonReason.AuthRejected
        way = { QuietEnd.Refused(AttachResult.NeedsPerson(changed)) }
        assertEquals(HubStop.NeedsPerson(changed), follower().run())
        way = { QuietEnd.Incompatible }
        assertEquals(HubStop.OtherVersion, follower().run())
        way = through(ScriptedHub(features = emptyList()))
        assertEquals(HubStop.OtherVersion, follower().run())
        val left = ScriptedHub()
        way = through(left)
        val follower = follower()
        val stop = async { follower.run() }
        testScheduler.runCurrent()
        left.events.emit(Event(Hub.GONE, json("{}")))
        assertEquals(HubStop.NoHub, stop.await())
        follower.nudge()
        assertEquals("a nudge after the end holds nothing", 0, awake)
    }

    @Test
    fun aHubThatDoesNotKnowOfItsRoleYetGetsTime() = runTest {
        val hub = ScriptedHub()
        hub.follow = {
            throw CallException(
                CallFailure.Server(ReplyError(ErrorCodes.NOT_ALLOWED, "This is not the hub."))
            )
        }
        way = through(hub)
        assertEquals(HubStop.NoHub, follower().run())
        assertEquals(8, attempts)
        assertTrue(start.elapsedNow() > 30.minutes)
        assertEquals(emptyList<Any>(), arrived)
    }
}
