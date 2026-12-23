package io.github.wilsonwan.whaleshark.hub

import io.github.wilsonwan.whaleshark.connection.AttachResult
import io.github.wilsonwan.whaleshark.connection.ConnectionEndedException
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.connection.QuietConnection
import io.github.wilsonwan.whaleshark.connection.QuietEnd
import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hub
import io.github.wilsonwan.whaleshark.protocol.HubCursor
import io.github.wilsonwan.whaleshark.protocol.HubNotices
import io.github.wilsonwan.whaleshark.protocol.KeptHubNotice
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeoutOrNull

/** Opens a connection to the hub for as long as the work runs. */
typealias HubWay = suspend (work: suspend (QuietConnection) -> Unit) -> QuietEnd

/** Keeps the phone from falling asleep until what it gives is called. */
typealias StayAwake = () -> () -> Unit

/** Why this phone follows the hub no longer. Trying again by itself would not help. */
sealed interface HubStop {
    data class NeedsPerson(val reason: NeedsPersonReason) : HubStop

    /** The computer is not the hub any more. */
    data object NoHub : HubStop

    /** The server there is too old or too new for this. */
    data object OtherVersion : HubStop
}

sealed interface HubFollowing {
    data object Connecting : HubFollowing

    data object Connected : HubFollowing

    /** The hub was not reached, and the phone tries again. */
    data class Waiting(val reason: String?) : HubFollowing
}

/** The pauses between attempts. The phone's alarm ends one that lasts longer. */
private val pauses = listOf(5.seconds, 15.seconds, 1.minutes, 5.minutes, 10.minutes)

/** A hub that was just chosen may hear of it only after this phone. */
private const val REFUSALS = 8

private const val MAX_ARRIVALS = 64

