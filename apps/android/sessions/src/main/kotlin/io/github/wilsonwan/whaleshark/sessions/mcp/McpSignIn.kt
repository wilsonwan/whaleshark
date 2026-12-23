package io.github.wilsonwan.whaleshark.sessions.mcp

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.McpServer
import io.github.wilsonwan.whaleshark.protocol.McpStatus
import io.github.wilsonwan.whaleshark.protocol.cancelMcpSignIn
import io.github.wilsonwan.whaleshark.protocol.finishMcpSignIn
import io.github.wilsonwan.whaleshark.protocol.startMcpSignIn
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.io.IOException
import kotlin.time.Duration
import kotlin.time.Duration.Companion.minutes
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

private val attemptTime = 10.minutes
private val startTime = 135.seconds
private val clockCheck = 10.seconds

enum class McpSignInProblem {
    /** The computer found no sign-in, which it also says when it cannot reach the address. */
    NOT_FOUND,

    /** The provider wants a client that the person registers there first. */
    NEEDS_CLIENT,

    /** Another device is signing in to the same server. */
    BUSY,
    REFUSED,
    EXPIRED,
    LOST,
    UNSAFE,
    ISSUER_MISSING,
    TOO_MANY,
    TOO_OLD,
    GONE,
    FAILED,
}

sealed interface McpSignInStep {
    data object Starting : McpSignInStep

    /** The person decides whether the saved client secret may go to [tokenEndpoint]. */
    data class Confirming(val issuer: String, val tokenEndpoint: String) : McpSignInStep

    /** [opened] is false until the page was handed to a browser. */
    data class Waiting(val opened: Boolean) : McpSignInStep

    data object Finishing : McpSignInStep

    data class Ended(val problem: McpSignInProblem) : McpSignInStep
}

/** [asked] is false for the look whether a server that was just added has a sign-in. */
data class McpSigningIn(val server: McpServer, val step: McpSignInStep, val asked: Boolean) {
    val running
        get() = step !is McpSignInStep.Ended
}

/**
 * The sign-in to one server at a time. It lives as long as [scope] and not as long as a page, so
 * leaving the app for the browser does not end it. Every member is called on the thread of [scope].
 *
 * [clock] goes on while the phone sleeps. [io] may block.
 */
