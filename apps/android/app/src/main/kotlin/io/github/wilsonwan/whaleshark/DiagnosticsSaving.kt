package io.github.wilsonwan.whaleshark

import android.content.ActivityNotFoundException
import android.content.Context
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import io.github.wilsonwan.whaleshark.protocol.MAX_EXPORT_HOURS
import io.github.wilsonwan.whaleshark.protocol.RECORD_FEATURE
import io.github.wilsonwan.whaleshark.protocol.ReportRange
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import kotlin.math.ceil
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val HOUR = 3_600_000.0
private const val DAY_HOURS = 24

/** The records one after the other, and the names of the computers that could not be read. */
internal class SavedRecord(val text: String, val missing: List<String>) {
    /** What to say once the file was made, or null when there is nothing to add. */
    val words
        get() =
            when {
                missing.isEmpty() -> "There is nothing to save.".takeIf { text.isEmpty() }
                text.isEmpty() -> "There is nothing to save: ${missing.joined()} could not be read."
                else -> "The file is without ${missing.joined()}, which could not be read."
            }
}

private fun hours(range: ReportRange, reading: DiagnosticsReading, now: Long) =
    when {
        range == ReportRange.DAY -> DAY_HOURS
        range == ReportRange.WEEK || reading.report == null -> MAX_EXPORT_HOURS
        else -> ceil((now - reading.report.from) / HOUR).toInt().coerceIn(1, MAX_EXPORT_HOURS)
    }

internal suspend fun exportRecords(
    readings: List<DiagnosticsReading>,
    range: ReportRange,
    now: Long,
): SavedRecord = coroutineScope {
    val answers =
        readings
            .filter { it.source.standing != Standing.OFF }
            .map { reading ->
                async {
                    val source = reading.source
                    val connection = source.connection?.takeIf { RECORD_FEATURE in it.features }
                    if (connection == null || source.sessions == null) return@async source to null
                    source to
                        source.sessions.actions.exportRecord(connection, hours(range, reading, now))
                }
            }
            .awaitAll()
            .filter { (_, result) -> (result as? SessionResult.Failure)?.code != "not_found" }
    SavedRecord(
        answers
            .mapNotNull { (_, result) -> (result as? SessionResult.Success)?.value }
            .joinToString("") { it.text.trimEnd() + "\n" },
        answers.filter { (_, result) -> result !is SessionResult.Success }.map { it.first.name },
    )
}

internal fun recordFileName(now: Long, zone: ZoneId = ZoneId.systemDefault()) =
    "whaleshark-record-${Instant.ofEpochMilli(now).atZone(zone).toLocalDate()}.jsonl"

private const val RECORD_TYPE = "application/x-ndjson"
private const val NOT_WRITTEN = "The file could not be written."

private fun Context.write(place: Uri, text: String) =
    try {
        val out = contentResolver.openOutputStream(place, "wt") ?: throw IOException()
        out.use { it.write(text.encodeToByteArray()) }
        true
    } catch (_: IOException) {
        false
    } catch (_: RuntimeException) {
        false
    }

/** Reads the records, lets the person choose where the file goes, and writes it there. */
@Stable
internal class RecordSaving(private val scope: CoroutineScope, private val context: Context) {
    var reading by mutableStateOf(false)
        private set

    /** What to tell the person about the last file. */
    var words by mutableStateOf<String?>(null)
        private set

    private var record: SavedRecord? = null

    fun start(
        readings: List<DiagnosticsReading>,
        range: ReportRange,
        now: Long,
        choosePlace: (name: String) -> Unit,
    ) {
        if (reading) return
        reading = true
        words = null
        scope.launch {
            try {
                val read = exportRecords(readings, range, now)
                record = read
                if (read.text.isEmpty()) words = read.words else choosePlace(recordFileName(now))
            } catch (_: ActivityNotFoundException) {
                words = "This phone has no app that can save a file."
            } finally {
                reading = false
            }
        }
    }

    /** Without a [place] the person chose none. */
    fun finish(place: Uri?) {
        val read = record
        record = null
        if (place == null) return
        if (read == null) {
            words = NOT_WRITTEN
            return
        }
        scope.launch {
            val written = withContext(Dispatchers.IO) { context.write(place, read.text) }
            words = if (written) read.words ?: "Saved." else NOT_WRITTEN
        }
    }
}

@Composable
internal fun SaveRecord(
    readings: List<DiagnosticsReading>,
    range: ReportRange,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val saving = remember(context) { RecordSaving(scope, context) }
    val place = rememberLauncherForActivityResult(CreateDocument(RECORD_TYPE), saving::finish)
    Column(modifier) {
        Action(
            if (saving.reading) "Reading…" else "Save to a file",
            "record-save",
            enabled = !saving.reading,
        ) {
            saving.start(readings, range, System.currentTimeMillis(), place::launch)
        }
        saving.words?.let {
            Caption(
                it,
                Modifier.testTag("record-saved").semantics {
                    liveRegion = LiveRegionMode.Polite
                },
            )
        }
    }
}