/** Fetches the notices of the hub over one connection that costs nothing while it is quiet. */
class HubFollower(
    private val choice: HubChoice,
    private val way: HubWay,
    private val stayAwake: StayAwake,
    private val elapsed: () -> Long,
    /** Shows what arrived. [first] is true for what was there before this phone followed. */
    private val deliver: (notices: List<KeptHubNotice>, first: Boolean) -> Unit,
) {
    private sealed interface Step {
        class Retry(val reason: String?, val atOnce: Boolean = false) : Step

        class Stop(val stop: HubStop) : Step

        class Refused(val reason: String) : Step
    }

    private val mutableState = MutableStateFlow<HubFollowing>(HubFollowing.Connecting)
    val state: StateFlow<HubFollowing> = mutableState.asStateFlow()
    private val nudges = Channel<() -> Unit>(Channel.UNLIMITED) { it() }
    private var connectedAt: Long? = null
    private var failures = 0
    private var unanswered = false

    /**
     * Checks the connection now, or tries again now. The phone stays awake for that. With
     * [newNetwork] the pauses between attempts start short again.
     */
    fun nudge(newNetwork: Boolean = false) {
        val release = stayAwake()
        unanswered = true
        if (newNetwork) failures = 0
        if (nudges.trySend(release).isFailure) release()
    }

    private fun letSleep() {
        while (true) nudges.tryReceive().getOrNull()?.invoke() ?: return
    }

    /** Follows until that is of no more use. */
    suspend fun run(): HubStop {
        var refusals = 0
        try {
            while (true) {
                mutableState.value = HubFollowing.Connecting
                unanswered = false
                val step = attempt()
                val lasted = connectedAt?.let { elapsed() - it >= 60_000 } == true
                if (lasted) failures = 0
                if (connectedAt != null) refusals = 0
                val reason =
                    when (step) {
                        is Step.Stop -> return step.stop
                        is Step.Refused -> {
                            if (++refusals == REFUSALS) return HubStop.NoHub
                            step.reason
                        }
                        is Step.Retry -> {
                            if (step.atOnce || unanswered) continue
                            step.reason
                        }
                    }
                mutableState.value = HubFollowing.Waiting(reason)
                pause(pauses[minOf(failures++, pauses.lastIndex)])
            }
        } finally {
            nudges.close()
            letSleep()
        }
    }

    private suspend fun pause(length: Duration) {
        letSleep()
        val release = withTimeoutOrNull(length) { nudges.receive() } ?: return
        if (nudges.trySend(release).isFailure) release()
    }

    private suspend fun attempt(): Step {
        connectedAt = null
        var step: Step? = null
        val release = stayAwake()
        val end =
            try {
                way { connection -> step = follow(connection, release) }
            } finally {
                release()
            }
        return when (end) {
            QuietEnd.Done -> checkNotNull(step)
            is QuietEnd.Lost -> Step.Retry(end.message)
            QuietEnd.Incompatible -> Step.Stop(HubStop.OtherVersion)
            is QuietEnd.Refused ->
                when (val failure = end.failure) {
                    is AttachResult.NeedsPerson -> Step.Stop(HubStop.NeedsPerson(failure.reason))
                    is AttachResult.Unreachable -> Step.Retry(failure.message)
                    is AttachResult.Failed -> Step.Retry(failure.message)
                    is AttachResult.NotInstalled,
                    AttachResult.NotRunning -> Step.Retry(null)
                }
        }
    }

    private suspend fun follow(connection: QuietConnection, connected: () -> Unit): Step =
        coroutineScope {
            if (Hub.FEATURE !in connection.features)
                return@coroutineScope Step.Stop(HubStop.OtherVersion)
            val arrivals = Channel<Event>(MAX_ARRIVALS)
            launch(start = CoroutineStart.UNDISPATCHED) {
                connection.events.collect { arrivals.send(it) }
            }
            val after = choice.cursor
            val kept =
                try {
                    connection.request(Hub.follow(after))
                } catch (e: CallException) {
                    coroutineContext.cancelChildren()
                    return@coroutineScope refused(e)
                } catch (_: NotConnectedException) {
                    coroutineContext.cancelChildren()
                    return@coroutineScope Step.Retry(null)
                } catch (_: ConnectionEndedException) {
                    coroutineContext.cancelChildren()
                    return@coroutineScope Step.Retry(null)
                }
            take(kept, first = after == null)
            connectedAt = elapsed()
            mutableState.value = HubFollowing.Connected
            letSleep()
            connected()
            var step: Step? = null
            while (step == null) {
                step = select {
                    arrivals.onReceive { event ->
                        val release = stayAwake()
                        try {
                            receive(event)
                        } finally {
                            release()
                        }
                    }
                    nudges.onReceive { release ->
                        unanswered = true
                        try {
                            if (connection.answers()) null.also { unanswered = false }
                            else Step.Retry(null, atOnce = true)
                        } finally {
                            release()
                        }
                    }
                }
            }
            coroutineContext.cancelChildren()
            step
        }

    private fun refused(e: CallException): Step {
        val error = (e.failure as? CallFailure.Server)?.error ?: return Step.Retry(null)
        return when (error.code) {
            ErrorCodes.UNKNOWN_METHOD -> Step.Stop(HubStop.OtherVersion)
            ErrorCodes.NOT_ALLOWED -> Step.Refused(error.message)
            else -> Step.Retry(error.message)
        }
    }

    private fun receive(event: Event): Step? {
        when (event.name) {
            Hub.NOTICES -> Hub.arrived(event)?.let { take(it, first = false) }
            Hub.GONE -> return Step.Stop(HubStop.NoHub)
        }
        return null
    }

    private fun take(kept: HubNotices, first: Boolean) {
        if (kept.notices.isNotEmpty()) deliver(kept.notices, first)
        val before = choice.cursor?.takeIf { it.epoch == kept.epoch }?.seq ?: 0
        choice.cursor = HubCursor(kept.epoch, maxOf(before, kept.seq))
    }
}
