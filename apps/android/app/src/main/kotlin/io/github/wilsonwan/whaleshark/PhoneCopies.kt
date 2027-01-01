package io.github.wilsonwan.whaleshark

import android.graphics.Bitmap
import android.graphics.ImageDecoder
import io.github.wilsonwan.whaleshark.protocol.*
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.util.UUID
import kotlin.math.roundToInt
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

internal fun pictureBudget(sizes: List<Long>, remaining: Long, maximum: Int): Long {
    var room = remaining
    for ((index, size) in sizes.sorted().withIndex()) {
        val share = room / (sizes.size - index)
        if (size > share) return minOf(share, maximum.toLong())
        room -= size
    }
    return maximum.toLong()
}

internal class PhoneCopies(folder: () -> File) {
    private val folder by lazy(folder)

    private val preparing = Semaphore(2)

    private fun capabilities(machine: String) =
        folder.resolve(draftFileName(DraftKey(machine, null)))

    fun remember(machine: String, agents: List<Agent>, large: Boolean) {
        folder.mkdirs()
        val data = buildJsonObject {
            put("large", large)
            putJsonArray("agents") {
                for (agent in agents) addJsonObject {
                    put("id", agent.id)
                    put("images", agent.images)
                    put("files", agent.files)
                }
            }
        }
        capabilities(machine).writeAtOnce(data.toString())
    }

    fun previous(machine: String): Pair<Boolean, List<Agent>>? =
        try {
            val data = Json.parseToJsonElement(capabilities(machine).readText()).jsonObject
            val agents =
                data.getValue("agents").jsonArray.map {
                    val row = it.jsonObject
                    val id = row.needed("id")
                    Agent(
                        id,
                        id,
                        AgentState.UNKNOWN,
                        null,
                        null,
                        emptyList(),
                        false,
                        images = row.text("images") == "true",
                        files = row.text("files") == "true",
                    )
                }
            (data.text("large") == "true") to agents
        } catch (_: Exception) {
            null
        }

    fun clean(keep: Set<String>) {
        for (file in folder.listFiles().orEmpty()) {
            if (file.extension == "part" || file.name.length == 73 && file.name !in keep)
                file.delete()
        }
    }

    fun file(token: String): File {
        require(token.length == 73 && token.all { it in "0123456789abcdef-" })
        return folder.resolve(token)
    }

    fun source(saved: SavedFile): PickedFile {
        val item = saved.attachment
        return PickedFile(item.name, item.size, item.kind == AttachmentKind.IMAGE) {
            val copy = file(checkNotNull(saved.local))
            if (!copy.isFile || copy.length() != item.size) throw IOException()
            copy.inputStream()
        }
    }

    suspend fun prepare(
        machine: MachineSessions,
        key: DraftKey,
        source: PickedFile,
        budget: Long,
    ): SavedFile = preparing.withPermit {
        withContext(machine.worker) {
            if (!folder.isDirectory && !folder.mkdirs() && !folder.isDirectory) throw IOException()
            val id = UUID.randomUUID()
            val token = draftFileName(key).removeSuffix(".json") + "-" + id
            val destination = file(token)
            val temporary = folder.resolve("$token.part")
            try {
                source.open().use { input ->
                    temporary.outputStream().use { output ->
                        var left = source.size
                        val bytes = ByteArray(65536)
                        while (left > 0) {
                            currentCoroutineContext().ensureActive()
                            val count =
                                input.read(bytes, 0, minOf(left, bytes.size.toLong()).toInt())
                            if (count <= 0) throw IOException()
                            output.write(bytes, 0, count)
                            left -= count
                        }
                        if (input.read() != -1) throw IOException()
                        output.fd.sync()
                    }
                }
                if (source.image && source.size > budget) {
                    if (!resize(temporary, destination, budget))
                        throw PictureRefused(
                            "Choose a still picture that fits in $budget bytes. Animations are kept intact."
                        )
                } else if (!temporary.renameTo(destination)) throw IOException()
                SavedFile(
                    Attachment("phone-$id", source.kind, source.name, destination.length(), null),
                    -1,
                    local = token,
                )
            } finally {
                temporary.delete()
            }
        }
    }
}

internal class PictureRefused(message: String) : IOException(message)

/** The four bytes of a PNG chunk name as text. */
private fun Int.tag() =
    String(ByteArray(4) { (this ushr (24 - 8 * it)).toByte() }, Charsets.ISO_8859_1)

private fun File.animatedPng(): Boolean =
    RandomAccessFile(this, "r").use { data ->
        if (length() < 8 || data.readInt().tag() != "\u0089PNG") return false
        data.seek(8)
        while (data.filePointer + 12 <= length()) {
            val count = data.readInt()
            if (count < 0) return true
            when (data.readInt().tag()) {
                "acTL" -> return true
                "IDAT" -> return false
            }
            data.seek(data.filePointer + count + 4)
        }
        true
    }

internal fun phonePicture(file: File, side: Int, still: Boolean = false): Bitmap =
    ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
        if (still && info.isAnimated) throw PictureRefused("An animation cannot be resized.")
        val size = info.size
        val scale = side.toDouble() / maxOf(size.width, size.height)
        if (scale < 1)
            decoder.setTargetSize(
                (size.width * scale).roundToInt().coerceAtLeast(1),
                (size.height * scale).roundToInt().coerceAtLeast(1),
            )
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    }

private fun resize(source: File, destination: File, budget: Long): Boolean {
    if (source.animatedPng()) return false
    var side = 3072
    while (side > 0) {
        val picture = phonePicture(source, side, still = true)
        try {
            destination.outputStream().use {
                if (!picture.compress(Bitmap.CompressFormat.JPEG, 88, it)) throw IOException()
                it.fd.sync()
            }
            if (destination.length() <= budget) return true
            side = minOf(side, maxOf(picture.width, picture.height)) * 3 / 4
        } finally {
            picture.recycle()
        }
    }
    return false
}
