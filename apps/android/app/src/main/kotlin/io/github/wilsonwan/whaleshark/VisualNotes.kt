package io.github.wilsonwan.whaleshark

import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
import android.app.ApplicationExitInfo.*
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.AtomicFile
import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.time.Duration.Companion.milliseconds
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** How long the main thread gives no answer before it counts as held. Android itself waits 5 s. */
private val heldTime = 4.seconds
/** How long it has to answer again before it counts as free. A page can hold it frame by frame. */
private val freeTime = 2.seconds
private val beat = 500.milliseconds
/** The most visuals that are kept as ones that stopped the app. */
internal const val MAX_STOPPED = 20
private const val MAX_NOTE_BYTES = 16_384L

/**
 * One version of a visual. The [version] is the number that the server gives, or the negative time
 * of the last change where the server is too old to give one.
 */
internal data class VisualKey(val session: String, val page: String, val version: Long)

/** What Android says of the end of a process. */
internal class ProcessEnd(val reason: Int, val importance: Int)

/**
 * Whether the visuals that were appearing brought the app down. [held] says that the main thread
 * gave no answer at the end. [end] is null when Android says nothing of it.
 */
internal fun broughtDown(held: Boolean, end: ProcessEnd?): Boolean =
    when (end?.reason) {
        REASON_CRASH,
        REASON_CRASH_NATIVE,
        REASON_LOW_MEMORY -> held || end.importance <= IMPORTANCE_VISIBLE
        null,
        REASON_UNKNOWN,
        REASON_ANR,
        REASON_SIGNALED,
        REASON_USER_REQUESTED,
        REASON_USER_STOPPED -> held
        else -> false
    }

/** How the process [pid] ended that ran at the time [since]. */
internal fun Context.processEnd(pid: Int, since: Long): ProcessEnd? =
    getSystemService(ActivityManager::class.java)
        .getHistoricalProcessExitReasons(null, pid, 1)
        .firstOrNull { it.timestamp >= since }
        ?.let { ProcessEnd(it.reason, it.importance) }

/**
 * Notes on the phone which visuals are appearing, so that the next start of the app knows which of
 * them it did not survive. All of it happens on the [worker], which runs one thing at a time, and
 * goes on while the main thread is held. The [folder] is asked for there too.
 */
internal class VisualNotes(
    folder: () -> File,
    private val scope: CoroutineScope,
    private val worker: CoroutineDispatcher = Dispatchers.IO.limitedParallelism(1),
    private val main: (Runnable) -> Unit = { Handler(Looper.getMainLooper()).post(it) },
    private val pid: Int = Process.myPid(),
    private val now: () -> Long = System::currentTimeMillis,
    private val end: (pid: Int, since: Long) -> ProcessEnd?,
) {
    private val file by lazy { AtomicFile(File(folder(), "visual-notes")) }
    private val stopped = linkedSetOf<VisualKey>()
    private val appearing = linkedSetOf<VisualKey>()
    private var since = 0L
    private var held = false
    private var loaded = false
    private var watching: Job? = null

    /** Whether the app did not survive the visual, and it was not shown since. */
    suspend fun stopped(visual: VisualKey): Boolean =
        withContext(worker) {
            load()
            visual in stopped
        }

    /** Returns once the note is on disk, or cannot be written. */
    suspend fun appears(visual: VisualKey) = withContext(worker) { add(visual) }

    /** Notes a visual that appears again in another place. */
    fun appearsAgain(visual: VisualKey) {
        scope.launch(worker) { add(visual) }
    }

    /** The app survived the visual. */
    fun drawn(visual: VisualKey) {
        scope.launch(worker) {
            load()
            if (appearing.remove(visual) or stopped.remove(visual)) write()
        }
    }

    /** The visual no longer appears. */
    fun gone(visual: VisualKey) {
        scope.launch(worker) {
            load()
            if (appearing.remove(visual)) write()
        }
    }

    private fun add(visual: VisualKey) {
        load()
        if (!appearing.add(visual)) return
        if (appearing.size == 1) since = now()
        write()
        if (watching?.isActive != true) watching = scope.launch(worker) { watch() }
    }

    private suspend fun watch() {
        var asked: AtomicBoolean? = null
        var silent = 0
        var answers = 0
        while (appearing.isNotEmpty()) {
            val answered = asked ?: AtomicBoolean().also { main { it.set(true) } }
            delay(beat)
            // The app may be frozen in between, so beats count and not the time that passed.
            if (answered.get()) {
                silent = 0
                answers++
            } else {
                silent++
                answers = 0
            }
            asked = answered.takeUnless { it.get() }
            val holds = if (held) beat * answers < freeTime else beat * silent >= heldTime
            if (holds == held) continue
            held = holds
            if (appearing.isNotEmpty()) write()
        }
        held = false
    }

    private fun load() {
        if (loaded) return
        loaded = true
        val note = read() ?: return
        note.stopped.takeLast(MAX_STOPPED).toCollection(stopped)
        if (note.visuals.isEmpty()) return
        if (broughtDown(note.held, end(note.pid, note.since))) {
            stopped += note.visuals
            while (stopped.size > MAX_STOPPED) stopped.remove(stopped.first())
        }
        write()
    }

    private class Note(
        val stopped: List<VisualKey>,
        val visuals: List<VisualKey>,
        val pid: Int,
        val since: Long,
        val held: Boolean,
    )

    private fun read(): Note? =
        try {
            if (file.baseFile.length() > MAX_NOTE_BYTES) null
            else
                JSONObject(file.readFully().decodeToString()).run {
                    Note(
                        getJSONArray("stopped").visuals(),
                        getJSONArray("appearing").visuals(),
                        getInt("pid"),
                        getLong("since"),
                        getBoolean("held"),
                    )
                }
        } catch (_: IOException) {
            null
        } catch (_: JSONException) {
            null
        }

    private fun write() {
        if (stopped.isEmpty() && appearing.isEmpty()) return file.delete()
        val note =
            JSONObject()
                .put("stopped", stopped.json())
                .put("appearing", appearing.json())
                .put("pid", pid)
                .put("since", since)
                .put("held", held)
        try {
            val output = file.startWrite()
            try {
                output.write(note.toString().encodeToByteArray())
                file.finishWrite(output)
            } catch (e: IOException) {
                file.failWrite(output)
                throw e
            }
        } catch (_: IOException) {
            file.delete()
        }
    }
}

private fun JSONArray.visuals() =
    List(length()) { getJSONArray(it) }
        .map { VisualKey(it.getString(0), it.getString(1), it.getLong(2)) }

private fun Set<VisualKey>.json() =
    JSONArray(map { JSONArray(listOf(it.session, it.page, it.version)) })
