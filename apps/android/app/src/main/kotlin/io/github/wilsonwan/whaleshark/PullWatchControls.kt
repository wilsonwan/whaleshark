package io.github.wilsonwan.whaleshark

import android.text.format.DateFormat
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.util.Date

private const val UNKNOWN = "Watching is in a state this app does not know."

internal fun WatchSummary.description(machine: String, time: (Long) -> String): String =
    when (state) {
        "on" ->
            if (reason != null) UNKNOWN
            else
                when (wakes) {
                    0L -> "Watching."
                    1L -> "Watching. Woken once."
                    else -> "Watching. Woken $wakes times in a row."
                }
        "paused" ->
            when (reason) {
                "rate-limited" ->
                    until?.let { "Paused: GitHub's rate limit is used up until ${time(it)}." }
                        ?: UNKNOWN
                "signed-out" -> "Paused: gh is not signed in on $machine."
                "unavailable" -> "Paused: the PR could not be checked. Trying again."
                else -> UNKNOWN
            }
        "stopped" ->
            when (reason) {
                "five-wakes" -> "Stopped after five wakes in a row did not fix it."
                "merged" -> "Stopped: merged."
                "closed" -> "Stopped: closed."
                else -> UNKNOWN
            }
        else -> UNKNOWN
    }

@Composable
private fun WatchControl(
    machine: String,
    label: String,
    tag: String,
    watch: WatchSummary?,
    enabled: Boolean,
    card: Boolean = false,
    change: () -> Unit,
) {
    val context = LocalContext.current
    val note = watch?.description(machine) { DateFormat.getTimeFormat(context).format(Date(it)) }
    val allowed = enabled && watch.known
    if (card) HorizontalDivider()
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = if (card) 60.dp else 48.dp)
            .testTag(tag)
            .onPreviewKeyEvent {
                if (it.key != Key.Spacebar) false
                else {
                    if (
                        allowed &&
                            it.type == KeyEventType.KeyDown &&
                            it.nativeKeyEvent.repeatCount == 0
                    )
                        change()
                    true
                }
            }
            .toggleable(watch.checked, enabled = allowed, role = Role.Switch) { change() }
            .semantics {
                contentDescription = label
                liveRegion = LiveRegionMode.Polite
                if (note != null) stateDescription = note
            }
            .then(if (card) Modifier.padding(horizontal = 15.dp, vertical = 12.dp) else Modifier),
        if (card) Arrangement.spacedBy(13.dp) else Arrangement.Start,
        Alignment.CenterVertically,
    ) {
        if (card)
            Icon(
                LineIcons.bell,
                contentDescription = null,
                Modifier.size(22.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        Column(Modifier.weight(1f).clearAndSetSemantics {}) {
            if (card) {
                Text("Watch this PR", fontSize = 15.sp, fontWeight = FontWeight.Medium)
                Text(
                    note ?: "Tells you here when its checks or reviews change",
                    Modifier.padding(top = 2.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 13.sp,
                )
            } else {
                Text(label)
                if (note != null) Text(note, style = MaterialTheme.typography.bodySmall)
            }
        }
        Switch(watch.checked, onCheckedChange = null, enabled = allowed)
    }
}

/** The way out of a watch that pauses because GitHub is not signed in. */
@Composable
private fun WatchSignIn(machine: MachineSessions, watch: WatchSummary?, read: () -> Unit) {
    AfterGitHubSignIn(machine.gitHub.succeeded, read)
    if (watch?.state == "paused" && watch.reason == "signed-out")
        GitHubSignInButton(machine.gitHub, "watch-sign-in")
}

@Composable
internal fun WatchFailure(actions: PullWatchActions) {
    actions.failure?.let { failure ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f).heightIn(max = 88.dp).verticalScroll(rememberScrollState())) {
                Announcement(failure.shortenPulls())
            }
            IconAction(LineIcons.x, "Dismiss", "dismiss-watch", onClick = actions::dismiss)
        }
        if (actions.old) UpdateHere(actions.machine)
    }
}

