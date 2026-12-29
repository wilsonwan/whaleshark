package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import androidx.compose.ui.graphics.vector.ImageVector
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.time.*
import java.time.temporal.TemporalAdjusters
import kotlinx.coroutines.launch

internal enum class Snooze {
    HOUR,
    THREE,
    TOMORROW,
    MONDAY,
    MANUAL;

    fun label(words: TimeWords) =
        when (this) {
            HOUR -> "For 1 hour"
            THREE -> "For 3 hours"
            TOMORROW -> "Until tomorrow at ${words.clock(MORNING)}"
            MONDAY -> "Until Monday at ${words.clock(MORNING)}"
            MANUAL -> "Until I wake it"
        }

    fun until(now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): Long {
        val date = now.atZone(zone).toLocalDate()
        return when (this) {
            MANUAL -> return UNTIL_WOKEN
            HOUR -> now.plusSeconds(3600)
            THREE -> now.plusSeconds(10800)
            TOMORROW -> date.plusDays(1).atTime(MORNING).atZone(zone).toInstant()
            MONDAY ->
                date
                    .with(TemporalAdjusters.next(DayOfWeek.MONDAY))
                    .atTime(MORNING)
                    .atZone(zone)
                    .toInstant()
        }.toEpochMilli()
    }
}

private val MORNING = LocalTime.of(9, 0)

internal enum class RowAction(override val label: String, override val icon: ImageVector) :
    SwipeChoice {
    PIN("Pin", LineIcons.pin),
    UNPIN("Unpin", LineIcons.pin),
    KEEP("Keep in the list", LineIcons.messagesSquare),
    RELEASE("Take out of the list", LineIcons.messagesSquare),
    RENAME("Rename", LineIcons.pencil),
    SUGGEST("Suggest a new name", LineIcons.wandSparkles),
    READ("Mark as read", LineIcons.circleCheck),
    UNREAD("Mark as unread", LineIcons.circleDot),
    SNOOZE("Snooze", LineIcons.clock),
    WAKE("Wake now", LineIcons.bell),
    ARCHIVE("Archive", LineIcons.archive),
    UNARCHIVE("Unarchive", LineIcons.archive),
    DELETE("Delete", LineIcons.trash),
}

/** Whether this is the chat of a project. */
private val SessionRow.coordinates
    get() = (owner as? MissionOf)?.let { it.part == null && it.session == id } == true

/** [keeps] says whether the server can put the session of a run among the person's own. */
internal fun SessionRow.choices(
    section: Section,
    keeps: Boolean = false,
    suggest: Boolean = false,
    deletes: Boolean = false,
) = buildList {
    if (session.move.blocksWriting) return@buildList
    if (coordinates) {
        if (section != Section.ARCHIVED)
            add(if (session.pinnedAt == null) RowAction.PIN else RowAction.UNPIN)
        add(if (session.unread) RowAction.READ else RowAction.UNREAD)
        return@buildList
    }
    if (keeps && run?.session == id) add(if (run.kept) RowAction.RELEASE else RowAction.KEEP)
    addAll(session.choices(section, own = owner == null, suggest = suggest))
    if (deletes && section == Section.ARCHIVED && session.archivedAt != null) add(RowAction.DELETE)
}

internal fun SessionRow.choices(section: Section, target: RowTarget?) =
    choices(
        section,
        keeps = target?.keeps == true,
        suggest = target?.suggests == true,
        deletes = target?.deletes == true,
    )

internal fun EntityData.Session.choices(
    section: Section,
    own: Boolean = true,
    suggest: Boolean = false,
) = buildList {
    if (own && section != Section.SNOOZED && section != Section.ARCHIVED)
        add(if (pinnedAt == null) RowAction.PIN else RowAction.UNPIN)
    add(RowAction.RENAME)
    if (suggest) add(RowAction.SUGGEST)
    add(if (unread) RowAction.READ else RowAction.UNREAD)
    if (own && section == Section.SESSIONS) add(RowAction.SNOOZE)
    if (section == Section.SNOOZED) add(RowAction.WAKE)
    if (section == Section.SESSIONS || section == Section.SNOOZED) add(RowAction.ARCHIVE)
    if (section == Section.ARCHIVED) add(RowAction.UNARCHIVE)
}