class McpSignIn
internal constructor(
    private val link: MachineLink,
    private val actions: SessionActions,
    private val scope: CoroutineScope,
    private val clock: TimeSource,
    private val io: CoroutineDispatcher,
    private val listen: () -> McpReceiver,
) {
    constructor(
        link: MachineLink,
        actions: SessionActions,
        scope: CoroutineScope,
        clock: TimeSource,
    ) : this(link, actions, scope, clock, Dispatchers.IO, ::McpReceiver)

    private val shown = MutableStateFlow<McpSigningIn?>(null)

    /** Null while there is no sign-in, which is also how one that worked ends. */
    val state = shown.asStateFlow()

    /** Keeps the connection open while the app is hidden, until what it gives is called. */
    var keepOpen: () -> (() -> Unit) = { {} }

    /** Called when there is nothing more to do in the browser, whose page may still be shown. */
    var leaveBrowser: () -> Unit = {}

    private var job: Job? = null
    private var cancelling: Job? = null
    private var confirmation: CompletableDeferred<Boolean>? = null
    private var page: String? = null

    val running
        get() = shown.value?.running == true

    fun start(server: McpServer, asked: Boolean = true) {
        if (running) return
        val source = link.state.value as? Connected
        if (source == null) {
            shown.value = McpSigningIn(server, McpSignInStep.Ended(McpSignInProblem.LOST), asked)
            return
        }
        shown.value = McpSigningIn(server, McpSignInStep.Starting, asked)
        val previous = job
        job = scope.launch {
            previous?.join()
            cancelling?.join()
            val attempt = Attempt(server, source)
            val release = keepOpen()
            try {
                val end = attempt.end()
                page = null
                if (shown.value?.step == McpSignInStep.Waiting(opened = true)) leaveBrowser()
                shown.value = end?.let { McpSigningIn(server, it, asked) }
                if (end?.problem == McpSignInProblem.LOST && attempt.finishing)
                    scope.launch { closeIfSignedIn(server) }
            } finally {
                attempt.tellServer()
                release()
            }
        }
    }

    /**
     * The address to open in a browser, and null when there is none. It is for no log, notification
     * or saved state.
     */
    fun takePage(): String? = page?.also {
        val now = shown.value ?: return null
        if (now.step is McpSignInStep.Waiting) show(McpSignInStep.Waiting(opened = true))
    }

    fun confirm() {
        confirmation?.complete(true)
    }

    /** Ends the sign-in, or puts away how the last one ended. */
    fun cancel() {
        job?.cancel()
        page = null
        confirmation = null
        shown.value = null
    }

    private fun show(step: McpSignInStep) {
        shown.value = shown.value?.copy(step = step)
    }

    /** The server may have taken the code although its reply was lost. */
    private suspend fun closeIfSignedIn(server: McpServer) {
        val ended = shown.value
        withTimeoutOrNull(attemptTime) {
            link.state.first { it is Connected || shown.value !== ended }
            link.directory.snapshot.first {
                it.mcp()?.servers?.any { now ->
                    now.id == server.id && now.status == McpStatus.OK
                } == true
            }
        } ?: return
        if (shown.value === ended) shown.value = null
    }

    private inner class Attempt(private val server: McpServer, private val source: Connected) {
        private val deadline: TimeMark = clock.markNow() + attemptTime
        private var serverWaits = false
        var finishing = false
            private set

        /** Null when it worked. */
        suspend fun end(): McpSignInStep.Ended? = coroutineScope {
            val end = CompletableDeferred<McpSignInStep.Ended?>()
            launch {
                link.state.first { it !== source }
                end.complete(ended(McpSignInProblem.LOST))
            }
            launch {
                while (deadline.hasNotPassedNow()) delay(
                    (-deadline.elapsedNow()).coerceIn(Duration.ZERO, clockCheck)
                )
                end.complete(ended(McpSignInProblem.EXPIRED))
            }
            launch { end.complete(run()) }
            end.await().also { currentCoroutineContext().cancelChildren() }
        }

        private fun ended(problem: McpSignInProblem) = McpSignInStep.Ended(problem)

        private suspend fun run(): McpSignInStep.Ended? {
            var receiver: McpReceiver? = null
            return try {
                withContext(io) { receiver = listen() }
                signIn(checkNotNull(receiver))
            } catch (_: IOException) {
                ended(McpSignInProblem.FAILED)
            } finally {
                receiver?.close()
            }
        }

        private suspend fun signIn(receiver: McpReceiver): McpSignInStep.Ended? {
            serverWaits = true
            val call = startMcpSignIn(server.id, receiver.redirect)
            val offered =
                when (val reply = actions.mcp(source, call, startTime)) {
                    is SessionResult.Failure -> return refused(reply)
                    is SessionResult.Success -> reply.value
                }
            val grant =
                McpAuthorization.check(offered, receiver.redirect)
                    ?: return ended(McpSignInProblem.UNSAFE)
            if (grant.confirm) {
                val asked = CompletableDeferred<Boolean>()
                confirmation = asked
                show(McpSignInStep.Confirming(grant.issuer, grant.tokenEndpoint))
                asked.await()
            }
            page = grant.address
            show(McpSignInStep.Waiting(opened = false))
            val answer = receiver.wait(grant.state, grant.issuer, grant.issuerExpected)
            page = null
            if (answer == null) return ended(McpSignInProblem.FAILED)
            if (deadline.hasPassedNow()) return ended(McpSignInProblem.EXPIRED)
            show(McpSignInStep.Finishing)
            leaveBrowser()
            if (answer.issuerMissing) return ended(McpSignInProblem.ISSUER_MISSING)
            val code = answer.code ?: return ended(McpSignInProblem.REFUSED)
            finishing = true
            return when (
                val reply = actions.mcp(source, finishMcpSignIn(server.id, code, grant.state))
            ) {
                is SessionResult.Failure -> refused(reply)
                is SessionResult.Success -> {
                    serverWaits = false
                    null
                }
            }
        }

        private fun refused(reply: SessionResult.Failure): McpSignInStep.Ended {
            if (link.state.value !== source) return ended(McpSignInProblem.LOST)
            if (reply.replyLost) return ended(McpSignInProblem.EXPIRED)
            serverWaits = false
            return when (reply.code) {
                ErrorCodes.UNSUPPORTED ->
                    ended(
                        if ("client id" in reply.message) McpSignInProblem.NEEDS_CLIENT
                        else McpSignInProblem.NOT_FOUND
                    )
                ErrorCodes.CONFLICT -> ended(McpSignInProblem.BUSY)
                ErrorCodes.UNKNOWN_METHOD -> ended(McpSignInProblem.TOO_OLD)
                ErrorCodes.NOT_FOUND -> ended(McpSignInProblem.GONE)
                ErrorCodes.LIMIT_REACHED -> ended(McpSignInProblem.TOO_MANY)
                ErrorCodes.TIMED_OUT -> ended(McpSignInProblem.EXPIRED)
                ErrorCodes.AUTHENTICATION_FAILED -> ended(McpSignInProblem.REFUSED)
                else -> ended(McpSignInProblem.FAILED)
            }
        }

        fun tellServer() {
            if (!serverWaits || link.state.value !== source) return
            cancelling = scope.launch { actions.mcp(source, cancelMcpSignIn(server.id)) }
        }
    }
}
