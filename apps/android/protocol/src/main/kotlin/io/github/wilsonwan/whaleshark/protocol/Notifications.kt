package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonObject

data class NoticeRequest(val id: String, val kind: String)

/** What a notice is about: a session, or with [automation] an automation. */
data class NoticeSubject(val id: String, val automation: Boolean = false)

data class SessionNotice(
    val id: String,
    val subject: NoticeSubject,
    val cause: String,
    val request: NoticeRequest?,
    val at: Long,
) {
    constructor(
        id: String,
        session: String,
        cause: String,
        request: NoticeRequest?,
        at: Long,
    ) : this(id, NoticeSubject(session), cause, request, at)
}

data class SentNotification(val epoch: String, val notification: SessionNotice)

data class StandingNotifications(val epoch: String, val notifications: List<SessionNotice>)

private val causePattern = Regex("[a-z]+(?:-[a-z]+)*")

internal fun Fields.noticeId() =
    string("id").also {
        if (!requestId.matches(it)) invalid(at("id"), "invalid notification or request id")
    }

internal fun Fields.subject(): NoticeSubject {
    if ("schedule" !in json) return NoticeSubject(text("session", Limits.MAX_ENTITY_ID_LENGTH))
    presentIf("session", false)
    val id = string("schedule")
    if (!isScheduleId(id)) invalid(at("schedule"), "expected an automation id")
    return NoticeSubject(id, automation = true)
}

internal fun readNotice(f: Fields): SessionNotice {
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
        f.subject(),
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
