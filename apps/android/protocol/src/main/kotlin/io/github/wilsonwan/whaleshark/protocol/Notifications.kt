package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.JsonObject

data class NoticeRequest(val id: String, val kind: String)

/** Servers send notices about guest links only to an app that announces this. */
const val GUEST_NOTICES = "guest-notices"

/** Servers send notices about what changed on them only to an app that announces this. */
const val CHANGE_NOTICES = "change-notices"

enum class NoticeAbout {
    SESSION,
    AUTOMATION,
    GUEST,
    CHANGE,
}

/** What a notice is about, and the id of it. */
data class NoticeSubject(val id: String, val about: NoticeAbout = NoticeAbout.SESSION) {
    val automation
        get() = about == NoticeAbout.AUTOMATION

    /** A link that lets a guest watch a session, or the switch of all of them. */
    val guest
        get() = about == NoticeAbout.GUEST

    /** Something that changed on the computers. Each one that tells of the same has the same id. */
    val change
        get() = about == NoticeAbout.CHANGE

    /** Whether its notices have words of their own, and nothing that happens later ends them. */
    val spoken
        get() = guest || change
}

data class SessionNotice(
    val id: String,
    val subject: NoticeSubject,
    val cause: String,
    val request: NoticeRequest?,
    val at: Long,
    /** The words of a notice about guests or a change, one visible line each. Else null. */
    val title: String? = null,
    val text: String? = null,
    /** The app in which the person did it, as [SettingStamp.by] begins, or null. */
    val by: String? = null,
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

private val guestId = Regex("[A-Za-z0-9_-]{1,40}")
private val changeId = Regex("[A-Za-z0-9_-]{1,64}")
private val appId = Regex("[0-9a-f]{12}")
private const val MAX_TITLE_LENGTH = 200
private const val MAX_LINE_LENGTH = 160
private val causePattern = Regex("[a-z]+(?:-[a-z]+)*")

/** The change that a device was let in, by its public [key] in base64. */
fun deviceChange(key: String) =
    NoticeSubject(
        "device-" + key.replace('+', '-').replace('/', '_').trimEnd('='),
        NoticeAbout.CHANGE,
    )

internal fun Fields.noticeId() =
    string("id").also {
        if (!requestId.matches(it)) invalid(at("id"), "invalid notification or request id")
    }

/** The id of a request, or that of an ask of a mission. */
private fun Fields.askId() =
    string("id").also {
        if (!requestId.matches(it) && !isMissionId(it)) invalid(at("id"), "invalid request id")
    }

internal fun Fields.subject(): NoticeSubject {
    if ("guest" in json) {
        presentIf("session", false)
        presentIf("schedule", false)
        return NoticeSubject(matching("guest", guestId), NoticeAbout.GUEST)
    }
    if ("change" in json) {
        presentIf("session", false)
        presentIf("schedule", false)
        return NoticeSubject(matching("change", changeId), NoticeAbout.CHANGE)
    }
    if ("schedule" !in json) return NoticeSubject(text("session", Limits.MAX_ENTITY_ID_LENGTH))
    presentIf("session", false)
    val id = string("schedule")
    if (!isScheduleId(id)) invalid(at("schedule"), "expected an automation id")
    return NoticeSubject(id, NoticeAbout.AUTOMATION)
}

internal fun readNotice(f: Fields): SessionNotice {
    val cause = f.text("cause", 64)
    if (!causePattern.matches(cause)) invalid(f.at("cause"), "invalid cause")
    f.required("request")
    val request =
        f.nullable("request") { value, path ->
            val fields = Fields(readObject(value, path), path)
            NoticeRequest(fields.askId(), fields.text("kind", Limits.MAX_REQUEST_KIND_LENGTH))
        }
    if (cause == "needs-you" && request == null) invalid(f.at("request"), "expected a request")
    val subject = f.subject()
    return SessionNotice(
        f.noticeId(),
        subject,
        cause,
        request,
        f.count("at"),
        if (subject.spoken && "title" in f.json) f.plainName("title", MAX_TITLE_LENGTH) else null,
        if (subject.spoken && "text" in f.json) f.plainName("text", MAX_LINE_LENGTH) else null,
        if ("by" in f.json) f.matching("by", appId) else null,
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