internal class RowTarget(
    val machine: MachineSessions,
    val connection: Connected,
    val epoch: String,
    val row: SessionRow,
    val section: Section,
    fromArchive: Boolean = false,
) {
    val manualWake = MANUAL_WAKE in connection.features
    val deletes = fromArchive && DELETE_SESSION in connection.features
    val keeps = KEEP_RUNS in connection.features
    var apiReady by mutableStateOf(false)

    val suggests: Boolean
        get() {
            if (SUGGEST_NAME !in connection.features || sessionTitle(row.session.title) == null)
                return false
            val agent =
                when (val writer = machine.serverSettings.current?.titleWriter) {
                    TitleWriter.Api -> return apiReady
                    is TitleWriter.Chosen -> writer.agent
                    TitleWriter.Session -> row.session.agent
                    TitleWriter.Unknown,
                    null -> return false
                }
            return titleAgentProblem(machine.agents.agent(connection, agent)) == null
        }

    var used = false
    var renameConflict = false
}

/** What was just done to a session. [inside] says that it was done from the open session. */
internal class JustDone(
    val row: SessionRow,
    val epoch: String,
    val action: RowAction,
    val inside: Boolean,
    val suggested: String?,
    val snoozed: List<SessionRow>,
    val until: Long?,
)

/** What takes this action back, for the actions that offer it. */
internal val RowAction.undo
    get() =
        when (this) {
            RowAction.SUGGEST -> RowAction.RENAME
            RowAction.PIN -> RowAction.UNPIN
            RowAction.UNPIN -> RowAction.PIN
            RowAction.SNOOZE -> RowAction.WAKE
            RowAction.ARCHIVE -> RowAction.UNARCHIVE
            else -> null
        }

internal val JustDone.text: String
    get() {
        val done =
            when (action) {
                RowAction.SUGGEST -> "renamed"
                RowAction.PIN -> "pinned"
                RowAction.UNPIN -> "unpinned"
                RowAction.SNOOZE -> "snoozed"
                else -> "archived"
            }
        return if (row.coordinates) "Project $done" else "Session $done"
    }

