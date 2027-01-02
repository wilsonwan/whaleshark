package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import android.graphics.SurfaceTexture
import android.media.MediaPlayer
import android.view.Surface
import android.view.TextureView
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.viewinterop.AndroidView
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/** Android draws nothing for a place after the start of the last picture. */
private const val END_MS = 100L

/** Plays an MP4 file with Android's own player. */
internal class PhoneFilm private constructor(source: (MediaPlayer) -> Unit) : Film {
    constructor(file: File) : this({ it.setDataSource(file.path) })

    constructor(data: android.media.MediaDataSource) : this({ it.setDataSource(data) })

    override var duration by mutableStateOf(0L)
        private set

    private val player = MediaPlayer()
    private var view: TextureView? = null
    private var surface: Surface? = null

    /**
     * Takes the player off a surface and ends it away from the main thread: Android answers those
     * only when the player has stopped reading, which for a file that arrives in parts from a
     * computer can take longer than the phone waits for the app.
     */
    private val leaving = Executors.newSingleThreadExecutor()
    @Volatile private var closed = false
    override var prepared by mutableStateOf(false)
        private set

    private var ended = false
    private var wanted = 0L
    private var plays = false

    override var size by mutableStateOf<IntSize?>(null)
        private set

    override var broken by mutableStateOf(false)
        private set

    override val at: Long?
        get() =
            when {
                broken || ended -> null
                !prepared -> wanted
                else -> {
                    if (duration <= 0) duration = player.duration.toLong()
                    player.currentPosition.toLong()
                }
            }

    init {
        player.setOnPreparedListener {
            duration = it.duration.toLong()
            prepared = true
            seek(wanted)
            if (plays) play()
        }
        player.setOnVideoSizeChangedListener { _, width, height ->
            if (width > 0 && height > 0) size = IntSize(width, height)
        }
        player.setOnCompletionListener {
            ended = true
            plays = false
        }
        player.setOnErrorListener { _, _, _ ->
            broken = true
            true
        }
        try {
            source(player)
            player.prepareAsync()
        } catch (_: IllegalArgumentException) {
            broken = true
        } catch (_: IOException) {
            broken = true
        }
    }

    private val usable
        get() = prepared && !broken

    override fun play() {
        if (ended) return
        plays = true
        if (usable && !player.isPlaying) player.start()
    }

    override fun pause() {
        plays = false
        if (usable && player.isPlaying) player.pause()
    }

    override fun seek(ms: Long) {
        wanted = ms
        if (!usable || duration <= 0) return
        ended = ms >= duration
        val last = (duration - END_MS).coerceAtLeast(0)
        player.seekTo(ms.coerceAtMost(last), MediaPlayer.SEEK_CLOSEST)
    }

    override fun picture(): Bitmap? {
        val shown = view?.takeIf { it.isAvailable } ?: return null
        val size = size ?: return null
        val part = minOf(1f, MAX_STILL_SIDE.toFloat() / maxOf(size.width, size.height))
        return shown.getBitmap(
            (size.width * part).roundToInt().coerceAtLeast(1),
            (size.height * part).roundToInt().coerceAtLeast(1),
        )
    }

    private fun showOn(next: Surface?, left: SurfaceTexture? = null) {
        val last = surface
        surface = next
        if (closed) {
            last?.release()
            next?.release()
            left?.release()
            surface = null
            return
        }
        val shown = view
        leaving.execute {
            try {
                if (!closed) player.setSurface(next)
            } catch (_: IllegalStateException) {}
            last?.release()
            left?.release()
            if (next != null)
                shown?.post { if (surface === next && usable && !player.isPlaying) seek(wanted) }
        }
    }

    private val texture =
        object : TextureView.SurfaceTextureListener {
            override fun onSurfaceTextureAvailable(
                texture: SurfaceTexture,
                width: Int,
                height: Int,
            ) = showOn(Surface(texture))

            override fun onSurfaceTextureSizeChanged(
                texture: SurfaceTexture,
                width: Int,
                height: Int,
            ) = Unit

            override fun onSurfaceTextureDestroyed(texture: SurfaceTexture): Boolean {
                // Kept until the player has left it, so that the player never draws on a freed one.
                showOn(null, texture)
                return false
            }

            override fun onSurfaceTextureUpdated(texture: SurfaceTexture) = Unit
        }

    @Composable
    override fun Show(modifier: Modifier) =
        AndroidView(
            { context ->
                TextureView(context).also {
                    it.surfaceTextureListener = texture
                    view = it
                }
            },
            modifier,
            onRelease = { if (view === it) view = null },
        )

    override fun close() {
        if (closed) return
        broken = true
        closed = true
        val last = surface
        surface = null
        leaving.execute {
            player.release()
            last?.release()
        }
        leaving.shutdown()
    }
}
