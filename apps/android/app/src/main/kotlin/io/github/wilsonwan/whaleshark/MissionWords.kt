package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MISSION_INDEX
import io.github.wilsonwan.whaleshark.protocol.MissionNews
import io.github.wilsonwan.whaleshark.protocol.MissionPart
import io.github.wilsonwan.whaleshark.protocol.PartState
import io.github.wilsonwan.whaleshark.protocol.SessionState

private const val MINUTE = 60_000L
private const val HOUR = 60 * MINUTE
private const val DAY = 24 * HOUR
private const val SEPARATOR = " · "

private fun counted(count: Long, one: String) = if (count == 1L) "1 $one" else "$count ${one}s"

private fun joined(vararg words: String?) =
    words.filterNot { it.isNullOrEmpty() }.joinToString(SEPARATOR)

/** How long something lasts, such as "24 min". */
internal fun lasting(ms: Long) =
    when {
        ms < MINUTE -> "just now"
        ms < HOUR -> "${ms / MINUTE} min"
        ms < DAY -> "${ms / HOUR} h"
        else -> counted(ms / DAY, "day")
    }

internal fun waiting(since: Long, now: Long) =
    lasting(now - since).let { if (now - since < MINUTE) it else "waiting $it" }

internal fun progressWords(done: Long, total: Long) =
    if (total == 0L) "No parts yet" else "$done of ${counted(total, "part")} done"

/** Null while it goes on. */
internal val EntityData.Mission.end
    get() =
        when {
            archivedAt != null -> "Archived"
            reached -> "Goal reached"
            else -> null
        }

/** The title with the picture that the person gave the project. */
internal val EntityData.Mission.name
    get() = "$icon ${title.oneLine()}".trim()

internal enum class PartTone {
    WORKING,
    FAILED,
    DONE,
    NEXT,
}

/** The [session] is the one that works on the part, as far as the directory lists it. */
internal fun MissionPart.tone(session: EntityData.Session?) =
    when (state) {
        PartState.DONE -> PartTone.DONE
        PartState.NEXT -> PartTone.NEXT
        PartState.WORKING,
        PartState.CHECKING ->
            if (session?.state == SessionState.ERROR && session.limitAction == null) PartTone.FAILED
            else PartTone.WORKING
    }

internal fun MissionPart.words(session: EntityData.Session?, now: Long): String {
    val numbers = pulls.joinToString { "#$it" }
    return when (tone(session)) {
        PartTone.DONE -> joined(note, numbers)
        PartTone.NEXT -> note
        PartTone.FAILED -> joined("Stopped with an error", numbers)
        PartTone.WORKING ->
            joined(
                note.ifEmpty { "Being checked".takeIf { state == PartState.CHECKING } },
                session
                    ?.takeIf { it.state == SessionState.WORKING }
                    ?.workingSince
                    ?.let { lasting(now - it) },
                numbers,
            )
    }
}

internal fun MissionNews.words() =
    joined(
            reported.takeIf { it > 0 }?.let { "${counted(it, "session")} reported" },
            merged.takeIf { it > 0 }?.let { "${counted(it, "part")} merged" },
            decided.takeIf { it > 0 }?.let { counted(it, "decision") },
        )
        .ifEmpty { "Update for the coordinator" }

/** Such as "Earlier days · 12 messages", without a count while older ones may be missing. */
internal fun earlierWords(latest: Long, today: Long, messages: Int, older: Boolean): String {
    val time =
        when {
            latest >= today -> "Earlier"
            latest >= today - DAY -> "Yesterday and before"
            else -> "Earlier days"
        }
    return joined(time, counted(messages.toLong(), "message").takeUnless { older || messages == 0 })
}

/** What a file of the memory is called on the page. */
internal fun memoryName(file: String) =
    if (file == MISSION_INDEX) "Memory"
    else file.removeSuffix(".md").replace('-', ' ').replaceFirstChar(Char::uppercase)
