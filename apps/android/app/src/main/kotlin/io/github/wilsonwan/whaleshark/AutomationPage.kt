package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.RunOutcome
import io.github.wilsonwan.whaleshark.protocol.Schedule
import io.github.wilsonwan.whaleshark.protocol.ScheduleDelivery
import io.github.wilsonwan.whaleshark.protocol.ScheduleRun
import io.github.wilsonwan.whaleshark.protocol.ScheduleTarget
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.rowCorner

internal const val OLD_SCRIPT =
    "The script does not run yet. Whaleshark on this computer is older and waits for an approval that this app no longer asks for. Update it there, then turn this on."

// Run history stops at 2 KiB, up to three bytes earlier at a UTF-8 character boundary.
private const val MIN_PREVIEW_BYTES = 2_048 - 3
private const val SHORT_TEXT = 5
private const val ITEMS_BEFORE_RUNS = 2

private fun DirectorySnapshot.title(session: String) = session(session)?.let(::sessionRow)?.title

/** One automation: what it does, and its runs. With [failed] it opens on the last failed run. */
@Composable
internal fun AutomationPage(
    source: HomeSource,
    id: String,
    several: Boolean,
    failed: Boolean,
    back: (() -> Unit)?,
    leave: () -> Unit,
    edit: () -> Unit,
    duplicate: (AutomationDraft) -> Unit,
    openSession: (String) -> Unit,
) {
    val sessions = source.sessions ?: return
    val book = sessions.automations
    LifecycleResumeEffect(book, id) {
        val hide = book.show()
        val close = book.open(id)
        onPauseOrDispose {
            hide()
            close()
        }
    }
    val automation = book.find(source.directory, id)
    if (automation == null) {
        Page(null, back) {
            if (book.old)
                NeedsNewerServer(
                    LineIcons.calendarClock,
                    AUTOMATIONS_UPDATE,
                    Modifier.weight(1f),
                ) {
                    it.entry.id == source.id
                }
            else if (source.directory.cursor == null)
                Column(Modifier.padding(horizontal = 20.dp)) { ConnectionStatus(source.state) }
            else Quiet(LineIcons.calendarClock, AUTOMATION_REMOVED, Modifier.weight(1f))
        }
        return
    }
    val detail = automation.detail
    val name = detail?.name ?: "An automation"
    val online = source.connected != null
    var deleting by rememberSaveable(id) { mutableStateOf(false) }
    var replacing by rememberSaveable(id) { mutableStateOf(false) }
    val place =
        listOfNotNull(
            source.name.takeIf { several },
            detail?.project(source.directory)?.let {
                source.directory.project(it)?.name?.oneLine()
            },
        )
    val words = rememberTimeWords()
    val now = clock(60_000)
    val history = book.history?.takeIf { it.id == id }
    val forms = sessions.drafts.automations
    fun copy() {
        if (detail?.known == true) duplicate(detail.copyDraft(words.zone))
    }
    val unsaved = forms[AutomationKey(source.id, id)]?.typed == true
    val list = rememberLazyListState()
    var sought by rememberSaveable(id) { mutableStateOf(failed) }
    val runs = history?.runs.orEmpty()
    val shown = runs.mapNotNullTo(mutableSetOf()) { it.session }
    val missing = source.directory.openRuns(id).filterKeys { it !in shown }
    val marked = if (failed) runs.firstOrNull { it.outcome == RunOutcome.FAILED }?.id else null
    LaunchedEffect(marked, detail == null) {
        if (!sought || marked == null || detail == null) return@LaunchedEffect
        list.scrollToItem(ITEMS_BEFORE_RUNS + missing.size + runs.indexOfFirst { it.id == marked })
        sought = false
    }
    Page(
        name.oneLine(),
        back,
        menu =
            listOf(
                MenuEntry(
                    "Duplicate",
                    LineIcons.copy,
                    enabled = online && detail?.known == true,
                    tag = "automation-duplicate",
                ) {
                    if (forms.fresh?.let(forms::get)?.typed == true) replacing = true else copy()
                },
                MenuEntry(
                    "Delete",
                    LineIcons.trash,
                    enabled = online && !automation.changing,
                    alert = true,
                    tag = "automation-delete",
                ) {
                    deleting = true
                },
            ),
        actions =
            listOf(
                HeaderAction(
                    LineIcons.pencil,
                    "Edit",
                    "automation-edit",
                    enabled = detail?.known == true && (online && !automation.changing || unsaved),
                    onClick = edit,
                )
            ),
        detail =
            if (place.isEmpty()) null
            else
                ({
                    Text(
                        remember(place) { revealHidden(place.joinToString(" · ")) },
                        inlineContent = marks,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }),
    ) {
        if (!online)
            Box(Modifier.padding(start = 20.dp, top = 16.dp, end = 20.dp)) {
                ConnectionStatus(source.state, stale = true)
            }
        AutomationFailure(book)
        if (unsaved)
            SlimLine("You have changes that are not saved.", "Continue", "automation-unsaved") {
                edit()
            }
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth().testTag("automation-page"),
            list,
            PaddingValues(top = 12.dp, bottom = 16.dp),
        ) {
            item(key = "facts") {
                AutomationFacts(source, automation, detail, runs, words, now, openSession)
            }
            item(key = "runs") { Group("Runs") }
            missing.forEach { (session, state) ->
                item(key = "session-$session") {
                    NavRow(
                        state.run.text,
                        "run-session-$session",
                        detail = source.directory.title(session),
                        enabled = online,
                    ) {
                        openSession(session)
                    }
                }
            }
            runs(runs, source.directory, words, now, marked, online, openSession)
            item(key = "end") { RunsEnd(history, online, missing.isNotEmpty()) }
        }
    }
    if (replacing)
        ReplaceBegun({ replacing = false }) {
            replacing = false
            copy()
        }
    if (deleting)
        Confirm(
            "Delete ${name.marked()} and its run history?",
            "Delete",
            { deleting = false },
        ) {
            deleting = false
            book.delete(id, leave)
        }
}

