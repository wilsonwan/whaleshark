package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

private const val MOST_VIDEOS = 3

internal sealed interface VideoRead {
    /** So many bytes are here. Without a connection it is not [moving], and goes on by itself. */
    data class Loading(val received: Long, val moving: Boolean) : VideoRead

    class Ready(val file: File) : VideoRead

    class Failed(val words: String) : VideoRead
}

/** The videos of proofs that were looked at last, in the [folder]. Use it on the main thread. */
internal class ProofVideos(private val folder: suspend () -> File) {
    private class Kept(val file: File) {
        val turn = Mutex()
    }

    private val videos = LinkedHashMap<List<String>, Kept>()

    fun copies() = videos.values.associate { it.file to it.turn }

    /** Reads the video of [size] bytes, and goes on where an earlier call ended. */
    suspend fun read(
        machine: MachineSessions,
        session: String,
        item: String,
        size: Long,
        progress: (VideoRead.Loading) -> Unit,
    ): VideoRead =
        try {
            val kept = keep(listOf(machine.machineId, session, item))
            kept.turn.withLock {
                withContext(machine.worker) {
                    val problem =
                        FileOutputStream(kept.file, true).use { output ->
                            machine.readParts(
                                size,
                                kept.file.length(),
                                machine.clock,
                                { connection, offset, length ->
                                    machine.actions.proofs.video(
                                        connection,
                                        session,
                                        item,
                                        offset,
                                        length,
                                    )
                                },
                                { received, moving ->
                                    progress(VideoRead.Loading(received, moving))
                                },
                                output::write,
                            )
                        }
                    if (problem == null) VideoRead.Ready(kept.file) else VideoRead.Failed(problem)
                }
            }
        } catch (_: IOException) {
            VideoRead.Failed("This phone could not store the video.")
        }

    private suspend fun keep(key: List<String>): Kept {
        val folder = folder()
        val kept =
            videos.remove(key)
                ?: Kept(
                    withContext(Dispatchers.IO) {
                        folder.mkdirs()
                        File.createTempFile("video", ".mp4", folder)
                    }
                )
        videos[key] = kept
        while (videos.size > MOST_VIDEOS) videos.remove(videos.keys.first())?.file?.delete()
        return kept
    }
}

/** Whether the sentences of a video are read aloud. The choice stays on this phone. */
@Stable
internal class ProofSound(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("proofs", scope, context, io)

    var on by mutableStateOf(true)
        private set

    suspend fun load() {
        on = store.read { it.getBoolean(SOUND, true) } ?: true
    }

    fun choose(on: Boolean) {
        this.on = on
        store.save { putBoolean(SOUND, on) }
    }

    private companion object {
        const val SOUND = "sound"
    }
}
