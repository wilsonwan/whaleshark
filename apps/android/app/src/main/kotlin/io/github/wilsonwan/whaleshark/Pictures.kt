package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.IntSize
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.IMAGE_READ
import io.github.wilsonwan.whaleshark.protocol.ImageSource
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/**
 * A picture on a computer. The [stamp] tells apart what the same [source] held at two times, such
 * as before and after an agent drew it again.
 */
internal data class Picture(val source: ImageSource, val name: String, val stamp: String = "")

private data class PictureKey(val source: ImageSource, val stamp: String)

private val Picture.key
    get() = PictureKey(source, stamp)

internal class PictureFile(val data: ByteArray, val type: String)

internal sealed interface PictureRead {
    class Ready(val file: PictureFile) : PictureRead

    class Failed(val words: String) : PictureRead
}

internal sealed interface Drawing {
    data object Waiting : Drawing

    class Shown(val image: ImageBitmap, val size: IntSize) : Drawing

    class Missing(val words: String) : Drawing
}

/** Pictures the person looks at over the whole screen, and which one of them. */
@Stable
internal class Viewing(val pictures: List<Picture>, start: Int) {
    var index by mutableIntStateOf(start)
}

private const val FILE_BYTES = 24 * 1024 * 1024
private const val MAX_DRAWN_BYTES = 64L * 1024 * 1024
private const val MAX_KNOWN_SIZES = 1000
private const val LOADED_AT_ONCE = 3
internal const val NOT_A_PICTURE = "This picture cannot be shown on the phone."

private val pictureTypes = setOf("png", "jpg", "jpeg", "gif", "webp")

private fun ending(path: String) =
    path.substringAfterLast('/').substringAfterLast('.', "").lowercase()

internal fun isPictureName(path: String) = ending(path) in pictureTypes

internal fun isSvgName(path: String) = ending(path) == "svg"

