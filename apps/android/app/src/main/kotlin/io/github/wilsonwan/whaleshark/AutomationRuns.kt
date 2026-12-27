package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData

/** The run of the [automation] that started [session]. [kept] puts it among the person's own. */
internal data class RunOf(val automation: String, val session: String, val kept: Boolean) :
    SessionOwner

/**
 * The run that the session [id] or the one it is a subagent of came from, or null for a session of
 * the person's own. Those are also the ones whose automation was deleted.
 */
internal fun DirectorySnapshot.runOf(id: String): RunOf? {
    val eldest = parents(id, ::parentOf)?.lastOrNull() ?: id
    val session = session(eldest)?.data as? EntityData.Session ?: return null
    val automation = session.schedule?.takeIf { schedule(it) != null } ?: return null
    return RunOf(automation, eldest, session.kept)
}

internal enum class RunState(val words: String) {
    NEEDS_YOU("a run needs you"),
    WORKING("a run works"),
}

private fun EntityData.Session.runState() =
    when (subagentState) {
        SubagentState.ASKS -> RunState.NEEDS_YOU
        SubagentState.RUNNING -> RunState.WORKING
        else -> null
    }

/** Whether the session [id] or a subagent of it waits for the person, or else works. */
internal fun DirectorySnapshot.runState(id: String): RunState? {
    val own = session(id)?.data as? EntityData.Session ?: return null
    return (subagents(id).map { it.session } + own).mapNotNull { it.runState() }.minOrNull()
}

internal fun DirectorySnapshot.openRuns(
    automation: String? = null,
    excluding: String? = null,
): Map<String, RunState> = buildMap {
    for (entity in entities.values) {
        val state = (entity.data as? EntityData.Session)?.runState() ?: continue
        val run = runOf(entity.id) ?: continue
        val matches = if (automation == null) !run.kept else run.automation == automation
        if (!matches || run.session == excluding) continue
        put(run.session, minOf(get(run.session) ?: state, state))
    }
}

/** The same for all runs of the [automation], or of every one for those not [RunOf.kept]. */
internal fun DirectorySnapshot.runsState(
    automation: String? = null,
    excluding: String? = null,
): RunState? = openRuns(automation, excluding).values.minOrNull()