@Composable
private fun Notice(
    text: String,
    tag: String,
    color: ColorToken = ColorTokens.statusApprBadgeFg,
) =
    Text(
        remember(text) { revealHidden(text) },
        Modifier.padding(horizontal = 20.dp, vertical = 8.dp).testTag(tag),
        inlineContent = marks,
        color = LocalWhalesharkColors.current[color],
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun AutomationFacts(
    source: HomeSource,
    automation: Automation,
    detail: Schedule?,
    runs: List<ScheduleRun>,
    words: TimeWords,
    now: Long,
    openSession: (String) -> Unit,
) {
    val book = checkNotNull(source.sessions).automations
    val online = source.connected != null
    val id = automation.id
    val free = online && !automation.changing
    Column(Modifier.fillMaxWidth()) {
        if (!automation.enabled)
            detail?.disabledReason?.let { Notice("Turned off: $it", "automation-off-reason") }
        val last = automation.data.lastRun
        if (last?.outcome == RunOutcome.FAILED) {
            val reason = runs.find { it.startedAt == last.at }?.reason
            Notice(
                listOfNotNull("The last run failed", reason).joinToString(": "),
                "automation-last-failure",
                ColorTokens.statusError,
            )
        }
        if (online && runs.any { it.reason == "its folder does not exist" })
            detail?.project(source.directory)?.let {
                RelocateFolder(checkNotNull(source.sessions), it)
            }
        if (detail?.known == false)
            Notice(
                AUTOMATION_UNKNOWN,
                "automation-unknown",
                ColorTokens.statusApprBadgeFg,
            )
        if (detail?.script?.approved == false) Notice(OLD_SCRIPT, "automation-old-script")
        val next = automation.data.nextDueAt.takeIf { automation.enabled }
        SwitchRow(
            onOff(automation.enabled),
            "automation-on",
            automation.enabled,
            when {
                next != null -> "Next run ${words.day(next, now)}"
                automation.enabled -> "No run is planned"
                else -> "Does not run by itself"
            },
            free,
        ) {
            book.turn(id, it)
        }
        Action(
            "Run now",
            "automation-run",
            Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp),
            enabled =
                free && detail != null && automation.data.lastRun?.outcome != RunOutcome.STARTING,
            look = Look.TONAL,
            icon = LineIcons.play,
        ) {
            book.runNow(id)
        }
        if (detail != null) Facts(source, detail, words, openSession)
        else if (automation.failure != null)
            Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
                Revealed("Could not load the details of this automation. ${automation.failure}")
                Action("Try again", "automation-retry", enabled = online) { book.retry(id) }
            }
        else
            Text(
                if (online) "Reading…" else "Not read yet",
                Modifier.padding(horizontal = 20.dp, vertical = 12.dp),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
    }
}

