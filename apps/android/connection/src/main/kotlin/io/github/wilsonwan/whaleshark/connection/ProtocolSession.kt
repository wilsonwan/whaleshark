package io.github.wilsonwan.whaleshark.connection

import io.github.wilsonwan.whaleshark.protocol.CallException
import io.github.wilsonwan.whaleshark.protocol.CallFailure
import io.github.wilsonwan.whaleshark.protocol.ClientConnection
import io.github.wilsonwan.whaleshark.protocol.ConnectionEnd
import io.github.wilsonwan.whaleshark.protocol.ConnectionState
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.Hello
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.filterIsInstance
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonObject

private val PING_LIMIT = 10.seconds

/** [message] is at most [MAX_MESSAGE_LENGTH] characters. */
internal sealed interface SessionEnd {
    val message: String

    data class Incompatible(val server: Hello, override val message: String) : SessionEnd

    data class PingUnanswered(override val message: String) : SessionEnd

    data class Ended(override val message: String) : SessionEnd
}

/**
 * The protocol over one [carrier], from the preamble to the end. It owns no coroutine: its caller
 * runs [read], [watchCarrier] and [answerChecks], and closes the carrier.
 */
internal class ProtocolSession(
    private val carrier: AttachCarrier,
    private val name: String,
    appVersion: String,
) {
    private val client = ClientConnection(carrier::write, appVersion)
    private val closedBecause = CompletableDeferred<SessionEnd>()
    private val checks = Channel<Unit>(Channel.CONFLATED)
    private val undelivered = ArrayDeque<Event>()
    /** Held while bytes taken from the carrier are not yet given to [client]. */
    private val taking = Mutex()

    init {
        client.addEventMessageListener { undelivered.add(it) }
    }

    /**
     * Exchanges hellos and subscribes [directory] from the cursor it holds. Null when the session
     * ended first.
     */
    suspend fun start(directory: DirectoryStore): ConnectionState.Open? {
        directory.follow(client)
        client.open()
        val open =
            client.state.first { it != ConnectionState.AwaitingHello } as? ConnectionState.Open
                ?: return null
        subscribe(directory)
        return open.takeIf { client.state.value is ConnectionState.Open }
    }

    private suspend fun subscribe(directory: DirectoryStore) {
        try {
            directory.subscribe()
        } catch (_: CallException) {
            end(ended("The server on $name did not send its directory."))
        }
    }

    /**
     * Reads the carrier until it ends and emits each event. Nothing more is read while a collector
     * of [events] is behind.
     */
    suspend fun read(events: MutableSharedFlow<Event>) {
        while (true) {
            taking.withLock {
                client.receive(carrier.incoming.receiveCatching().getOrNull() ?: return)
            }
            while (undelivered.isNotEmpty()) events.emit(undelivered.removeFirst())
        }
    }

    /** Ends the session when the carrier ends, after a `bye` in the last bytes [read] took. */
    suspend fun watchCarrier() {
        val end = carrier.awaitEnd()
        taking.withLock { end(ended(end.message)) }
    }

    /**
     * Asks [answerChecks] for a `ping`. One that waits its turn stands for those asked after it.
     */
    fun check() {
        checks.trySend(Unit)
    }

    suspend fun answerChecks() {
        for (check in checks) {
            withTimeoutOrNull(PING_LIMIT) { ping() }
                ?: end(
                    SessionEnd.PingUnanswered(
                        cutMessage(
                            "$name did not answer within ${PING_LIMIT.inWholeSeconds} seconds."
                        )
                    )
                )
        }
    }

    private suspend fun ping() {
        try {
            client.ping()
        } catch (_: CallException) {
            return
        }
    }

    suspend fun call(method: String, params: JsonObject): JsonObject =
        try {
            client.call(method, params)
        } catch (e: CallException) {
            throw if (e.failure is CallFailure.Ended) ConnectionEndedException(awaitEnd().message)
            else e
        }

    /** Ends the session unless it has ended. Waiting calls fail. */
    fun end(cause: SessionEnd) {
        closedBecause.complete(cause)
        client.close()
    }

    suspend fun awaitEnd(): SessionEnd =
        when (val end = client.state.filterIsInstance<ConnectionState.Ended>().first().end) {
            is ConnectionEnd.Incompatible ->
                SessionEnd.Incompatible(
                    end.serverHello,
                    cutMessage("The server on $name speaks another version of the protocol."),
                )
            is ConnectionEnd.Bye ->
                ended(end.message.ifBlank { "The server on $name ended the connection." })
            is ConnectionEnd.ProtocolError ->
                ended("This app could not read the server on $name: ${end.problem}.")
            ConnectionEnd.NoPreamble -> ended("$name did not answer with the Whaleshark protocol.")
            ConnectionEnd.Closed -> closedBecause.await()
        }

    private fun ended(message: String) = SessionEnd.Ended(cutMessage(serverText(message)))
}
