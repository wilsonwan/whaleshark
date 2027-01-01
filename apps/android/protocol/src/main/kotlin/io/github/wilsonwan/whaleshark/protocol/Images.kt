package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import java.util.Base64
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** Says that the server gives the images of a session. */
const val IMAGE_READ = "image-read"

/** Which end of a change an image is taken from. */
enum class ChangeEnd(val wire: String) {
    BEFORE("before"),
    AFTER("after"),
}

/** An image that [session] holds, by what holds it. */
sealed interface ImageSource {
    val session: String

    /** An [attachment] of the person's message [item]. */
    data class Sent(
        override val session: String,
        val item: String,
        val attachment: String,
    ) : ImageSource

    /** The image with this [address] in the Markdown of the agent's message [item]. */
    data class Reply(
        override val session: String,
        val item: String,
        val address: String,
    ) : ImageSource

    /** A file of the working folder, as it was when it was read at [version]. */
    data class File(
        override val session: String,
        val path: String,
        val version: String,
    ) : ImageSource

    /** One end of what `git.diff` compares for [side]. [path] is from the repository's top. */
    data class Change(
        override val session: String,
        val path: String,
        val side: GitSide,
        val end: ChangeEnd,
        val commit: String? = null,
        val comparison: GitComparison? = null,
    ) : ImageSource

    /** A [picture] of the proof [item]. */
    data class Proof(
        override val session: String,
        val item: String,
        val picture: ProofPicture,
    ) : ImageSource
}

/** A page of an image of [size] bytes. [next] is the offset of the page after it, if any. */
class ImagePage(
    val mediaType: String,
    val version: String,
    val size: Int,
    val data: ByteArray,
    val next: Int?,
)

private const val SVG = "image/svg+xml"

private fun String.fits() = codePointCount(0, length) <= Limits.MAX_PATH_LENGTH

/**
 * Asks for a page of the image at [source]: its first, or the one at [offset] of [version]. With
 * [svg] it may be an SVG, which must never be shown as anything but an image.
 */
fun readImage(
    source: ImageSource,
    version: String? = null,
    offset: Int = 0,
    svg: Boolean = false,
) =
    SessionCall(
        SessionMethods.readImage,
        buildJsonObject {
            putJsonObject("source") {
                put("session", entityId(source.session))
                when (source) {
                    is ImageSource.Sent -> {
                        put("kind", "sent")
                        put("item", source.item)
                        put("attachment", source.attachment)
                    }
                    is ImageSource.Reply -> {
                        require(source.address.isNotEmpty() && source.address.fits())
                        put("kind", "reply")
                        put("item", source.item)
                        put("address", source.address)
                    }
                    is ImageSource.File -> {
                        require(validFilePath(source.path))
                        put("kind", "file")
                        put("path", source.path)
                        put("version", source.version)
                    }
                    is ImageSource.Change -> {
                        require(validFilePath(source.path))
                        put("kind", "change")
                        put("path", source.path)
                        put("side", source.side.wire)
                        require(source.comparison == null || source.side == GitSide.BASE)
                        putComparison(source.comparison)
                        if (source.commit != null) put("commit", source.commit)
                        put("end", source.end.wire)
                    }
                    is ImageSource.Proof -> {
                        put("kind", "proof")
                        put("item", source.item)
                        put("picture", source.picture.wire)
                    }
                }
            }
            version?.let {
                require(offset > 0)
                putJsonObject("after") {
                    put("version", it)
                    put("offset", offset)
                }
            }
            if (svg) put("svg", true)
        },
    )

internal fun readImagePage(fields: Fields): ImagePage {
    val type = fields.string("mediaType")
    if (type !in imageTypes && type != SVG) invalid(fields.at("mediaType"), "unknown media type")
    val size = fields.count("size")
    if (size !in 1..Limits.MAX_READ_IMAGE_BYTES)
        invalid(fields.at("size"), "expected an image of the allowed size")
    val encoded = fields.string("data")
    val data =
        encoded
            .takeIf { it.length <= 4 * ((Limits.MAX_IMAGE_PAGE_BYTES + 2) / 3) }
            ?.let { runCatching { Base64.getDecoder().decode(it) }.getOrNull() }
            ?.takeIf { it.isNotEmpty() } ?: invalid(fields.at("data"), "expected a page's bytes")
    val next = fields.orNull("next", ::readCount)
    if (next != null && next !in 1..<size) invalid(fields.at("next"), "expected a later offset")
    return ImagePage(
        type,
        fields.text("version", Limits.MAX_FILE_VERSION_LENGTH),
        size.toInt(),
        data,
        next?.toInt(),
    )
}
