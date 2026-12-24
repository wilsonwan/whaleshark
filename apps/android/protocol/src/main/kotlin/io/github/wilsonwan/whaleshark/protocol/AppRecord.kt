package io.github.wilsonwan.whaleshark.protocol

import kotlin.time.DurationUnit
import kotlin.time.TimeSource
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** What an app measures. [STEP] is a part of [CONNECT]. */
enum class AppOperation(val wire: String) {
    OPEN_SESSION("app_open_session"),
    SEND("app_send"),
    CONNECT("app_connect"),
    STEP("app_step"),
}

/** The parts of a connection, in their order. */
enum class AppStep(val wire: String) {
    /** The way to the computer. */
    REACH("reach"),
    /** SSH lets the app in. */
    SIGN_IN("sign_in"),
    /** The server's program answers there. */
    ATTACH("attach"),
    /** The server greets. */
    HELLO("hello"),
}

/** Why something in an app failed, next to the codes in [ErrorCodes]. */
object AppErrors {
    const val APP_FAILED = "app_failed"
    const val CONNECTION_FAILED = "connection_failed"
    const val CONNECTION_LOST = "connection_lost"
    const val HOST_KEY = "host_key"
    const val INCOMPATIBLE = "incompatible"
    const val NOT_INSTALLED = "not_installed"
    const val NOT_RUNNING = "not_running"
    const val SIGN_IN_FAILED = "sign_in_failed"
    const val TIMEOUT = "timeout"
}

/** [start] is in milliseconds since 1970 by the clock of the app. */
data class RecordEntry(
    val id: Trace,
    val parent: String?,
    val operation: String,
    val start: Long,
    val seconds: Double,
    val step: String? = null,
    val session: String? = null,
    val error: String? = null,
    val cancelled: Boolean = false,
    val throughHub: Boolean = false,
)

/** Measured work. Only the first call of [end] or [cancel] counts. */
interface AppWork {
    val id: Trace

    fun end(error: String? = null, throughHub: Boolean = false)

    /** Says that the person called it off. */
    fun cancel()
}

/** Measures what the app does, in memory, until its server takes it. Safe on any thread. */
class AppRecord(
    private val now: () -> Long = System::currentTimeMillis,
    private val steady: TimeSource = TimeSource.Monotonic,
    /** Called after work ended that is part of nothing else. */
    private val ended: () -> Unit = {},
) {
    private var kept = emptyList<RecordEntry>()

    fun start(
        operation: AppOperation,
        of: AppWork? = null,
        step: AppStep? = null,
        session: String? = null,
    ): AppWork =
        Work(
            RecordEntry(
                Trace.new(of?.id),
                of?.id?.span,
                operation.wire,
                now(),
                0.0,
                step?.wire,
                session,
            )
        )

    private inner class Work(private val begun: RecordEntry) : AppWork {
        override val id = begun.id
        private val from = steady.markNow()
        private var open = true

        override fun end(error: String?, throughHub: Boolean) = finish {
            it.copy(error = error?.take(MAX_WORD), throughHub = throughHub)
        }

        override fun cancel() = finish { it.copy(cancelled = true) }

        private fun finish(ending: (RecordEntry) -> RecordEntry) {
            val seconds = from.elapsedNow().toDouble(DurationUnit.SECONDS)
            synchronized(this@AppRecord) {
                if (!open) return
                open = false
                keep(listOf(ending(begun.copy(seconds = seconds.coerceIn(0.0, MAX_SECONDS)))))
            }
            if (begun.parent == null) ended()
        }
    }

    /**
     * Hands over what is kept. [give] makes the call and says whether the server answered. What it
     * did not answer is kept for the next time.
     */
    suspend fun handOver(give: suspend (SessionCall<Unit>) -> Boolean) {
        val entries = synchronized(this) { kept.also { kept = emptyList() } }
        if (entries.isEmpty()) return
        var taken = false
        try {
            taken = give(call(now(), entries))
        } finally {
            if (!taken)
                synchronized(this) {
                    val later = kept
                    kept = emptyList()
                    keep(entries + later)
                }
        }
    }

    private fun keep(entries: List<RecordEntry>) {
        kept = (kept + entries).takeLast(MAX_ENTRIES)
    }

    companion object {
        const val FEATURE = "record"

        /** The most entries of one call, and the most that are kept. The oldest go first. */
        const val MAX_ENTRIES = 100
        private const val MAX_WORD = 64
        private const val MAX_SECONDS = 86_400.0

        val add = SessionMethod("record.add") { Unit }

        /** [now] is the clock of the app, so that the server can move the times to its own. */
        fun call(now: Long, entries: List<RecordEntry>) =
            SessionCall(
                add,
                buildJsonObject {
                    put("now", now)
                    putJsonArray("entries") {
                        for (entry in entries) addJsonObject {
                            put("trace", entry.id.trace)
                            put("span", entry.id.span)
                            entry.parent?.let { put("parent", it) }
                            put("operation", entry.operation)
                            entry.step?.let { put("step", it) }
                            entry.session?.let { put("session", it) }
                            put("start", entry.start)
                            put("seconds", entry.seconds)
                            entry.error?.let { put("error", it) }
                            if (entry.cancelled) put("cancelled", true)
                            if (entry.throughHub) put("throughHub", true)
                        }
                    }
                },
            )
    }
}
