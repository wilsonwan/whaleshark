package io.github.wilsonwan.whaleshark

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.app.ApplicationExitInfo.REASON_ANR
import android.app.ApplicationExitInfo.REASON_CRASH
import android.content.Context
import android.os.Process
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.IOException
import kotlin.math.abs
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Android's record of an end is at most this much later than the app's own report of it. */
private const val SAME_END_MS = 60_000L
/** The most that Android takes. */
private const val MAX_SUMMARY_BYTES = 128

/** Why the app last closed by itself, kept on the phone for the person alone. */
internal class ClosingReports(
    private val context: Context,
    private val scope: CoroutineScope,
    private val worker: CoroutineDispatcher = Dispatchers.IO.limitedParallelism(1),
    private val pid: Int = Process.myPid(),
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val file = ClosingFile { context.noBackupFilesDir }
    private var handler: ClosingHandler? = null
    @Volatile private var ending = false

    var report by mutableStateOf<ClosingReport?>(null)
        private set

    var loaded by mutableStateOf(false)
        private set

    /** Whether a screen reader was told of the report since the app started. */
    var told = false

    /** Keeps the error that ends this process, and has Android remember which version it ran. */
    fun watch() {
        handler = ClosingHandler.install(::keep)
        try {
            context
                .getSystemService(ActivityManager::class.java)
                .setProcessStateSummary(summary(shownAppVersion))
        } catch (_: RuntimeException) {}
    }

    fun close() {
        handler?.remove()
    }

    private fun keep(failure: Throwable) {
        ending = true
        val trace = failure.closingTrace()
        val report = ClosingReport(pid, now(), shownAppVersion, ClosingKind.APP, trace = trace)
        file.write(report, ClosingFile.Part.END)
    }

    suspend fun load() {
        report = withContext(worker) { newest() }
        loaded = true
    }

    /** The report stays, but is no longer offered at a start. */
    fun see() {
        val seen = report?.takeUnless { it.seen }?.copy(seen = true) ?: return
        report = seen
        scope.launch(worker) { write(seen) }
    }

    private fun write(report: ClosingReport) {
        try {
            file.write(report, ClosingFile.Part.START) { !ending }
        } catch (_: IOException) {}
    }

    private fun newest(): ClosingReport? {
        val now = now()
        val kept = file.read()
        val ends = ends()
        val report = latest(ends, kept, now)?.report() ?: kept?.takeIf { it.fresh(now) }
        if (report == null) file.delete() else if (report != kept) write(report)
        ends
            .maxOfOrNull { it.timestamp }
            ?.let {
                try {
                    if (it != file.lookedAt()) file.lookedAt(it)
                } catch (_: IOException) {}
            }
        return report
    }

    private fun ends(): List<ApplicationExitInfo> =
        try {
            context
                .getSystemService(ActivityManager::class.java)
                .getHistoricalProcessExitReasons(null, 0, 0)
                .filter { it.processName == context.packageName }
        } catch (_: RuntimeException) {
            emptyList()
        }

    /** The newest end that counts, unless [kept] is about it or about a later one. */
    private fun latest(
        ends: List<ApplicationExitInfo>,
        kept: ClosingReport?,
        now: Long,
    ): ApplicationExitInfo? {
        val looked = file.lookedAt()
        // The clock was set back when the last one lies in the future.
        fun isNew(time: Long) = time > looked || looked > now && time <= now
        val last =
            ends
                .filter { end ->
                    isNew(end.timestamp) &&
                        end.kind() != null &&
                        end.processStateSummary?.isNotEmpty() == true &&
                        now - end.timestamp < closingKept
                }
                .maxByOrNull { it.timestamp } ?: return null
        return last.takeUnless { kept != null && (kept.at >= it.timestamp || kept.tells(it, ends)) }
    }

    /**
     * Android writes an error down twice when its own message about it was open: as it happens, and
     * when the person closes that message, however much later.
     */
    private fun ClosingReport.tells(end: ApplicationExitInfo, ends: List<ApplicationExitInfo>) =
        near(end) || pid == end.pid && end.reason == REASON_CRASH && ends.any { near(it) }

    private fun ClosingReport.near(end: ApplicationExitInfo) =
        pid == end.pid && abs(end.timestamp - at) <= SAME_END_MS

    private fun ApplicationExitInfo.kind() = closingKind(reason, importance)

    private fun ApplicationExitInfo.report() =
        ClosingReport(
            pid,
            timestamp,
            checkNotNull(processStateSummary).decodeToString(),
            checkNotNull(kind()),
            description?.trim()?.ifEmpty { null }?.cut(MAX_CLOSING_MESSAGE),
            if (reason == REASON_ANR) trace() else null,
        )

    private fun ApplicationExitInfo.trace() =
        try {
            traceInputStream?.let(::mainThread)
        } catch (_: IOException) {
            null
        }
}

/** As much of [version] as Android takes, in whole characters. */
internal fun summary(version: String): ByteArray {
    var end = version.length
    while (version.take(end).encodeToByteArray().size > MAX_SUMMARY_BYTES) end--
    return version.take(end).encodeToByteArray()
}
