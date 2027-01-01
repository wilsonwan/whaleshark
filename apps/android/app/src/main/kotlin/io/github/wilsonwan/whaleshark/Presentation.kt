package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NeedsPersonReason
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.Entity
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

internal data class Status(val words: String, val color: ColorToken) {
    /** The words for where a heading already says that the session needs the person. */
    val short
        get() = words.removePrefix("Needs you: ")
}

internal fun MachineState.status(): Status =
    with(ColorTokens) {
        when (val state = this@status) {
            is MachineState.Connecting ->
                Status(
                    if (state.starting) "The server is starting…" else "Connecting…",
                    statusWorking,
                )
            is MachineState.Connected ->
                Status(
                    "Connected${if (state.throughHub) " through the hub" else ""} · ${state.app.version.oneLine()}",
                    statusDone,
                )
            else -> {
                val refusal = checkNotNull(state.refusal())
                Status(
                    refusal.short,
                    when {
                        refusal.isQuiet -> textMuted
                        refusal.failed -> statusError
                        else -> statusApprBadgeFg
                    },
                )
            }
        }
    }

internal fun MachineState.warnings() =
    when (this) {
        is MachineState.Connected -> changedHostKeys
        is MachineState.NeedsPerson -> listOfNotNull(reason as? NeedsPersonReason.HostKeyChanged)
        else -> emptyList()
    }

internal fun EntityData.Session.status(): Status =
    with(ColorTokens) {
        when (state) {
            SessionState.IDLE -> Status("Idle", textMuted)
            SessionState.STOPPED -> Status("Stopped", textMuted)
            SessionState.DONE -> Status("Done", statusDone)
            SessionState.WORKING -> Status("Working", statusWorking)
            SessionState.ERROR -> Status("Error", statusError)
            SessionState.NEEDS_YOU ->
                Status(
                    when (request?.kind) {
                        null -> "Needs you"
                        "approval" -> "Needs you: Approval"
                        "question" -> "Needs you: Question"
                        "trust" -> "Needs you: Trust"
                        "secret" -> "Needs you: Secret"
                        else -> "Needs you: Request"
                    },
                    statusApprBadgeFg,
                )
        }
    }

/** What the session itself says about how it goes, in one line. */
internal fun EntityData.Session.saying() = line?.text?.oneLine() ?: sentence()

/** What an older server, which sends no line, still tells about a session. */
private fun EntityData.Session.sentence() =
    when (state) {
        SessionState.NEEDS_YOU ->
            when (request?.kind) {
                "approval" -> "Asks for an approval"
                "question" -> "Has a question for you"
                "trust" -> "Asks if you trust the folder"
                "secret" -> "Asks for a secret"
                else -> "Needs you"
            }
        SessionState.ERROR -> "Failed"
        else -> hold?.let { "In the background: ${it.reason}" }
    }

/** The one mark at the end of a row. */
internal enum class RowMark {
    NEEDS_YOU,
    WORKING,
    BACK,
    NEW,
    TIME,
}