internal class RowActions(
    private val machine: MachineSessions,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val pending = mutableStateMapOf<String, Unit>()

    fun busy(id: String) = id in pending

    var fileNotice by mutableStateOf<String?>(null)

    var failedAction by mutableStateOf<RowAction?>(null)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    fun dismissFailure() {
        failedAction = null
        failure = null
    }

    var done by mutableStateOf<JustDone?>(null)
        private set

    fun dismissReplacedSnooze(directory: DirectorySnapshot) {
        val last = done ?: return
        if (last.action != RowAction.SNOOZE) return
        val session = directory.session(last.row.id)?.data as? EntityData.Session
        if (session?.snoozedUntil != last.until) dismissDone()
    }

    fun dismissDone() {
        done = null
    }

    fun undo() {
        val last = done ?: return
        val back = last.action.undo ?: return
        val connection = machine.connection ?: return
        done = null
        val session = machine.link.directory.snapshot.value.session(last.row.id)?.data
        val section = (session as? EntityData.Session)?.section(now()) ?: return
        choose(
            RowTarget(machine, connection, last.epoch, last.row, section),
            back,
            title = last.row.session.title,
            expected = last.suggested,
            until = last.until,
            undoing = last,
        )
    }

    fun choose(
        target: RowTarget,
        action: RowAction,
        title: String = "",
        until: Long? = null,
        inside: Boolean = false,
        undoing: JustDone? = null,
        expected: String? = null,
        deleteFiles: Boolean = false,
        removeWorktree: String? = null,
        finished: (succeeded: Boolean) -> Unit = {},
    ) {
        val id = target.row.id
        fun eligible(): Boolean {
            if (target.machine !== machine || machine.connection !== target.connection) return false
            val directory = machine.link.directory.snapshot.value
            if (directory.cursor?.epoch != target.epoch) return false
            val row = directory.session(id)?.let(directory::sessionRow) ?: return false
            val session = row.session
            val time = now()
            if (session.section(time) != target.section) return false
            if (action !in row.choices(target.section, target)) return false
            return when (action) {
                RowAction.DELETE ->
                    session.archivedAt == target.row.session.archivedAt &&
                        session.title == target.row.session.title
                RowAction.WAKE -> undoing == null || session.snoozedUntil == until
                RowAction.ARCHIVE -> !session.running
                RowAction.RENAME -> {
                    target.renameConflict = session.title != (expected ?: target.row.session.title)
                    !target.renameConflict && sessionTitle(title) != null
                }
                RowAction.SUGGEST -> session.title == target.row.session.title
                RowAction.SNOOZE ->
                    if (until == UNTIL_WOKEN) target.manualWake
                    else
                        until != null &&
                            until in 0..MAX_SAFE_INTEGER &&
                            until - time in 1..ProtocolLimits.MAX_SNOOZE_MS
                else -> true
            }
        }
        if (target.used || busy(id) || !eligible()) {
            finished(false)
            return
        }
        val checked = CHECKED_SESSION_ACTIONS in target.connection.features
        target.used = true
        pending[id] = Unit
        if (action == RowAction.UNREAD) machine.reads.cancelOpening(id)
        machine.scope.launch {
            var succeeded = false
            try {
                var attempted = action
                var affected = target.row
                var snoozed = emptyList<SessionRow>()
                val result =
                    machine.actions.write(target.connection) {
                        if (!eligible()) return@write null
                        when (action) {
                            RowAction.PIN ->
                                pin(
                                    id,
                                    true,
                                    undoing?.row?.session?.pinnedAt?.takeIf {
                                        RESTORE_PIN in target.connection.features
                                    },
                                )
                            RowAction.UNPIN -> pin(id, false)
                            RowAction.KEEP,
                            RowAction.RELEASE -> keep(id, action == RowAction.KEEP)
                            RowAction.RENAME ->
                                rename(
                                    id,
                                    title,
                                    (expected ?: target.row.session.title).takeIf {
                                        sessionTitle(it) == it || checked && it.isEmpty()
                                    },
                                )
                            RowAction.SUGGEST -> suggest(id, target.row.session.title)
                            RowAction.READ -> markRead(id)
                            RowAction.UNREAD -> markUnread(id)
                            RowAction.SNOOZE -> snooze(id, until)
                            RowAction.ARCHIVE -> {
                                val directory = machine.link.directory.snapshot.value
                                val root = directory.session(id)?.let(directory::sessionRow)
                                snoozed =
                                    (listOfNotNull(root) + directory.subagents(id)).filter {
                                        it.session.archivedAt == null &&
                                            it.session.snoozedUntil != null
                                    }
                                archive(id, true)
                            }
                            RowAction.UNARCHIVE -> {
                                val restored = archive(id, false)
                                if (restored !is SessionResult.Success) return@write restored
                                var failure: SessionResult.Failure? = null
                                for (row in undoing?.snoozed.orEmpty()) {
                                    val wake = row.session.snoozedUntil ?: continue
                                    if (wake <= now()) continue
                                    val current =
                                        machine.link.directory.snapshot.value.session(row.id)?.data
                                            as? EntityData.Session ?: continue
                                    if (current.snoozedUntil != null) continue
                                    val reply =
                                        send(snoozeSession(row.id, wake, checking = checked))
                                    if (reply is SessionResult.Failure) {
                                        attempted = RowAction.SNOOZE
                                        affected = row
                                        failure = reply
                                    }
                                }
                                failure ?: restored
                            }
                            RowAction.WAKE ->
                                send(snoozeSession(id, null, undoing?.until?.takeIf { checked }))
                            RowAction.DELETE ->
                                send(
                                    deleteSession(
                                        id,
                                        deleteFiles && PRIVATE_FILES in target.connection.features,
                                        removeWorktree.takeIf {
                                            DELETE_SESSION_WORKTREE in target.connection.features
                                        },
                                    )
                                )
                        }
                    }
                if (result is SessionResult.Failure) {
                    if (action == RowAction.RENAME && result.code == "session_busy")
                        target.renameConflict = true
                    failedAction = attempted
                    val verb =
                        if (attempted == RowAction.WAKE) "wake" else attempted.label.lowercase()
                    failure =
                        if (action == RowAction.SUGGEST) result.displayMessage().oneLine()
                        else
                            "Could not $verb \"${affected.isolatedTitle}\". ${result.displayMessage()}"
                } else if (result is SessionResult.Success) {
                    succeeded = true
                    if (action == RowAction.DELETE) {
                        val kept = result.value as? DeleteResult
                        fileNotice =
                            kept?.keptWorktree?.notice
                                ?: kept?.keptPath?.let { path ->
                                    if (deleteFiles)
                                        "Could not delete all files. Some may already be gone. Check $path"
                                    else "Files kept at $path"
                                }
                    }
                    if (action == RowAction.SUGGEST && action == failedAction) dismissFailure()
                    val suggested = result.value as? String
                    if (
                        action.undo != null &&
                            undoing == null &&
                            suggested != target.row.session.title
                    )
                        done =
                            JustDone(
                                target.row,
                                target.epoch,
                                action,
                                inside,
                                suggested,
                                snoozed,
                                until,
                            )
                    else if (done?.row?.id == id) done = null
                }
            } finally {
                pending.remove(id)
                finished(succeeded)
            }
        }
    }
}