@Composable
internal fun MenuWatch(row: SessionRow, name: String, target: RowTarget?, enabled: Boolean) {
    val pull = row.session.pullRequest ?: return
    if (!pull.watchable || row.session.archivedAt != null) return
    val machine = target?.machine
    val actions = machine?.watching
    if (actions != null) {
        DisposableEffect(actions) {
            actions.menu = true
            onDispose { actions.menu = false }
        }
        WatchFailure(actions)
    }
    val link =
        remember(target, row) {
            target?.let { WatchTarget(it.machine, row, it.connection, it.epoch) }
        }
    var revision by remember { mutableIntStateOf(0) }
    var reading by remember(link, revision) { mutableStateOf<SessionResult<PullReading>?>(null) }
    var foreground by remember { mutableStateOf<(() -> Boolean)?>(null) }
    WatchForeground(link, { true }) { foreground = it }
    LaunchedEffect(link, revision) {
        if (link != null && link.current()) {
            val result = link.machine.actions.pullRequest(link.connection, row.id, link::current)
            if (link.current()) {
                if (result is SessionResult.Success)
                    link.machine.watching.acceptReading(link, result.value)
                reading = result
            }
        }
    }
    val result = reading
    val value = (result as? SessionResult.Success)?.value
    val repository = value?.linkedRepository
    if (value?.supportsWatch == false) return
    val matches = value != null && link?.matches(value) == true
    if (repository != null) Revealed("${repository.owner}/${repository.name}".forgePlain())
    if (result is SessionResult.Failure) {
        Announcement(result.watchMessage().shortenPulls())
        if (result.code == "unknown_method" && machine != null) UpdateHere(machine)
    } else if (value != null && !matches) Text("The linked PR changed.")
    val watch = if (actions != null) actions.position(row, repository) else pull.watch
    val check = foreground
    WatchControl(
        name,
        "Watch PR #${pull.number}",
        "menu-watch",
        watch,
        enabled &&
            matches &&
            repository != null &&
            actions?.busy(row.id) == false &&
            link.current() &&
            check != null,
    ) {
        if (actions != null && link != null && repository != null && matches && check != null)
            actions.change(
                link,
                repository,
                watch,
                { foreground === check && check() && reading === result },
                { foreground?.invoke() == true },
            ) {
                revision++
            }
    }
    if (target != null) WatchSignIn(target.machine, watch) { revision++ }
}

@Composable
internal fun PullWatchRows(
    machine: MachineSessions,
    store: ForgeStore,
    view: Browser,
    pull: ForgePull,
    interactive: Boolean,
    card: Boolean = false,
) {
    val directory by machine.link.directory.snapshot.collectAsState()
    val repository = view.repository ?: return
    val epoch = directory.cursor?.epoch ?: return
    val connection = machine.connection
    val actions = machine.watching
    for (id in pull.sessions.distinct()) {
        val row = directory.session(id)?.let(directory::sessionRow) ?: continue
        if (machine.links.supported) {
            key(id) { LinkWatchRow(machine, row, repository, pull, interactive, card) }
            continue
        }
        val summary = row.session.pullRequest ?: continue
        if (
            row.session.archivedAt != null ||
                summary.number != pull.number.toLong() ||
                !summary.supportsWatch
        )
            continue
        val watch = actions.position(row, repository)
        val title = revealHidden(row.title).text
        if (!summary.watchable || pull.state !in setOf("open", "draft")) {
            if (watch?.state == "stopped")
                Text(
                    "$title. ${watch.description(machine.name) { "" }}",
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            continue
        }
        key(id) {
            val target =
                remember(machine, row, connection, epoch) {
                    connection?.let { WatchTarget(machine, row, it, epoch) }
                }
            var confirmed by
                remember(target, view.pullDirectorySeq, repository) {
                    mutableStateOf(row.revision <= view.pullDirectorySeq)
                }
            LaunchedEffect(target, view.pullDirectorySeq, repository) {
                if (!confirmed && target != null) {
                    val result = machine.actions.pullRequest(target.connection, id, target::current)
                    if (result is SessionResult.Success && target.current()) {
                        confirmed =
                            target.matches(result.value) &&
                                result.value.linkedRepository == repository
                    }
                }
            }
            val matches = confirmed && actions.matchesRepository(row, repository)
            WatchControl(
                machine.name,
                "Watch PR #${pull.number} for $title",
                "watch-$id",
                watch,
                interactive && store.ready(view) && matches && target != null && !actions.busy(id),
                card,
            ) {
                if (target != null && matches)
                    actions.change(
                        target,
                        repository,
                        watch,
                        store.watchGuard(view, id),
                        { store.watchView(view, id) },
                        store::refresh,
                    )
            }
            WatchSignIn(machine, watch, store::refresh)
            if (connection == null) Revealed("Not connected to ${machine.name}.")
        }
    }
}

@Composable
private fun LinkWatchRow(
    machine: MachineSessions,
    row: SessionRow,
    repository: ForgeRepository,
    pull: ForgePull,
    interactive: Boolean,
    card: Boolean,
) {
    val book = rememberLinkBook(machine, row.id)
    val link = book.pull(repository, pull.number) ?: return
    val watch = link.watch?.summary
    val title = revealHidden(row.title).text
    if (row.session.archivedAt != null) return
    if (!link.watchable || pull.state !in setOf("open", "draft")) {
        if (watch?.state == "stopped")
            Text(
                "$title. ${watch.description(machine.name) { "" }}",
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            )
        return
    }
    WatchControl(
        machine.name,
        "Watch PR #${pull.number} for $title",
        "watch-${row.id}",
        watch,
        interactive && machine.connection != null && !book.busy(link.key),
        card,
    ) {
        book.watch(link, !watch.checked)
    }
    WatchSignIn(machine, watch) { book.refresh(force = true) }
    book.notice?.let {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { Announcement(it.shortenPulls()) }
            IconAction(LineIcons.x, "Dismiss", "dismiss-link-notice", onClick = book::dismissNotice)
        }
    }
    if (machine.connection == null) Revealed("Not connected to ${machine.name}.")
}