internal data class SessionRow(
    val id: String,
    val session: EntityData.Session,
    val project: String,
    val folder: String? = null,
    val revision: Long = 0,
    /** How many of its subagents run in sessions of their own. */
    val subagents: Int = 0,
    val run: RunOf? = null,
    val owner: SessionOwner? = null,
    /** Stands in a search for its title, as the name of its thread. */
    val name: String? = null,
    /** Says in a search what it belongs to, as the name of its project. */
    val place: String? = null,
) {
    val belongs
        get() = place ?: owner?.label

    val title =
        with(name ?: session.title) {
            val end =
                if (length > 400 || codePointCount(0, length) > 200) offsetByCodePoints(0, 200)
                else length
            substring(0, end).oneLine().ifEmpty { "New session" }
        }
    val isolatedTitle =
        "\u2068${title.filterNot { it in '\u2066'..'\u2069' || it in '\u202a'..'\u202e' || it == '\u2029' }}\u2069"
    val status = session.status()
    val linked = session.linked()
    val background = session.hold?.let { "In the background: ${it.reason}" }

    /** What goes on in the session, in one sentence, or null when there is nothing to say. */
    val sentence = session.runningBelow() ?: session.saying()
    val mark =
        when {
            session.state == SessionState.NEEDS_YOU -> RowMark.NEEDS_YOU
            session.state == SessionState.WORKING -> RowMark.WORKING
            session.back -> RowMark.BACK
            session.unread -> RowMark.NEW
            subagents > 0 -> RowMark.WORKING
            else -> RowMark.TIME
        }

    private fun EntityData.Session.runningBelow() =
        if (state == SessionState.WORKING || state == SessionState.NEEDS_YOU) null
        else runningSubagents(subagents)

    fun agentName(agents: AgentList?) = agents?.name(session.agent) ?: session.agent

    fun label(
        agent: String,
        watch: String? = session.pullRequest?.watch?.state,
        withProject: Boolean = true,
    ) =
        listOfNotNull(
                isolatedTitle,
                belongs,
                project.takeIf { withProject },
                agent,
                status.words,
            )
            .joinToString() +
            (session.line?.let { ", ${revealHidden(it.text).text}" } ?: "") +
            (session.runningBelow()?.let { ", $it" } ?: "") +
            (linked?.takeUnless { it.issuesOnly || session.links == null }?.let { ", ${it.label}" }
                ?: "") +
            (session.pullRequest
                ?.takeIf { linked?.count == 1L }
                ?.let {
                    ", #${it.number}" +
                        when (watch) {
                            "on" -> ", watched"
                            "paused" -> ", watch paused"
                            else -> ""
                        }
                } ?: "") +
            (if (session.back) ", back from snooze" else if (session.unread) ", unread" else "") +
            (if (session.pinnedAt != null) ", pinned" else "") +
            (if (session.neverAutoArchive) ", never archive automatically" else "") +
            (session.hold?.let { ", working in the background: ${revealHidden(it.reason).text}" }
                ?: "")

    val announcement
        get() = "$isolatedTitle ${status.words.replaceFirstChar { it.lowercase() }}"

    val at =
        if (session.state == SessionState.NEEDS_YOU) session.request?.at ?: session.lastActivity
        else session.lastActivity
}

internal fun DirectorySnapshot.sessionRow(entity: Entity): SessionRow? {
    val session = entity.data as? EntityData.Session ?: return null
    val project = entities[EntityKey("project", session.project)]?.data as? EntityData.Project
    return SessionRow(
        entity.id,
        session,
        project?.name?.oneLine() ?: "Unknown folder",
        project?.path,
        if (session.archivedAt == null && session.pullRequest != null) entity.seq else 0,
        run = runOf(entity.id),
        owner = ownerOf(entity.id),
    )
}

/** The person's own sessions, which every list of them starts from, or [all] of them. */
internal fun DirectorySnapshot.sessions(all: Boolean = false) =
    entities.values
        .mapNotNull(::sessionRow)
        .filter { all || it.owner == null }
        .sortedWith(compareByDescending<SessionRow> { it.session.movedAt }.thenBy { it.id })

internal fun ago(at: Long, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
    val minutes = (now - at) / 60000
    return when {
        minutes < 1 -> "now"
        minutes < 60 -> "${minutes}m"
        minutes < 1440 -> "${minutes/60}h"
        minutes < 7 * 1440 -> "${minutes/1440}d"
        else -> dayOf(at, now, zone)
    }
}

/** Such as "yesterday", "3 days ago" or "last week", and a date for what is longer ago. */
internal fun daysAgo(at: Long, now: Long, zone: ZoneId = ZoneId.systemDefault()): String {
    fun day(time: Long) = Instant.ofEpochMilli(time).atZone(zone).toLocalDate()
    val days = ChronoUnit.DAYS.between(day(at), day(now))
    return when {
        days < 1 -> "today"
        days == 1L -> "yesterday"
        days < 7 -> "$days days ago"
        days < 14 -> "last week"
        else -> dayOf(at, now, zone)
    }
}

private fun dayOf(at: Long, now: Long, zone: ZoneId): String {
    val date = Instant.ofEpochMilli(at).atZone(zone)
    val year = Instant.ofEpochMilli(now).atZone(zone).year
    return date.format(
        DateTimeFormatter.ofPattern(
            if (year == date.year) "d MMM" else "d MMM yyyy",
            Locale.ENGLISH,
        )
    )
}
