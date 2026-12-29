package io.github.wilsonwan.whaleshark

import android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
import android.app.ApplicationExitInfo.*
import android.os.Build
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.time.Duration.Companion.days
import org.json.JSONException
import org.json.JSONObject

/** How long a report is kept, in milliseconds. */
internal val closingKept = 7.days.inWholeMilliseconds
private const val MAX_REPORT_BYTES = 262_144L
private const val OTHER_THREAD_WAIT_MS = 2000L

/** Why the app closed by itself, as a [title] in the report and in [words] for the person. */
internal enum class ClosingKind(val title: String, val words: String) {
    APP("Error in the app", "There was an error in the app."),
    NATIVE("Error in native code", "There was an error in a part of Android or a library."),
    SILENT("Did not answer", "The app stopped answering."),
    MEMORY("Out of memory", "The phone ran out of memory."),
}

/** Null for an end that the person or Android wanted, which gives no report. */
internal fun closingKind(reason: Int, importance: Int): ClosingKind? =
    when (reason) {
        REASON_CRASH -> ClosingKind.APP
        REASON_CRASH_NATIVE -> ClosingKind.NATIVE
        REASON_ANR -> ClosingKind.SILENT
        REASON_LOW_MEMORY -> ClosingKind.MEMORY.takeIf { importance <= IMPORTANCE_FOREGROUND }
        else -> null
    }

internal data class ClosingReport(
    val pid: Int,
    val at: Long,
    val app: String,
    val kind: ClosingKind,
    /** What Android says of the end in its own words. */
    val said: String? = null,
    val trace: String? = null,
    val android: String = Build.VERSION.RELEASE,
    val phone: String = "${Build.MANUFACTURER} ${Build.MODEL}",
    val seen: Boolean = false,
) {
    /** A time in the future counts too, as the clock may have been set back. */
    fun fresh(now: Long) = now - at < closingKept

    fun text(zone: ZoneId): String {
        val closed = OffsetDateTime.ofInstant(Instant.ofEpochMilli(at), zone)
        val time =
            closed.truncatedTo(ChronoUnit.SECONDS).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME)
        val facts =
            listOf("Whaleshark $app", "Android $android, $phone", "Closed $time", kind.title)
        return (listOf(facts.joinToString("\n")) + listOfNotNull(said, trace)).joinToString("\n\n")
    }
}

/**
 * Keeps the newest report, and the time of the last end that was looked at. Another thread may
 * write with another [Part] at the same time. A file is replaced whole or not at all.
 */
internal class ClosingFile(private val folder: () -> File) {
    enum class Part {
        START,
        END,
    }

    private val report
        get() = File(folder(), "closing-report")

    private val looked
        get() = File(folder(), "closing-looked-at")

    /** Null when there is none, or none that can be read. */
    fun read(): ClosingReport? =
        try {
            val file = report
            if (file.length() > MAX_REPORT_BYTES) null
            else
                JSONObject(file.readText()).run {
                    ClosingReport(
                        getInt("pid"),
                        getLong("at"),
                        getString("app"),
                        ClosingKind.valueOf(getString("kind")),
                        textOrNull("said"),
                        textOrNull("trace"),
                        getString("android"),
                        getString("phone"),
                        getBoolean("seen"),
                    )
                }
        } catch (_: IOException) {
            null
        } catch (_: JSONException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }

    /** Leaves the earlier report when [still] is false once the new one is ready. */
    fun write(next: ClosingReport, part: Part, still: () -> Boolean = { true }) {
        val json =
            JSONObject()
                .put("pid", next.pid)
                .put("at", next.at)
                .put("app", next.app)
                .put("kind", next.kind.name)
                .put("said", next.said)
                .put("trace", next.trace)
                .put("android", next.android)
                .put("phone", next.phone)
                .put("seen", next.seen)
        replace(report, json.toString(), part, still)
    }

    fun delete() {
        report.delete()
    }

    fun lookedAt(): Long =
        try {
            looked.readText().toLongOrNull() ?: 0
        } catch (_: IOException) {
            0
        }

    fun lookedAt(time: Long) = replace(looked, "$time", Part.START) { true }

    private fun replace(file: File, text: String, part: Part, still: () -> Boolean) {
        val fresh = File(file.path + "-" + part.name.lowercase())
        try {
            FileOutputStream(fresh).use {
                it.write(text.encodeToByteArray())
                it.fd.sync()
            }
            if (still() && !fresh.renameTo(file)) throw IOException("The file was not replaced.")
        } finally {
            fresh.delete()
        }
    }
}

private fun JSONObject.textOrNull(name: String) = if (has(name)) getString(name) else null

/**
 * Has the first error that ends the process kept, and hands every error to the handler that was
 * there before, whatever becomes of that.
 */
internal class ClosingHandler
private constructor(
    private val earlier: Thread.UncaughtExceptionHandler?,
    private val keep: (Throwable) -> Unit,
) : Thread.UncaughtExceptionHandler {
    private val taken = AtomicBoolean()
    private val done = CountDownLatch(1)

    override fun uncaughtException(thread: Thread, failure: Throwable) {
        try {
            if (taken.compareAndSet(false, true))
                try {
                    keep(failure)
                } finally {
                    done.countDown()
                }
            // The earlier handler ends the process, also while the first thread still writes.
            else done.await(OTHER_THREAD_WAIT_MS, TimeUnit.MILLISECONDS)
        } catch (_: Throwable) {}
        if (earlier != null) earlier.uncaughtException(thread, failure)
        else failure.printStackTrace()
    }

    fun remove() {
        if (Thread.getDefaultUncaughtExceptionHandler() === this)
            Thread.setDefaultUncaughtExceptionHandler(earlier)
    }

    companion object {
        /** Takes the place of one that an earlier application of this process installed. */
        fun install(keep: (Throwable) -> Unit): ClosingHandler {
            val current = Thread.getDefaultUncaughtExceptionHandler()
            val earlier = if (current is ClosingHandler) current.earlier else current
            return ClosingHandler(earlier, keep).also(Thread::setDefaultUncaughtExceptionHandler)
        }
    }
}
