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
    MONDAY;

    fun label(words: TimeWords) =
        when (this) {
            HOUR -> "For 1 hour"
            THREE -> "For 3 hours"
            TOMORROW -> "Until tomorrow at ${words.clock(MORNING)}"
            MONDAY -> "Until Monday at ${words.clock(MORNING)}"
        }

    fun until(now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): Long {
        val date = now.atZone(zone).toLocalDate()
        return when (this) {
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

internal enum class RowAction(val label: String, val icon: ImageVector) {
    PIN("Pin", LineIcons.pin),
    UNPIN("Unpin", LineIcons.pin),
    RENAME("Rename", LineIcons.pencil),
    READ("Mark as read", LineIcons.circleCheck),
    UNREAD("Mark as unread", LineIcons.circleDot),
    SNOOZE("Snooze", LineIcons.clock),
    WAKE("Wake now", LineIcons.bell),
    ARCHIVE("Archive", LineIcons.archive),
    UNARCHIVE("Unarchive", LineIcons.archive),
}

internal fun EntityData.Session.choices(section: Section) = buildList {
    if (section != Section.SNOOZED && section != Section.ARCHIVED)
        add(if (pinnedAt == null) RowAction.PIN else RowAction.UNPIN)
    add(RowAction.RENAME)
    add(if (unread) RowAction.READ else RowAction.UNREAD)
    if (section == Section.SESSIONS) add(RowAction.SNOOZE)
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
) {
    var used = false
}

/** A session that was just archived. [inside] says that it was done from the open session. */
internal class JustArchived(val row: SessionRow, val epoch: String, val inside: Boolean)

internal class RowActions(
    private val machine: MachineSessions,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val pending = mutableStateMapOf<String, Unit>()

    fun busy(id: String) = id in pending

    var failure by mutableStateOf<String?>(null)
        private set

    fun dismissFailure() {
        failure = null
    }

    var archived by mutableStateOf<JustArchived?>(null)
        private set

    fun dismissArchived() {
        archived = null
    }

    fun undoArchive() {
        val last = archived ?: return
        val connection = machine.connection ?: return
        archived = null
        choose(
            RowTarget(machine, connection, last.epoch, last.row, Section.ARCHIVED),
            RowAction.UNARCHIVE,
        )
    }

    fun choose(
        target: RowTarget,
        action: RowAction,
        title: String = "",
        until: Long? = null,
        inside: Boolean = false,
    ) {
        val id = target.row.id
        fun eligible(): Boolean {
            if (target.machine !== machine || machine.connection !== target.connection) return false
            val directory = machine.link.directory.snapshot.value
            if (directory.cursor?.epoch != target.epoch) return false
            val session = directory.session(id)?.data as? EntityData.Session ?: return false
            val time = now()
            if (
                session.section(time) != target.section ||
                    action !in session.choices(target.section)
            )
                return false
            return when (action) {
                RowAction.ARCHIVE -> !session.running
                RowAction.RENAME ->
                    session.title == target.row.session.title && sessionTitle(title) != null
                RowAction.SNOOZE ->
                    until != null &&
                        until in 0..MAX_SAFE_INTEGER &&
                        until - time in 1..ProtocolLimits.MAX_SNOOZE_MS
                else -> true
            }
        }
        if (target.used || busy(id) || !eligible()) return
        target.used = true
        pending[id] = Unit
        if (action == RowAction.UNREAD) machine.reads.cancelOpening(id)
        machine.scope.launch {
            try {
                val result =
                    machine.actions.write(target.connection) {
                        if (!eligible()) return@write null
                        when (action) {
                            RowAction.PIN,
                            RowAction.UNPIN -> pin(id, action == RowAction.PIN)
                            RowAction.RENAME -> rename(id, title)
                            RowAction.READ -> markRead(id)
                            RowAction.UNREAD -> markUnread(id)
                            RowAction.SNOOZE -> snooze(id, until)
                            RowAction.ARCHIVE,
                            RowAction.UNARCHIVE -> archive(id, action == RowAction.ARCHIVE)
                            RowAction.WAKE -> snooze(id, null)
                        }
                    }
                if (result is SessionResult.Failure) {
                    val verb = if (action == RowAction.WAKE) "wake" else action.label.lowercase()
                    failure =
                        "Could not $verb \"${target.row.isolatedTitle}\". ${result.displayMessage()}"
                } else if (result is SessionResult.Success && action == RowAction.ARCHIVE)
                    archived = JustArchived(target.row, target.epoch, inside)
            } finally {
                pending.remove(id)
            }
        }
    }
}
