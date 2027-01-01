package io.github.wilsonwan.whaleshark

import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.provider.OpenableColumns.DISPLAY_NAME
import android.provider.OpenableColumns.SIZE
import androidx.core.content.FileProvider
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import java.io.File
import java.io.InputStream
import kotlin.time.Duration.Companion.days

class CaptureProvider : FileProvider()

internal fun captureFolder(cache: File): File {
    val cutoff = System.currentTimeMillis() - 1.days.inWholeMilliseconds
    return emptyFolder(cache, "captures") {
        it.name.startsWith("photo-") && it.lastModified() >= cutoff
    }
}

internal fun emptyFolder(cache: File, name: String, keep: (File) -> Boolean = { false }): File =
    cache.resolve(name).apply {
        mkdirs()
        listFiles()?.filterNot(keep)?.forEach { it.deleteRecursively() }
    }

internal fun pastedFile(text: String): PickedFile {
    val bytes = text.encodeToByteArray()
    return PickedFile("Pasted text.txt", bytes.size.toLong(), false, pasted = text) {
        bytes.inputStream()
    }
}

internal class PickedFile(
    val name: String,
    val size: Long,
    val image: Boolean,
    private val cleanup: () -> Unit = {},
    private val verify: () -> Boolean = { true },
    /** From another app's share, which can be read again after it was given up. */
    val shared: Boolean = false,
    val restoredFor: String? = null,
    val waitOn: (String) -> Unit = {},
    val finishShare: (discard: Boolean) -> Unit = {},
    val pasted: String? = null,
    val pageNote: String? = null,
    val pagePicture: ByteArray? = null,
    private val source: () -> InputStream,
) {
    fun open(retry: Boolean = false): InputStream {
        if (retry && !verify()) throw java.io.IOException()
        return source()
    }

    fun release() = cleanup()
}

internal class Selection(
    uris: List<Uri>,
    private val photo: Boolean,
    private val shared: Boolean = false,
) {
    private val excess = uris.size > ProtocolLimits.MAX_MESSAGE_ATTACHMENTS
    private val picks =
        uris.take(ProtocolLimits.MAX_MESSAGE_ATTACHMENTS).map {
            it.takeIf { uri -> uri.toString().length <= 8192 }
        }

    fun read(context: Context): Pair<List<PickedFile>, List<String>> {
        val errors = mutableListOf<String>()
        if (excess) errors.add("Only the first 100 attachments were selected.")
        val files = picks.mapNotNull { uri -> readOne(context, uri, errors) }
        return files to errors
    }

    private fun readOne(context: Context, uri: Uri?, errors: MutableList<String>): PickedFile? {
        var name = ""
        fun reject(reason: String): PickedFile? {
            errors.add(cutMessage(if (name.isEmpty()) reason else "$reason · ${cutMessage(name)}"))
            return null
        }

        if (uri == null) return reject("The attachment address is too long.")
        val provider = uri.authority?.substringAfterLast('@')
        if (
            uri.scheme != "content" ||
                provider.isNullOrBlank() ||
                provider.equals("${context.packageName}.captures", ignoreCase = true) ||
                provider.equals("${context.packageName}.androidx-startup", ignoreCase = true)
        )
            return reject("Choose a file from another app.")
        val resolver = context.contentResolver
        try {
            val columns = arrayOf(DISPLAY_NAME, SIZE)
            val size =
                resolver.query(uri, columns, null, null, null)?.use { cursor ->
                    if (!cursor.moveToFirst()) return@use null
                    val display = cursor.getColumnIndex(DISPLAY_NAME)
                    if (display >= 0) name = cursor.getString(display).orEmpty()
                    val length = cursor.getColumnIndex(SIZE)
                    if (length >= 0 && cursor.getType(length) == Cursor.FIELD_TYPE_INTEGER)
                        cursor.getLong(length)
                    else null
                }
            if (name.isEmpty()) return reject("The attachment has no name.")
            val limit = ProtocolLimits.MAX_ATTACHMENT_NAME_LENGTH
            if (name.length > limit * 2 || name.codePointCount(0, name.length) > limit)
                return reject("Attachment names can have at most $limit characters.")
            if (
                '/' in name ||
                    '\\' in name ||
                    name.startsWith("content:", ignoreCase = true) ||
                    name.startsWith("file:", ignoreCase = true)
            )
                return reject("Choose a file with a name, not a path.")
            if (size == null || size < 0) return reject("Could not read the attachment size.")
            val type = resolver.getType(uri).orEmpty()
            if (type.length > 255) return reject("The attachment media type is too long.")
            return PickedFile(
                name,
                size,
                photo || type.startsWith("image/", ignoreCase = true),
                verify = {
                    resolver.query(uri, arrayOf(SIZE), null, null, null)?.use {
                        val index = it.getColumnIndex(SIZE)
                        it.moveToFirst() &&
                            index >= 0 &&
                            it.getType(index) == Cursor.FIELD_TYPE_INTEGER &&
                            it.getLong(index) == size
                    } == true
                },
                shared = shared,
            ) {
                checkNotNull(resolver.openInputStream(uri))
            }
        } catch (_: Exception) {
            return reject("Could not read the attachment. Attach it again.")
        }
    }
}
