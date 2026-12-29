package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MISSION_INDEX
import io.github.wilsonwan.whaleshark.protocol.MissionNews

private const val MINUTE = 60_000L
private const val HOUR = 60 * MINUTE
private const val DAY = 24 * HOUR
private const val SEPARATOR = " · "
internal const val JUST_NOW = "just now"

private fun counted(count: Long, one: String) = if (count == 1L) "1 $one" else "$count ${one}s"

private fun joined(vararg words: String?) =
    words.filterNot { it.isNullOrEmpty() }.joinToString(SEPARATOR)

/** How long something lasts, such as "24 min". */
internal fun lasting(ms: Long) =
    when {
        ms < MINUTE -> JUST_NOW
        ms < HOUR -> "${ms / MINUTE} min"
        ms < DAY -> "${ms / HOUR} h"
        else -> counted(ms / DAY, "day")
    }

internal fun waiting(since: Long, now: Long) =
    lasting(now - since).let { if (now - since < MINUTE) it else "waiting $it" }

internal fun progressWords(done: Long, total: Long) =
    if (total == 0L) "No threads yet" else "$done of ${counted(total, "thread")} done"

/** Null while it goes on. */
internal val EntityData.Mission.end
    get() =
        when {
            archivedAt != null -> "Archived"
            reached -> "Goal reached"
            else -> null
        }

/** The title with the emoji that the person gave the project. A line icon is no part of a text. */
internal val EntityData.Mission.name
    get() = projectName(icon, title)

internal fun projectName(icon: String, title: String): String {
    val name = title.oneLine()
    return if (missionPicture(icon) == null) "$icon $name".trim() else name
}

/** How far it is. Null is a project that the list does not have yet. */
internal val EntityData.Mission?.line
    get() = this?.end ?: progressWords(this?.done ?: 0, this?.total ?: 0)

/** Such as "20 or more threads". */
internal fun threadsCounted(count: Int, orMore: Boolean) =
    if (orMore) "$count or more threads" else counted(count.toLong(), "thread")

/** With [about] it counts what is named there, and the sessions without it. */
internal fun MissionNews.words(about: String? = null) =
    joined(
            reported.takeIf { it > 0 }?.let { "${about ?: counted(it, "session")} reported" },
            merged.takeIf { it > 0 }?.let { "${counted(it, "part")} merged" },
            decided.takeIf { it > 0 }?.let { counted(it, "decision") },
        )
        .ifEmpty { "Update for the coordinator" }

/** Such as "Started a thread: Pair a phone". */
internal fun ItemContent.Threads.words(): String {
    val one = threads.size == 1
    val count = if (one) "a thread" else counted(threads.size.toLong(), "thread")
    val sessions = if (one) "a session" else counted(threads.size.toLong(), "session")
    val what =
        when (act) {
            STARTED -> "Started $count"
            SENT -> "Wrote to $count"
            SUGGESTED_ACT -> "Suggested $count"
            MOVED_ACT -> "Moved $sessions into the project"
            LEFT_ACT -> "Took $count out"
            else -> if (one) "Thread" else "Threads"
        }
    return "$what: ${threads.joinToString { it.title }}"
}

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
