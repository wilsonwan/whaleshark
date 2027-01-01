package io.github.wilsonwan.whaleshark.protocol

import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits as Limits
import kotlinx.serialization.json.*

data class ArchivePlace(val at: Long, val id: String, internal val resume: JsonElement? = null)

data class ArchivedPage(val epoch: String, val sessions: List<Entity>, val next: ArchivePlace?)

data class FetchedSessions(val epoch: String, val sessions: List<Entity>, val missing: List<String>)

internal fun Fields.sessions(max: Int) =
    list("sessions", max = max) {
        if (it.string("kind") != "session") invalid(it.at("kind"), "expected session")
        Entity(
            it.text("id", Limits.MAX_ENTITY_ID_LENGTH),
            it.count("seq"),
            readSession(it.fields("data")),
        )
    }

internal fun readArchived(f: Fields): ArchivedPage {
    val next =
        if (f.required("next") == JsonNull) null
        else
            f.fields("next").let {
                ArchivePlace(
                    it.count("at"),
                    it.text("id", Limits.MAX_ENTITY_ID_LENGTH),
                    it.json["resume"],
                )
            }
    return ArchivedPage(
        f.text("epoch", Limits.MAX_EPOCH_LENGTH),
        f.sessions(Limits.MAX_ARCHIVED_PAGE_SESSIONS),
        next,
    )
}

internal fun readSessions(f: Fields): FetchedSessions {
    val missing = f.array("missing")
    if (missing.size > Limits.MAX_GET_SESSIONS) invalid(f.at("missing"), "too many ids")
    return FetchedSessions(
        f.text("epoch", Limits.MAX_EPOCH_LENGTH),
        f.sessions(Limits.MAX_GET_SESSIONS),
        missing.map { readText(it, f.at("missing"), Limits.MAX_ENTITY_ID_LENGTH) },
    )
}

fun archiveSession(session: String, archived: Boolean, ifUnchanged: Cursor? = null) =
    SessionCall(
        SessionMethods.archive,
        buildJsonObject {
            put("session", entityId(session))
            put("archived", archived)
            checkRevision(ifUnchanged)
        },
    )

fun fitsArchiveQuery(text: String) =
    text.length <= 2 * Limits.MAX_ARCHIVED_QUERY_LENGTH &&
        text.codePointCount(0, text.length) <= Limits.MAX_ARCHIVED_QUERY_LENGTH

fun archiveQuery(text: String) = text.takeIf { nonWhitespace.containsMatchIn(it) }

fun archivedSessions(before: ArchivePlace? = null, query: String? = null) =
    SessionCall(
        SessionMethods.archived,
        buildJsonObject {
            if (before != null)
                putJsonObject("before") {
                    require(before.at in 0..MAX_SAFE_INTEGER)
                    put("at", before.at)
                    put("id", entityId(before.id))
                    before.resume?.let { put("resume", it) }
                }
            if (query != null) {
                require(fitsArchiveQuery(query) && archiveQuery(query) != null)
                put("query", query)
            }
        },
    )

fun getSessions(ids: List<String>) =
    SessionCall(
        SessionMethods.get,
        buildJsonObject {
            require(ids.size in 1..Limits.MAX_GET_SESSIONS && ids.distinct().size == ids.size)
            put("sessions", JsonArray(ids.map { JsonPrimitive(entityId(it)) }))
        },
    )
