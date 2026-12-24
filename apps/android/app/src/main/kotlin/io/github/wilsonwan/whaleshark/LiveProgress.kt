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
 * What the ongoing notice shows. [sessions] are the running ones without a notice of their own, the
 * one a tap opens first; [done] counts those that stopped running since watching began.
 */
internal data class Ongoing(
    val sessions: List<LiveSession> = emptyList(),
    val done: Int = 0,
    val names: List<String> = emptyList(),
    val reconnecting: String? = null,
) {
    val lead
        get() = sessions.firstOrNull()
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

private fun LiveSession.line(connections: Int) =
    listOfNotNull(status, project, connection.takeIf { connections > 1 }).joinToString(" · ")

internal val Ongoing.title
    get() =
        when {
            reconnecting != null -> "Reconnecting to " + noticeText(reconnecting, 200)
            sessions.size == 1 -> noticeText(sessions.single().title)
            sessions.isEmpty() -> "Watching sessions"
            sessions.any { it.needsYou } -> "${sessions.size} sessions, one needs you"
            else -> "${sessions.size} sessions running"
        }

internal val Ongoing.text
    get() =
        when (val lead = lead) {
            null -> noticeText(names.joinToString(", ") { it.take(402) }, 200)
            else ->
                noticeText(
                    if (sessions.size == 1 && reconnecting == null) lead.line(names.size)
                    else "${lead.title}: ${lead.line(names.size)}",
                    200,
                )
        }

/** The status bar chip, which the system cuts to a few characters. */
internal val Ongoing.chip
    get() =
        when {
            reconnecting != null -> "Offline"
            sessions.any { it.needsYou } -> "Needs you"
            else -> "${sessions.size} running"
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
    if (promoted && (info.sessions.isNotEmpty() || info.reconnecting != null)) {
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
        for (session in info.sessions.take(MAX_LINES)) style.addLine(
            noticeText("${session.title}: ${session.line(info.names.size)}", 200)
        )
        if (info.sessions.size > MAX_LINES)
            style.setSummaryText("${info.sessions.size - MAX_LINES} more")
        setStyle(style)
    }
    return this
}

/** Lines an expanded notice shows before the system cuts it. */
private const val MAX_LINES = 5
