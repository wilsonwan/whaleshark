package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeoutOrNull

/** An open connection that sends only what it is told to. */
interface QuietConnection {
    /** Those that both sides announced. */
    val features: List<String>

    /**
     * What the server sends, in order. While a collector is behind, nothing more is read, replies
     * included.
     */
    val events: Flow<Event>

    /** Throws as [MachineConnection.call]. */
    suspend fun <T> request(call: SessionCall<T>): T

    /** Whether the server answers a `ping` within 10 seconds. */
    suspend fun answers(): Boolean
}

sealed interface QuietEnd {
    /** The work was done. */
    data object Done : QuietEnd

    /** [message] says why the open connection ended. */
    data class Lost(val message: String) : QuietEnd

    data class Refused(val failure: AttachResult.Failure) : QuietEnd

    data object Incompatible : QuietEnd
}

private object NoKeepAlive : KeepAlive() {
    override suspend fun awaitNext() = awaitCancellation()
}

/**
 * Connects to a server beside the [MachineConnection], for a phone that sleeps meanwhile. It asks
 * for no directory and has no timer of its own, so the caller must find out by
 * [QuietConnection.answers] when the server is gone. It never asks the person.
 */
class QuietLine(private val parts: ConnectionParts, private val features: List<String>) {
    @Volatile private var lastGood: Address? = null

    /**
     * Connects for as long as [work] runs. The connection is closed when this returns, and [work]
     * is cancelled when the connection ends first.
     */
    suspend fun hold(entry: MachineEntry, work: suspend (QuietConnection) -> Unit): QuietEnd =
        coroutineScope {
            val attacher =
                Attacher(
                    this,
                    parts.client,
                    parts.keys,
                    parts.knownHosts,
                    parts.prompts,
                    parts.log,
                    parts.appVersion,
                    parts.limits.copy(keepAlive = NoKeepAlive),
                )
            var last: AttachResult.Failure? = null
            for (address in entry.addresses.sortedByDescending { it == lastGood }) {
                when (val result = attacher.attachTo(entry, address, person = false)) {
                    is AttachResult.Attached -> {
                        lastGood = address
                        return@coroutineScope converse(entry.name, result, work)
                    }
                    is AttachResult.Unreachable -> last = last ?: result
                    is AttachResult.Failure -> {
                        val reason = (result as? AttachResult.NeedsPerson)?.reason
                        if (reason !is NeedsPersonReason.HostKeyChanged)
                            return@coroutineScope QuietEnd.Refused(result)
                        if (last !is AttachResult.NeedsPerson) last = result
                    }
                }
            }
            QuietEnd.Refused(checkNotNull(last))
        }

    private suspend fun converse(
        name: String,
        attached: AttachResult.Attached,
        work: suspend (QuietConnection) -> Unit,
    ): QuietEnd {
        val carrier = attached.carrier
        val session = ProtocolSession(carrier, { name }, parts.appVersion, features = features)
        val arrivals = MutableSharedFlow<Event>()
        try {
            return coroutineScope {
                launch { session.watchCarrier() }
                launch { session.read(arrivals) }
                val open = withTimeoutOrNull(attached.timeLeft) { session.start(null) }
                if (open == null)
                    session.end(SessionEnd.Ended(parts.limits.unansweredMessage(name)))
                val end =
                    if (open == null) session.awaitEnd().quiet()
                    else converse(Open(session, arrivals, open.features), session, work)
                coroutineContext.cancelChildren()
                end
            }
        } finally {
            session.end(SessionEnd.Ended(cutMessage("The connection to $name was closed.")))
            carrier.close()
        }
    }

    private suspend fun CoroutineScope.converse(
        connection: QuietConnection,
        session: ProtocolSession,
        work: suspend (QuietConnection) -> Unit,
    ): QuietEnd {
        val done = launch { work(connection) }
        val ended = async { session.awaitEnd() }
        return select {
            done.onJoin { QuietEnd.Done }
            ended.onAwait { it.quiet() }
        }
    }

    private class Open(
        private val session: ProtocolSession,
        override val events: Flow<Event>,
        override val features: List<String>,
    ) : QuietConnection {
        override suspend fun <T> request(call: SessionCall<T>) =
            call.method.result(session.call(call.method.name, call.params))

        override suspend fun answers() = session.answers()
    }
}

private fun SessionEnd.quiet() =
    if (this is SessionEnd.Incompatible) QuietEnd.Incompatible else QuietEnd.Lost(message)