@Composable
private fun Fact(name: String, content: @Composable () -> Unit) {
    Group(name)
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) { content() }
}

@Composable
private fun Facts(
    source: HomeSource,
    detail: Schedule,
    words: TimeWords,
    openSession: (String) -> Unit,
) {
    val directory = source.directory
    Fact("It asks") { LongText(detail.prompt, "automation-prompt") }
    Fact("When") { Revealed(words.time(detail.time)) }
    Fact("Where") {
        when (val target = detail.target) {
            is ScheduleTarget.New -> {
                Text(
                    if (target.worktree != null) "A new session each time, in its own worktree"
                    else "A new session each time"
                )
                val agent = source.sessions?.agents?.name(target.agent) ?: target.agent
                Row(
                    Modifier.padding(top = 4.dp),
                    Arrangement.spacedBy(8.dp),
                    Alignment.CenterVertically,
                ) {
                    AgentIcon(target.agent)
                    Revealed(
                        listOfNotNull(agent, target.model, target.thinkingLevel).joinToString(" · ")
                    )
                }
            }
            is ScheduleTarget.Same ->
                Text(
                    when (target.delivery) {
                        ScheduleDelivery.FRESH -> "Starts fresh in one session each time"
                        ScheduleDelivery.STEER ->
                            "Goes on in one session and joins the running turn"
                        else -> "Goes on in one session"
                    }
                )
            ScheduleTarget.Unknown ->
                Text("In a way this version of the app does not know. Update the app to see it.")
        }
    }
    (detail.target as? ScheduleTarget.Same)?.let {
        SessionRowLink(directory, it.session, "automation-session", openSession)
    }
    detail.script?.let {
        Fact("Script that runs first") { LongText(it.text, "automation-script", code = true) }
    }
    detail.madeBy?.let {
        Fact("Made by") { Text("An agent, in a session") }
        SessionRowLink(directory, it, "automation-maker", openSession)
    }
}

@Composable
private fun SessionRowLink(
    directory: DirectorySnapshot,
    session: String,
    tag: String,
    open: (String) -> Unit,
) =
    NavRow(
        directory.title(session) ?: "The session",
        tag,
        LineIcons.messagesSquare,
    ) {
        open(session)
    }

/** Shows the first lines, and the rest when the person asks for it. */
@Composable
private fun LongText(text: String, tag: String, code: Boolean = false) {
    var open by rememberSaveable(text) { mutableStateOf(false) }
    var cut by remember(text) { mutableStateOf(false) }
    val style = if (code) codeStyle() else MaterialTheme.typography.bodyLarge
    SelectionContainer {
        Text(
            remember(text) { revealHidden(text.trimEnd()) },
            Modifier.testTag(tag),
            inlineContent = marks,
            maxLines = if (open) Int.MAX_VALUE else SHORT_TEXT,
            overflow = TextOverflow.Ellipsis,
            onTextLayout = { if (!open) cut = it.hasVisualOverflow },
            style = style,
        )
    }
    if (cut || open) Chip(if (open) "Show less" else "Show all", "$tag-more") { open = !open }
}

