package io.github.wilsonwan.whaleshark.protocol

import java.util.Base64
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

const val MEDIA = "media"
const val MEDIA_PAGE_BYTES = 262144

sealed interface MediaSource {
    data class File(val session: String, val path: String) : MediaSource

    data class Upload(val attachment: String) : MediaSource

    /** A file of [MissionLibrary], also one that is removed. */
    data class Kept(val mission: String, val file: String) : MediaSource
}

class MediaPage(val version: String, val size: Long, val data: ByteArray)

fun readMedia(
    source: MediaSource,
    offset: Long,
    length: Int,
    version: String? = null,
): SessionCall<MediaPage> {
    require(offset >= 0 && length in 1..MEDIA_PAGE_BYTES)
    return SessionCall(
        SessionMethods.readMedia,
        buildJsonObject {
            putJsonObject("source") {
                when (source) {
                    is MediaSource.File -> {
                        require(validFilePath(source.path))
                        put("session", entityId(source.session))
                        put("path", source.path)
                    }
                    is MediaSource.Upload -> put("attachment", source.attachment)
                    is MediaSource.Kept -> {
                        require(isMissionId(source.mission) && isMissionId(source.file))
                        put("mission", source.mission)
                        put("file", source.file)
                    }
                }
            }
            put("offset", offset)
            put("length", length)
            if (version != null) put("version", version)
        },
    )
}

internal fun readMediaPage(fields: Fields): MediaPage {
    val size = fields.count("size")
    val data =
        fields
            .string("data")
            .takeIf { it.length <= 4 * ((MEDIA_PAGE_BYTES + 2) / 3) }
            ?.let { runCatching { Base64.getDecoder().decode(it) }.getOrNull() }
            ?.takeIf { it.size <= MEDIA_PAGE_BYTES && it.size <= size }
            ?: invalid(fields.at("data"), "expected a page's bytes")
    return MediaPage(fields.text("version", ProtocolLimits.MAX_FILE_VERSION_LENGTH), size, data)
}