/** The pictures of one computer. Those shown last stay in memory, within fixed bounds. */
@Stable
internal class PictureStore(
    private val machine: MachineSessions,
    private val decode: (ByteArray, PictureRoom) -> DecodedPicture? = ::decodePicture,
) {
    private class Load(val file: Deferred<PictureRead>) {
        var waiting = 0
    }

    private val files =
        object : LruCache<PictureKey, PictureFile>(FILE_BYTES) {
            override fun sizeOf(key: PictureKey, value: PictureFile) = value.data.size
        }
    private val drawings =
        object :
            LruCache<Pair<PictureKey, PictureRoom>, Drawing.Shown>(
                minOf(MAX_DRAWN_BYTES, Runtime.getRuntime().maxMemory() / 8).toInt()
            ) {
            override fun sizeOf(key: Pair<PictureKey, PictureRoom>, value: Drawing.Shown) =
                value.image.width * value.image.height * 4
        }
    private val sizes = LruCache<PictureKey, IntSize>(MAX_KNOWN_SIZES)
    private val loads = mutableMapOf<PictureKey, Load>()
    private val gate = Semaphore(LOADED_AT_ONCE)
    private val decoding = Mutex()
    private var stamps = 0

    var viewing by mutableStateOf<Viewing?>(null)

    val connection
        @Composable get() = machine.link.state.collectAsState().value as? Connected

    /** False when the server on [connection] is too old to give pictures. */
    fun offers(connection: Connected?) = connection == null || IMAGE_READ in connection.features

    /** A new stamp, for a file whose version is not known. */
    fun stamp() = "read-${++stamps}"

    fun view(pictures: List<Picture>, picture: Picture) {
        viewing = Viewing(pictures, pictures.indexOf(picture).coerceAtLeast(0))
    }

    /** The size in the picture's file, when it was drawn before. */
    fun size(picture: Picture): IntSize? = sizes[picture.key]

    fun drawn(picture: Picture, room: PictureRoom): Drawing.Shown? = drawings[picture.key to room]

    suspend fun draw(picture: Picture, room: PictureRoom): Drawing {
        drawn(picture, room)?.let {
            return it
        }
        val file =
            when (val read = read(picture)) {
                is PictureRead.Failed -> return Drawing.Missing(read.words)
                is PictureRead.Ready -> read.file
            }
        val decoded =
            (if (file.type == SVG_TYPE) machine.drawSvg(file.data, room)
            else decoding.withLock { withContext(machine.worker) { decode(file.data, room) } })
                ?: return Drawing.Missing(NOT_A_PICTURE)
        sizes.put(picture.key, decoded.size)
        val shown = Drawing.Shown(decoded.bitmap.asImageBitmap(), decoded.size)
        if (room != fullRoom) drawings.put(picture.key to room, shown)
        return shown
    }

    /**
     * The picture's file. All who ask at the same time share one call, which ends with the last.
     */
    suspend fun read(picture: Picture): PictureRead {
        val key = picture.key
        files[key]?.let {
            return PictureRead.Ready(it)
        }
        val load =
            loads.getOrPut(key) {
                Load(machine.scope.async { gate.withPermit { fetch(key) } })
            }
        load.waiting++
        try {
            return load.file.await()
        } finally {
            load.waiting--
            if (load.waiting == 0 && loads[key] === load) {
                loads.remove(key)
                load.file.cancel()
            }
        }
    }

    /**
     * The picture as other apps can open it. An SVG is a program too, so it leaves the app only as
     * it was drawn.
     */
    suspend fun export(picture: Picture): PictureRead {
        val read = read(picture)
        if (read !is PictureRead.Ready || read.file.type != SVG_TYPE) return read
        return when (val drawn = draw(picture, fullRoom)) {
            is Drawing.Shown ->
                withContext(machine.worker) {
                    val out = ByteArrayOutputStream()
                    drawn.image.asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, out)
                    PictureRead.Ready(PictureFile(out.toByteArray(), "image/png"))
                }
            else -> PictureRead.Failed(NOT_A_PICTURE)
        }
    }

    private suspend fun fetch(key: PictureKey): PictureRead {
        val connection = machine.connection ?: return PictureRead.Failed("Not connected.")
        val first = pages(connection, key.source)
        val result =
            if ((first as? SessionResult.Failure)?.code == "changed") pages(connection, key.source)
            else first
        return when (result) {
            is SessionResult.Failure -> PictureRead.Failed(result.displayMessage())
            is SessionResult.Success -> {
                files.put(key, result.value)
                PictureRead.Ready(result.value)
            }
        }
    }

    private suspend fun pages(
        connection: Connected,
        source: ImageSource,
    ): SessionResult<PictureFile> {
        var data = ByteArray(0)
        var version: String? = null
        var offset = 0
        while (true) {
            val page =
                when (val result = machine.actions.image(connection, source, version, offset)) {
                    is SessionResult.Failure -> return result
                    is SessionResult.Success -> result.value
                }
            if (version == null) data = ByteArray(page.size)
            val end = offset + page.data.size
            if (
                page.size != data.size ||
                    version != null && page.version != version ||
                    end != (page.next ?: page.size)
            )
                return SessionResult.Failure("The server returned an unexpected part of a picture.")
            page.data.copyInto(data, offset)
            if (page.next == null) return SessionResult.Success(PictureFile(data, page.mediaType))
            version = page.version
            offset = end
        }
    }
}

/** Draws [picture] for [room], and again once the computer is connected again. */
@Composable
internal fun PictureStore.drawing(picture: Picture, room: PictureRoom, attempt: Int = 0): Drawing {
    val connection = connection
    var drawing by
        remember(this, picture, room) {
            mutableStateOf<Drawing>(drawn(picture, room) ?: Drawing.Waiting)
        }
    LaunchedEffect(this, picture, room, connection, attempt) {
        if (drawing is Drawing.Shown) return@LaunchedEffect
        val next = draw(picture, room)
        drawing = if (next is Drawing.Missing && connection == null) Drawing.Waiting else next
    }
    return drawing
}
