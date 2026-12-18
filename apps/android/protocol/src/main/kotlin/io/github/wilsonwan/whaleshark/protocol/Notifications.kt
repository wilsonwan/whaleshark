package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonObject

data class NoticeRequest(val id: String, val kind: String)

data class SessionNotice(
    val id: String,
    val session: String,
    val cause: String,
    val request: NoticeRequest?,
    val at: Long,
)

data class SentNotification(val epoch: String, val notification: SessionNotice)

data class StandingNotifications(val epoch: String, val notifications: List<SessionNotice>)

private val causePattern = Regex("[a-z]+(?:-[a-z]+)*")

private fun Fields.noticeId() =
    string("id").also {
        if (!requestId.matches(it)) invalid(at("id"), "invalid notification or request id")
    }

private fun readNotice(f: Fields): SessionNotice {
    val cause = f.text("cause", 64)
    if (!causePattern.matches(cause)) invalid(f.at("cause"), "invalid cause")
    f.required("request")
    val request =
        f.nullable("request") { value, path ->
            val fields = Fields(readObject(value, path), path)
            NoticeRequest(fields.noticeId(), fields.text("kind", Limits.MAX_REQUEST_KIND_LENGTH))
        }
    if (cause == "needs-you" && request == null) invalid(f.at("request"), "expected a request")
    return SessionNotice(
        f.noticeId(),
        f.text("session", Limits.MAX_ENTITY_ID_LENGTH),
        cause,
        request,
        f.count("at"),
    )
}

internal fun readStanding(f: Fields) =
    StandingNotifications(
        f.text("epoch", Limits.MAX_EPOCH_LENGTH),
        f.listKept("notifications", max = Limits.MAX_STANDING_NOTIFICATIONS, read = ::readNotice),
    )

fun readSentNotification(data: JsonObject): SentNotification {
    val f = Fields(data, "data")
    return SentNotification(
        f.text("epoch", Limits.MAX_EPOCH_LENGTH),
        readNotice(f.fields("notification")),
    )
}

fun subscribeNotifications() = SessionCall(SessionMethods.notifications, JsonObject(emptyMap()))
