package io.github.wilsonwan.whaleshark

import android.content.ContentResolver
import android.media.MediaDataSource
import android.net.Uri
import android.provider.DocumentsContract
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.CreateDocument
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.MEDIA
import io.github.wilsonwan.whaleshark.protocol.MEDIA_PAGE_BYTES
import io.github.wilsonwan.whaleshark.protocol.MediaPage
import io.github.wilsonwan.whaleshark.protocol.MediaSource
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.io.IOException
import java.io.OutputStream
import kotlinx.coroutines.*

private val endings =
    ("mp3 wav wave flac m4a m4b aac ogg oga opus weba aif aiff wma amr mid midi caf ac3 " +
            "mp4 m4v mov webm mkv ogv avi mpg mpeg wmv 3gp flv m2ts")
        .split(" ")
        .toSet()

internal fun isMediaName(name: String) = name.substringAfterLast('.', "").lowercase() in endings

internal class MediaParts(
    val start: MediaPage,
    private val read: suspend (Long, Int) -> MediaPage?,
) {
    private var from = 0L
    private var bytes = start.data

    private suspend fun page(offset: Long): ByteArray {
        val length = minOf(MEDIA_PAGE_BYTES.toLong(), start.size - offset).toInt()
        val next = read(offset, length) ?: throw IOException()
        if (next.version != start.version || next.size != start.size || next.data.size != length)
            throw IOException()
        return next.data
    }

    suspend fun copy(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
        if (size == 0) return 0
        if (position >= start.size) return -1
        if (position < from || position - from >= bytes.size) {
            bytes = page(position)
            from = position
        }
        val index = (position - from).toInt()
        val count = minOf(size, bytes.size - index)
        bytes.copyInto(buffer, offset, index, index + count)
        return count
    }

    suspend fun save(out: OutputStream) {
        var at = 0L
        while (at < start.size) {
            val data = page(at)
            out.write(data)
            at += data.size
        }
    }
}

/** Writes what [read] gives to the new document [to], or leaves nothing of it and gives false. */
internal suspend fun ContentResolver.saveDocument(
    to: Uri,
    read: suspend () -> MediaParts?,
): Boolean {
    var complete = false
    try {
        val parts = read() ?: return false
        withContext(Dispatchers.IO) {
            (openOutputStream(to) ?: throw IOException()).use { parts.save(it) }
        }
        complete = true
    } catch (_: IOException) {} catch (_: SecurityException) {} finally {
        if (!complete) withContext(NonCancellable + Dispatchers.IO) { discard(to) }
    }
    return complete
}

private fun ContentResolver.discard(document: Uri) {
    try {
        DocumentsContract.deleteDocument(this, document)
    } catch (_: IOException) {} catch (_: RuntimeException) {}
}

private class PlayingFile(private val parts: MediaParts) : MediaDataSource() {
    private val job = Job()

    override fun getSize() = parts.start.size

    @Synchronized
    override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int =
        try {
            runBlocking(job) { parts.copy(position, buffer, offset, size) }
        } catch (failure: CancellationException) {
            throw IOException(failure)
        }

    override fun close() = job.cancel()
}

@Composable
internal fun MediaFile(
    machine: MachineSessions,
    source: MediaSource,
    name: String,
    version: String? = null,
) {
    val connection = machine.link.state.collectAsState().value as? Connected
    if (connection == null || MEDIA !in connection.features || !isMediaName(name)) return
    key(connection, source, version) {
        suspend fun read(at: Long, length: Int, known: String?): MediaPage? {
            val result = machine.actions.media(connection, source, at, length, known)
            return (result as? SessionResult.Success)?.value
        }
        var failed by remember { mutableStateOf(false) }
        var media by remember { mutableStateOf<MediaParts?>(null) }
        LaunchedEffect(Unit) {
            val start = read(0, MEDIA_PAGE_BYTES, version)
            if (start == null || version != null && start.version != version) failed = true
            else media = MediaParts(start) { at, length -> read(at, length, start.version) }
        }
        if (failed) MessageLine("Could not open the file.")
        media?.let { MediaPlayerRow(machine, it, name.substringAfterLast('/')) }
    }
}

@Composable
private fun MediaPlayerRow(machine: MachineSessions, parts: MediaParts, name: String) {
    val data = remember(parts) { PlayingFile(parts) }
    val film = remember(data) { machine.mediaFilms(data) }
    var playing by remember { mutableStateOf(false) }
    var time by remember { mutableLongStateOf(0L) }
    DisposableEffect(film) {
        onDispose {
            data.close()
            film.close()
        }
    }
    LifecycleStartEffect(film) {
        onStopOrDispose {
            playing = false
            film.pause()
        }
    }
    val duration = film.duration.coerceAtLeast(0L)
    val broken = film.broken
    LaunchedEffect(playing, broken) {
        while (playing && !broken) {
            delay(100)
            val at = film.at
            time = at ?: film.duration.coerceAtLeast(0L)
            if (at == null) playing = false
        }
    }
    val resolver = LocalContext.current.applicationContext.contentResolver
    var saving by remember { mutableStateOf(false) }
    var saveFailed by remember { mutableStateOf(false) }
    val save =
        rememberLauncherForActivityResult(CreateDocument("application/octet-stream")) { uri ->
            if (uri != null)
                machine.scope.launch {
                    saving = true
                    saveFailed = false
                    try {
                        saveFailed = !resolver.saveDocument(uri) { parts }
                    } finally {
                        saving = false
                    }
                }
        }
    Column(Modifier.fillMaxWidth()) {
        val size = film.size
        if (!broken && size != null) {
            if (playing) KeepAwake()
            film.Show(
                Modifier.heightIn(max = 240.dp).aspectRatio(size.width.toFloat() / size.height)
            )
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (broken) {
                Text("This phone cannot play this file.", Modifier.weight(1f))
            } else {
                IconAction(
                    if (playing) LineIcons.pause else LineIcons.play,
                    if (playing) "Pause" else "Play",
                    "media-play",
                    enabled = film.prepared,
                ) {
                    if (playing) film.pause()
                    else {
                        if (duration > 0 && time >= duration) {
                            time = 0
                            film.seek(0)
                        }
                        film.play()
                    }
                    playing = !playing
                }
                TimeLine(time, duration, emptyList(), duration > 0, Modifier.weight(1f)) {
                    time = it.coerceIn(0, duration)
                    film.seek(time)
                }
                if (duration > 0)
                    Text(
                        "${momentText(time)} / ${momentText(duration)}",
                        Modifier.padding(horizontal = 6.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        softWrap = false,
                        style = MaterialTheme.typography.bodySmall,
                    )
            }
            IconAction(LineIcons.download, "Save to the phone", "media-save", enabled = !saving) {
                save.launch(name)
            }
        }
        if (saveFailed) MessageLine("Could not save the file.")
    }
}
