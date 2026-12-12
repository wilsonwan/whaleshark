package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.Answer
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.SessionRequest
import io.github.wilsonwan.whaleshark.protocol.answerRequest
import io.github.wilsonwan.whaleshark.protocol.listAgents
import io.github.wilsonwan.whaleshark.protocol.matches
import io.github.wilsonwan.whaleshark.protocol.sendMessage
import io.github.wilsonwan.whaleshark.protocol.setMode as modeChange
import io.github.wilsonwan.whaleshark.protocol.startSession
import io.github.wilsonwan.whaleshark.protocol.stopSession
import io.github.wilsonwan.whaleshark.protocol.validMessage
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Success
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.plus
import kotlinx.coroutines.withContext

sealed interface StartResult {
    data class Started(val id: String, val sendFailure: Failure?) : StartResult

    data class Refused(val failure: Failure) : StartResult

    data class Uncertain(val failure: Failure) : StartResult
}

/** One instance per machine. Cancelling [scope] stops its subscriptions and pending reads. */
class SessionActions(
    link: MachineLink,
    machine: String,
    scope: CoroutineScope,
    worker: CoroutineDispatcher = Dispatchers.Default,
    random: () -> Double = Math::random,
) {
    private val client = SessionClient(link, machine)
    private val dispatcher = worker.limitedParallelism(1)
    private val owner = scope + dispatcher
    private val timelines = Timelines(client, owner, dispatcher, random)
    private val requests = RequestDetailsStore(client, owner, timelines)
    private val starting = AtomicBoolean()
    private val invalidText = Failure("Enter a message of 1 to 100,000 characters.")

    suspend fun open(session: String) = withContext(dispatcher) { timelines.open(session) }

    suspend fun agents() = withContext(dispatcher) { client.call(listAgents()) }

    suspend fun start(
        project: String,
        agent: String,
        text: String,
        mode: PermissionMode? = null,
    ): StartResult =
        withContext(dispatcher) {
            if (!validMessage(text)) return@withContext StartResult.Refused(invalidText)
            if (!starting.compareAndSet(false, true))
                return@withContext StartResult.Refused(Failure("A session is already starting."))
            try {
                val connection = client.online
                when (val result = client.call(startSession(project, agent, mode))) {
                    is Failure ->
                        if (result.replyLost) StartResult.Uncertain(result)
                        else StartResult.Refused(result)
                    is Success -> {
                        val id = result.value.id
                        val sent =
                            if (connection === client.online) send(id, text)
                            else client.disconnected()
                        StartResult.Started(id, sent as? Failure)
                    }
                }
            } finally {
                starting.set(false)
            }
        }

    suspend fun send(session: String, text: String) =
        withContext(dispatcher) {
            if (validMessage(text)) client.call(sendMessage(session, text)) else invalidText
        }

    suspend fun stop(session: String) =
        withContext(dispatcher) { client.call(stopSession(session)) }

    suspend fun setMode(session: String, mode: PermissionMode) =
        withContext(dispatcher) { client.call(modeChange(session, mode)) }

    suspend fun requestDetails(session: String, summary: SessionRequest) =
        withContext(dispatcher) { requests.read(session, summary) }

    suspend fun answer(
        session: String,
        request: SessionRequest,
        answer: Answer,
    ): SessionResult<Unit> =
        withContext(dispatcher) {
            val details =
                requests.available(session, request)
                    ?: return@withContext Failure("Open this request before answering it.")
            if (!answer.matches(details))
                return@withContext Failure("Choose a valid answer for this request.")
            client.call(answerRequest(session, request.id, details, answer))
        }
}
