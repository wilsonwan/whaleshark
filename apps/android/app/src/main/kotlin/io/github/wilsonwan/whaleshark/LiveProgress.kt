package io.github.wilsonwan.whaleshark

import android.os.Build
import androidx.core.app.NotificationCompat
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.SessionState

internal data class LiveSession(
    val target: NoticeDestination,
    val title: String,
    val project: String,
    val connection: String,
    val status: String,
    val needsYou: Boolean,
)

/** A running session with the time that orders it: when it asked for the person or last moved. */
internal class Timed(val at: Long, val session: LiveSession)

/**
 * What the ongoing notice shows. [sessions] are the running ones without a notice of their own;
 * [done] counts those that stopped running since watching began; [away] has the names of the
 * computers that cannot be reached now, by connection, whose sessions are as last heard.
 */
internal data class Ongoing(
    val sessions: List<LiveSession> = emptyList(),
    val done: Int = 0,
    val names: List<String> = emptyList(),
    val away: Map<String, String> = emptyMap(),
) {
    private val split = sessions.partition { it.target.machine !in away }

    /** Those on the computers that can be reached. */
    val near
        get() = split.first

    /** Every session, with those that can be reached first. */
    val ordered
        get() = split.first + split.second

    /** The one that a tap opens. */
    val lead
        get() = ordered.firstOrNull()

    val asking
        get() = near.count { it.needsYou }
}

internal fun DirectorySnapshot.live(
    machine: String,
    connection: String,
    ids: Set<String>,
): List<Timed> = ids.mapNotNull { id ->
    val row = entities[EntityKey("session", id)]?.let(::sessionRow) ?: return@mapNotNull null
    Timed(
        row.at,
        LiveSession(
            NoticeDestination(machine, id),
            row.title,
            row.project,
            connection,
            row.status.words,
            row.session.state == SessionState.NEEDS_YOU,
        ),
    )
}

internal fun List<Timed>.leading() =
    sortedWith(
            compareByDescending<Timed> { it.session.needsYou }
                .thenByDescending { it.at }
                .thenBy { it.session.target.tag }
        )
        .map { it.session }

private fun Ongoing.line(session: LiveSession) =
    listOfNotNull(
            if (session.target.machine in away) "Reconnecting" else session.status,
            session.project,
            session.connection.takeIf { names.size > 1 },
        )
        .joinToString(" · ")

private val Ongoing.reconnecting
    get() =
        away.values
            .takeIf { it.isNotEmpty() }
            ?.let { names -> "Reconnecting to " + names.joinToString(", ") { it.take(402) } }

internal val Ongoing.title
    get() =
        when {
            near.isEmpty() -> noticeText(reconnecting ?: "Watching sessions", 216)
            near.size == 1 -> noticeText(near.single().title)
            asking == 1 -> "${near.size} sessions, one needs you"
            asking > 1 -> "${near.size} sessions, $asking need you"
            else -> "${near.size} sessions running"
        }

internal val Ongoing.text
    get() =
        when (val lead = lead) {
            null -> noticeText(names.joinToString(", ") { it.take(402) }, 200)
            else ->
                noticeText(
                    listOfNotNull(
                            if (near.size == 1) line(lead) else "${lead.title}: ${line(lead)}",
                            reconnecting.takeIf { near.isNotEmpty() },
                        )
                        .joinToString(" · "),
                    200,
                )
        }

/** The status bar chip, which the system cuts to a few characters. */
internal val Ongoing.chip
    get() =
        when {
            near.isEmpty() && away.isNotEmpty() -> "Offline"
            asking > 0 -> "Needs you"
            else -> "${near.size} running"
        }

internal val Ongoing.progress
    get() = if (done == 0 && sessions.isEmpty()) null else done to done + sessions.size

/**
 * Fills in the ongoing notice. From Android 16 it asks to be shown as a live update with a progress
 * bar of finished sessions; before that it lists the sessions.
 */
internal fun NotificationCompat.Builder.live(
    info: Ongoing,
    promoted: Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA,
): NotificationCompat.Builder {
    setContentTitle(info.title)
    setContentText(info.text)
    setCategory(NotificationCompat.CATEGORY_PROGRESS)
    if (promoted && (info.sessions.isNotEmpty() || info.away.isNotEmpty())) {
        setRequestPromotedOngoing(true)
        setShortCriticalText(info.chip)
        val style = NotificationCompat.ProgressStyle()
        val progress = info.progress
        if (progress == null) style.setProgressIndeterminate(true)
        else {
            repeat(progress.second) {
                style.addProgressSegment(NotificationCompat.ProgressStyle.Segment(1))
            }
            style.setProgress(progress.first)
        }
        setStyle(style)
    } else if (info.sessions.size > 1) {
        val style = NotificationCompat.InboxStyle()
        for (session in info.ordered.take(MAX_LINES)) style.addLine(
            noticeText("${session.title}: ${info.line(session)}", 200)
        )
        if (info.sessions.size > MAX_LINES)
            style.setSummaryText("${info.sessions.size - MAX_LINES} more")
        setStyle(style)
    }
    return this
}

/** Lines an expanded notice shows before the system cuts it. */
private const val MAX_LINES = 5
