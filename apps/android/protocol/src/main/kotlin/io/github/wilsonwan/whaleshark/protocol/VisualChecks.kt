package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import java.util.Base64
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Sizes are in CSS pixels. [dark] is null for what the app shows itself at that moment. */
data class VisualCheck(
    val session: String,
    val page: String,
    val width: Int,
    val pictureHeight: Int,
    val dark: Boolean?,
)

/** [line] is the line of the page's own HTML, from 1. */
data class VisualError(val text: String, val line: Int?)

sealed interface VisualEnd {
    /** [picture] is a JPEG, one of its pixels to one CSS pixel. */
    class Drawn(val height: Int, val contentWidth: Int, val picture: ByteArray?) : VisualEnd

    enum class Fault(val state: String) : VisualEnd {
        UNRESPONSIVE("unresponsive"),
        STOPPED("stopped"),
        BLOCKED("blocked"),
    }
}

/** What an app saw of a visual. [errors] are the first ones, and [moreErrors] counts the rest. */
class VisualSeen(
    val dark: Boolean,
    val errors: List<VisualError>,
    val moreErrors: Int,
    val end: VisualEnd,
)

/** The checks of a visual that the server asks an app for. */
object VisualChecks {
    const val FEATURE = "visualChecks"
    const val METHOD = "visual.check"
    private const val MAX_PAGE_PIXELS = 1_000_000

    /** Null for a request that breaks the rules of the method. */
    fun read(request: Request): VisualCheck? =
        try {
            val params = Fields(readObject(request.params, "params"), "params")
            VisualCheck(
                params.text("session", Limits.MAX_ENTITY_ID_LENGTH),
                params.string("page").also {
                    if (!pageId.matches(it)) invalid(params.at("page"), "invalid page id")
                },
                params.within("width", 200..1600),
                params.within("pictureHeight", 0..2000),
                params.optional("scheme") { value, path ->
                    when (readString(value, path)) {
                        "light" -> false
                        "dark" -> true
                        else -> invalid(path, "expected light or dark")
                    }
                },
            )
        } catch (_: JsonReadException) {
            null
        }

    private fun Fields.within(key: String, range: IntRange): Int {
        val number = count(key)
        if (number !in range.first.toLong()..range.last.toLong())
            invalid(at(key), "expected an integer from ${range.first} to ${range.last}")
        return number.toInt()
    }

    /** The id of the request that the event cancels, or null for any other event. */
    fun cancelled(event: Event): Long? =
        try {
            if (event.name == "browser.cancel") Fields(event.data, "data").count("id") else null
        } catch (_: JsonReadException) {
            null
        }

    fun reply(id: Long, seen: VisualSeen): Reply =
        Reply.Success(
            id,
            buildJsonObject {
                val end = seen.end
                put("state", if (end is VisualEnd.Fault) end.state else "drawn")
                put("scheme", if (seen.dark) "dark" else "light")
                put("errors", JsonArray(seen.errors.take(Limits.MAX_PAGE_ERRORS).map(::error)))
                put("moreErrors", seen.moreErrors)
                if (end is VisualEnd.Drawn) {
                    put("height", end.height.coerceIn(0, MAX_PAGE_PIXELS))
                    put("contentWidth", end.contentWidth.coerceIn(0, MAX_PAGE_PIXELS))
                    val picture = end.picture?.takeIf { it.size <= Limits.MAX_PICTURE_BYTES }
                    put(
                        "picture",
                        picture?.let { JsonPrimitive(Base64.getEncoder().encodeToString(it)) }
                            ?: JsonNull,
                    )
                }
            },
        )

    private fun error(error: VisualError): JsonObject = buildJsonObject {
        put("text", bounded(error.text))
        error.line?.takeIf { it in 1..MAX_PAGE_PIXELS }?.let { put("line", it) }
    }

    /** Leaves out what is no Unicode text, and reads no more of a long text than it needs. */
    private fun bounded(text: String): String {
        val kept =
            text.take(2 * Limits.MAX_PAGE_ERROR_LENGTH).codePoints().filter {
                it !in 0xd800..0xdfff
            }
        val points = kept.limit(Limits.MAX_PAGE_ERROR_LENGTH.toLong()).toArray()
        return String(points, 0, points.size)
    }

    fun failure(id: Long, code: String = FAILED): Reply {
        val message =
            when (code) {
                ErrorCodes.INVALID_PARAMS -> "Invalid parameters for a check of a visual."
                ErrorCodes.LIMIT_REACHED -> "The app already checks as many visuals as it can."
                ErrorCodes.TIMED_OUT -> "The check of the visual timed out."
                else -> "The app cannot draw a visual now."
            }
        return Reply.Failure(id, ReplyError(code, message))
    }

    private const val FAILED = "failed"
}