private fun LazyListScope.runs(
    runs: List<ScheduleRun>,
    directory: DirectorySnapshot,
    words: TimeWords,
    now: Long,
    marked: String?,
    online: Boolean,
    openSession: (String) -> Unit,
) =
    items(runs, { it.id }, { "run" }) { run ->
        RunItem(run, directory, words, now, run.id == marked, online, openSession)
    }

@Composable
private fun RunItem(
    run: ScheduleRun,
    directory: DirectorySnapshot,
    words: TimeWords,
    now: Long,
    marked: Boolean,
    online: Boolean,
    openSession: (String) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val session = run.session
    val state = session?.let { directory.session(it)?.data as? EntityData.Session }
    val outcome = run.outcome.words(state, session?.let(directory::runState))
    var output by rememberSaveable(run.id) { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth()
            .padding(horizontal = 8.dp)
            .clip(RoundedCornerShape(rowCorner))
            .then(if (marked) Modifier.background(colors.surfaceContainer) else Modifier)
            .testTag("run-${run.id}")
            .semantics(mergeDescendants = true) { selected = marked }
            .then(
                if (session == null) Modifier
                else
                    Modifier.clickable(
                        enabled = online,
                        onClickLabel = "Open session",
                        role = Role.Button,
                    ) {
                        openSession(session)
                    }
            )
            .padding(horizontal = 12.dp, vertical = 10.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(
                    outcome.text,
                    color = outcome.tint(),
                    fontWeight = FontWeight.Medium,
                    style = MaterialTheme.typography.bodyLarge,
                )
                CompositionLocalProvider(LocalContentColor provides colors.onSurfaceVariant) {
                    ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
                        Text(
                            words.past(run.startedAt, now) +
                                if (run.manual) " · Run by hand" else ""
                        )
                        if (session != null)
                            Revealed(directory.title(session) ?: "Open the session", rowLines())
                    }
                }
            }
        }
        run.reason?.let {
            SelectionContainer(Modifier.padding(top = 4.dp)) {
                Revealed(it)
            }
        }
        val written = run.output?.takeIf { it.isNotBlank() }
        if (written != null) {
            val label =
                when {
                    run.outputCut -> if (output) "Hide output (shortened)" else "Output (shortened)"
                    written.toByteArray().size >= MIN_PREVIEW_BYTES ->
                        if (output) "Hide output (preview)" else "Output (preview)"
                    output -> "Hide output"
                    else -> "Show output"
                }
            Chip(label, "run-output-${run.id}") {
                output = !output
            }
            if (output)
                SelectionContainer {
                    Text(
                        remember(written) { revealHidden(written.trimEnd()) },
                        inlineContent = marks,
                        style = codeStyle(),
                    )
                }
        }
    }
}

@Composable
private fun RunsEnd(history: RunHistory?, online: Boolean, hasSessions: Boolean) {
    val failure = history?.failure
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
        when {
            history == null -> Unit
            failure != null -> {
                Revealed(failure)
                Action("Try again", "runs-retry", enabled = online) { history.retry() }
            }
            history.more ->
                Action(
                    "Show more",
                    "runs-more",
                    Modifier.fillMaxWidth(),
                    enabled = online && !history.busy,
                    look = Look.TONAL,
                ) {
                    history.loadMore()
                }
            hasSessions || history.runs.isNotEmpty() -> Unit
            else ->
                Text(
                    when {
                        history.read -> "No runs yet"
                        online -> "Reading…"
                        else -> "Not read yet"
                    },
                    Modifier.testTag("runs-none"),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
        }
    }
}
