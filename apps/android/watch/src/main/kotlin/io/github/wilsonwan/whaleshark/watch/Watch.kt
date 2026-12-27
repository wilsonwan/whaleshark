package io.github.wilsonwan.whaleshark.watch

import io.github.wilsonwan.whaleshark.protocol.*

private const val AUTOMATION_FAILED = "automation-failed"

const val HOUR = 3_600_000L
private const val REACH = 120_000L

fun DirectorySnapshot.sessionData(id: String) = session(id)?.data as? EntityData.Session

operator fun DirectorySnapshot.contains(subject: NoticeSubject) =
    when (subject.about) {
        NoticeAbout.SESSION -> session(subject.id) != null
        NoticeAbout.AUTOMATION -> schedule(subject.id) != null
        NoticeAbout.GUEST,
        NoticeAbout.CHANGE -> true
    }

fun watched(snapshot: DirectorySnapshot, wall: Long): Set<String> = buildSet {
    for (entity in snapshot.entities.values) {
        val row = entity.data as? EntityData.Session ?: continue
        if (
            row.archivedAt == null &&
                (row.snoozedUntil ?: 0) <= wall &&
                (row.state == SessionState.WORKING || row.state == SessionState.NEEDS_YOU)
        )
            add(entity.id)
    }
}

class Watch {
    var sessions: Set<String> = emptySet()
        private set

    var restored: Map<String, String?> = emptyMap()
        private set

    var outage: Long? = null
        private set

    var pending = false
        private set

    private val settling = mutableSetOf<String>()
    private var until: Long? = null
    private var reachUntil: Long? = null

    /** Whether the connection is only tried for a notice that came another way. */
    val reaching
        get() = reachUntil != null

    val deadline
        get() = until ?: reachUntil ?: outage?.plus(HOUR)

    val active
        get() = pending || sessions.isNotEmpty()

    val held
        get() = active || until != null

    fun restore(since: Long, notices: Map<String, String?> = emptyMap()) {
        restored = notices
        pending = true
        outage = since
    }

    /** Waits a short while for a connection, unless it is waited for already. */
    fun reach(now: Long) {
        if (active) return
        pending = true
        reachUntil = now + REACH
    }

    fun clear() {
        pending = false
        restored = emptyMap()
        reachUntil = null
        sessions = emptySet()
        outage = null
        finish()
    }

    private fun finish() {
        settling.clear()
        until = null
    }

    fun disconnected(now: Long): Boolean {
        finish()
        if (!active) return false
        reachUntil?.let {
            if (now >= it) clear()
            return false
        }
        val start = outage ?: now
        outage = start
        if (now - start < HOUR) return false
        clear()
        return true
    }

    fun connected(now: Long) {
        if (now >= (until ?: Long.MAX_VALUE)) finish()
        if (now >= (reachUntil ?: Long.MAX_VALUE)) clear()
        outage = null
    }

    fun update(
        snapshot: DirectorySnapshot,
        wall: Long,
        now: Long,
        drain: Boolean,
        subscribed: Boolean = true,
    ) {
        connected(now)
        pending = restored.isNotEmpty() && !subscribed
        if (!pending) restored = emptyMap()
        reachUntil = null
        val next = watched(snapshot, wall)
        if (next.isNotEmpty() || !drain || now >= (until ?: Long.MAX_VALUE)) finish()
        else {
            settling.addAll(sessions)
            settling.removeAll {
                val row = snapshot.sessionData(it)
                row == null || row.archivedAt != null || (row.snoozedUntil ?: 0) > wall
            }
            if (settling.isEmpty()) finish() else if (until == null) until = now + 30_000
        }
        sessions = next
    }

    fun delivered(notice: SessionNotice, snapshot: DirectorySnapshot) {
        if (notice.cause !in setOf("finished", "failed")) return
        if ((snapshot.sessionData(notice.subject.id)?.queue?.count ?: 0) == 0L)
            settling.remove(notice.subject.id)
        if (settling.isEmpty()) finish()
    }
}

fun SessionNotice.matches(directory: DirectorySnapshot): Boolean =
    when (subject.about) {
        NoticeAbout.SESSION ->
            matches(directory.sessionData(subject.id)) || asksForMission(directory)
        NoticeAbout.AUTOMATION ->
            cause == AUTOMATION_FAILED && directory.schedule(subject.id).failed()
        NoticeAbout.GUEST,
        NoticeAbout.CHANGE -> true
    }

/** Whether the last run failed. One that starts now does not take that back until it ends. */
private fun EntityData.Schedule?.failed() =
    this?.lastRun?.outcome == RunOutcome.FAILED || this?.lastRun?.outcome == RunOutcome.STARTING

/**
 * Whether the coordinator of a mission still waits for the person. What it asks is no request of
 * its session, so the session itself may be done and read.
 */
private fun SessionNotice.asksForMission(directory: DirectorySnapshot): Boolean {
    if (cause != "needs-you" || request?.id?.let(::isMissionId) != true) return false
    val row = directory.sessionData(subject.id) ?: return false
    val mission = row.mission?.takeIf { it.part == null } ?: return false
    val data = directory.mission(mission.id) ?: return false
    return row.archivedAt == null && data.archivedAt == null && data.needsYou > 0
}

internal fun SessionNotice.matches(row: EntityData.Session?): Boolean {
    if (row == null || !row.unread || row.archivedAt != null) return false
    return when (cause) {
        "finished",
        "failed" -> true
        "needs-you" ->
            row.state == SessionState.NEEDS_YOU &&
                request != null &&
                request?.id == row.request?.id &&
                request?.kind == row.request?.kind
        else -> false
    }
}

fun SessionNotice.words() =
    if (subject.guest) "Guest links"
    else if (subject.change) "On your computers"
    else
        when (cause) {
            "finished" -> "Finished"
            "failed" -> "Failed"
            "working" -> "Working"
            AUTOMATION_FAILED -> "Automation failed"
            else ->
                when (request?.kind) {
                    "approval" -> "Needs you: Approval"
                    "trust" -> "Needs you: Trust"
                    "question" -> "Needs you: Question"
                    "secret" -> "Needs you: Secret"
                    else -> "Needs you"
                }
        }
