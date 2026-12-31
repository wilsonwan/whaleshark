package io.github.wilsonwan.whaleshark.dictation

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.DictationCalls
import io.github.wilsonwan.whaleshark.sessions.SessionResult.*
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel

const val MICROPHONE_UNAVAILABLE = "Dictation stopped: the microphone is not available."
const val TOO_SLOW = "The connection is too slow for dictation."

private class Backlog {
    private val chunks = ArrayDeque<ShortArray>()
    private var queued = 0
    private var total = 0
    @Volatile
    var full = false
        private set

    @Volatile
    var limit = false
        private set

    private var closed = false

    @Synchronized
    fun add(chunk: ShortArray): Boolean {
        if (closed || full || limit) return false
        val size = minOf(chunk.size, ProtocolLimits.MAX_DICTATION_RECORDING_SAMPLES - total)
        total += size
        queued += size
        full = queued >= 480_000
        limit = !full && total == ProtocolLimits.MAX_DICTATION_RECORDING_SAMPLES
        if (full) clear() else chunks.add(if (size == chunk.size) chunk else chunk.copyOf(size))
        return !full && !limit
    }

    @Synchronized fun take() = chunks.removeFirstOrNull()?.also { queued -= it.size }

    @Synchronized fun count() = chunks.size

    @Synchronized
    fun clear() {
        closed = true
        chunks.clear()
        queued = 0
    }
}

/** Calls and events run on the owner's serial scope. */
class Recording(
    private val scope: CoroutineScope,
    private val calls: DictationCalls,
    private val connection: Connected,
    private val listening: (DictationBegin) -> Unit,
    private val finishing: (String?) -> Unit,
    private val event: (DictationEvent.Recording) -> Unit,
    private val closed: (String?, String?, DictationEvent.Ended?) -> Unit,
    private val cancelling: (String) -> Unit = {},
    private val engine: String? = null,
    private val context: DictationContext? = null,
) {
    private val backlog = Backlog()
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private val writes = SupervisorJob(scope.coroutineContext.job)
    private val pending = scope + writes
    private var capture: AutoCloseable? = null
    private var deadline: Job? = null
    private var id: String? = null

    private var seq = 0L
    private var outstanding = 0
    private var finishSent = false
    private var done = false

    private val early = ArrayDeque<DictationEvent.Recording>()
    private val overflow = linkedSetOf<String>()
    internal val held
        get() = outstanding + backlog.count()

    fun start(
        microphone: Microphone,
        project: String?,
        agent: String?,
        projectTerms: suspend () -> List<DictationTerm>? = { null },
    ) {
        capture =
            try {
                microphone.start(
                    { chunk ->
                        backlog.add(chunk).also { wake.trySend(Unit) }
                    },
                    { wake.close(IllegalStateException()) },
                )
            } catch (_: RuntimeException) {
                return cancel(MICROPHONE_UNAVAILABLE)
            }
        pending.launch {
            while (true) {
                val signal = wake.receiveCatching()
                if (signal.isClosed) {
                    if (signal.exceptionOrNull() != null) stop(MICROPHONE_UNAVAILABLE)
                    return@launch
                }
                pump()
            }
        }
        scope.launch {
            val terms = projectTerms()
            if (done) return@launch
            when (val reply = calls.begin(connection, project, agent, engine, terms, context)) {
                is Failure -> end(reply.message, reply.code)
                is Success -> {
                    val started = reply.value
                    if (done || backlog.full) {
                        cancelId(started.dictation)
                        end(TOO_SLOW)
                        return@launch
                    }
                    id = started.dictation
                    listening(started)
                    val buffered = early.filter { it.dictation == started.dictation }
                    early.clear()
                    if (started.dictation in overflow) {
                        this@Recording.cancel("Too many events before dictation started.")
                        return@launch
                    }
                    buffered.forEach(::receive)
                    pump()
                }
            }
        }
    }

    fun receive(value: DictationEvent.Recording) {
        if (done) return
        if (id == null) {
            if (value.dictation in overflow) return
            if (early.size == 64) {
                val other = early.indexOfFirst { it.dictation != value.dictation }
                if (other == -1) {
                    if (overflow.size == 64) overflow.remove(overflow.first())
                    overflow.add(value.dictation)
                    return
                }
                early.removeAt(other)
            }
            early.add(value)
            return
        }
        if (value.dictation != id) return
        if (value is DictationEvent.Ended) end(null, ended = value) else event(value)
    }

    private fun release() {
        val recorder = capture
        capture = null
        recorder?.close()
    }

    fun stop() = stop(null)

    private fun stop(problem: String?) {
        if (done || deadline != null) return
        deadline = pending.launch {
            delay(70_000)
            this@Recording.cancel("Dictation did not finish in time.")
        }
        release()
        if (backlog.full && id == null) return end(TOO_SLOW)
        finishing(if (backlog.full) TOO_SLOW else problem)
        pump()
    }

    private fun pump() {
        if (done) return
        if ((backlog.full || backlog.limit) && deadline == null) return stop()
        val current = id ?: return
        while (outstanding < 10) {
            val chunk = backlog.take() ?: break
            val number = seq++
            outstanding++
            pending.launch {
                val reply = calls.audio(connection, current, number, chunk)
                if (done) return@launch
                outstanding--
                if (reply is Failure) {
                    if (reply.code == "audio_out_of_order") end(reply.message, reply.code)
                    else this@Recording.cancel(reply.message)
                } else pump()
            }
        }
        if (deadline != null && outstanding == 0 && !finishSent && !backlog.limit) {
            finishSent = true
            pending.launch {
                val reply = calls.finish(connection, current)
                if (reply is Failure) this@Recording.cancel(reply.message)
            }
        }
    }

    private fun cancelId(current: String) {
        cancelling(current)
        scope.launch { calls.cancel(connection, current) }
    }

    fun skipCleanUp() {
        val current = id ?: return
        if (done || context == null || "dictation-corrections" !in connection.features) return
        scope.launch { calls.skipCleanUp(connection, current) }
        end(null, ended = DictationEvent.Ended(current, "finished", null, null))
    }

    fun cancel(message: String? = null) {
        if (done) return
        val current = id
        end(message)
        if (current != null) cancelId(current)
    }

    private fun end(message: String?, code: String? = null, ended: DictationEvent.Ended? = null) {
        if (done) return
        done = true
        backlog.clear()
        early.clear()
        wake.close()
        writes.cancel()
        outstanding = 0
        release()
        closed(if (backlog.full) TOO_SLOW else message, code, ended)
    }
}
