package io.github.wilsonwan.whaleshark

import android.text.format.DateFormat
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.RunOutcome
import io.github.wilsonwan.whaleshark.protocol.Schedule
import io.github.wilsonwan.whaleshark.protocol.ScheduleTarget
import io.github.wilsonwan.whaleshark.protocol.SessionState
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.automationTemplates
import io.github.wilsonwan.whaleshark.theme.rowCorner
import java.time.ZoneId

internal const val ABOUT_AUTOMATIONS =
    "An automation sends a prompt to an agent at the times you choose, in a new session or one you continue, and keeps a history of each run."

internal enum class AutomationFilter(val label: String) {
    ALL("All"),
    ON("On"),
    OFF("Off"),
    FAILED("Last run failed"),
}

/** An automation in the list of all connections. */
internal class AutomationRow(val source: HomeSource, val automation: Automation) {
    val key
        get() = "${source.id}/${automation.id}"

    val name
        get() = automation.detail?.name

    val stale
        get() = source.trouble != null && source.connected == null

    /** Whether a run waits, the last one failed, or the server turned it off for a reason. */
    val attention
        get() =
            earlier == RunState.NEEDS_YOU ||
                lastState == RunState.NEEDS_YOU ||
                failed ||
                !automation.enabled && automation.detail?.disabledReason != null

    private val lastId =
        if (automation.data.lastRun?.outcome == RunOutcome.STARTED)
            automation.lastSessionId(source.directory)
        else null

    val lastSession = lastId?.let { source.directory.session(it)?.data as? EntityData.Session }
    val lastState = lastId?.let(source.directory::runState)
    val earlier = source.directory.runsState(automation.id, excluding = lastId)

    private val failed
        get() =
            when (automation.data.lastRun?.outcome) {
                RunOutcome.FAILED -> true
                RunOutcome.STARTED -> lastSession?.state == SessionState.ERROR
                else -> false
            }

    fun shows(filter: AutomationFilter, search: String): Boolean {
        val chosen =
            when (filter) {
                AutomationFilter.ALL -> true
                AutomationFilter.ON -> automation.enabled
                AutomationFilter.OFF -> !automation.enabled
                AutomationFilter.FAILED -> failed
            }
        val words = search.trim().split(' ').filter { it.isNotEmpty() }
        return chosen && words.all { name.orEmpty().contains(it, ignoreCase = true) }
    }
}

internal data class AutomationList(
    val attention: List<AutomationRow>,
    val on: List<AutomationRow>,
    val off: List<AutomationRow>,
)

/** In every group the next to run comes first. */
internal fun automationList(rows: List<AutomationRow>): AutomationList {
    val sorted =
        rows.sortedWith(
            compareBy<AutomationRow> { it.automation.data.nextDueAt ?: Long.MAX_VALUE }
                .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name.orEmpty() }
                .thenBy { it.key }
        )
    val (attention, rest) = sorted.partition { it.attention }
    val (on, off) = rest.partition { it.automation.enabled }
    return AutomationList(attention, on, off)
}

internal fun Schedule.project(directory: DirectorySnapshot): String? =
    when (val target = target) {
        is ScheduleTarget.New -> target.project
        is ScheduleTarget.Same ->
            (directory.session(target.session)?.let(directory::sessionRow))?.session?.project
        ScheduleTarget.Unknown -> null
    }

@Composable
internal fun rememberTimeWords(): TimeWords {
    val context = LocalContext.current
    val hours24 = DateFormat.is24HourFormat(context)
    val zone = ZoneId.systemDefault()
    return remember(hours24, zone) { TimeWords(zone, hours24) }
}

/** The automations of all connections, or how to make a first one. */
@Composable
internal fun AutomationsScreen(
    frame: Frame,
    sources: List<HomeSource>,
    selected: String?,
    refresh: Refresh?,
    open: (connection: String, id: String) -> Unit,
    edit: (AutomationKey) -> Unit,
    /** Opens the form with these values, or as it was left when they are null. */
    form: (AutomationDraft?) -> Unit,
    openSession: (String, String) -> Unit,
    make: (AutomationStart) -> Unit,
) {
    var webhooks by rememberSaveable { mutableStateOf(false) }
    if (webhooks) {
        WebhooksScreen(sources, openSession, refresh) { webhooks = false }
        return
    }
    val forms = sources.firstNotNullOfOrNull { it.sessions }?.drafts?.automations
    val kept = forms?.fresh?.let(forms::get)?.takeIf { it.typed }
    var replacing by remember { mutableStateOf<AutomationDraft?>(null) }
    fun begin(draft: AutomationDraft?) {
        if (draft != null && kept != null) replacing = draft else form(draft)
    }
    for (source in sources) key(source.id) {
        source.sessions?.automations?.let { book ->
            LifecycleResumeEffect(book) {
                val leave = book.show()
                onPauseOrDispose { leave() }
            }
        }
    }
    var filter by rememberSaveable { mutableStateOf(AutomationFilter.ALL) }
    var search by rememberSaveable { mutableStateOf<String?>(null) }
    var starting by rememberSaveable { mutableStateOf(false) }
    val rows = sources.flatMap { source ->
        val book = source.sessions?.automations
        book?.list(source.directory).orEmpty().map { AutomationRow(source, it) }
    }
    val list = automationList(rows.filter { it.shows(filter, search.orEmpty()) })
    val able = sources.any { it.connected != null && it.sessions?.automations?.old == false }
    val now = clock(60_000)
    val words = rememberTimeWords()
    TabPage(
        frame,
        if (rows.isEmpty()) emptyList()
        else
            listOf(
                HeaderAction(
                    LineIcons.plus,
                    "New automation",
                    "automation-new",
                    enabled = able,
                ) {
                    starting = true
                },
                HeaderAction(LineIcons.search, "Search", "automation-search-open") { search = "" },
            ),
        search =
            search?.let {
                HeaderSearch(
                    it,
                    "Search automations",
                    "automation-search",
                    { text -> search = text },
                    chips = {
                        for (choice in AutomationFilter.entries) HeaderChip(
                            choice.label,
                            "automations-$choice",
                            filter == choice,
                        ) {
                            filter = choice
                        }
                    },
                ) {
                    search = null
                }
            },
        refresh = refresh,
    ) {
        for (source in sources) key(source.id) {
            AutomationFailure(source.sessions?.automations)
        }
        if (search == null && filter != AutomationFilter.ALL)
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
                Chip(filter.label, "automation-filter", removes = true) {
                    filter = AutomationFilter.ALL
                }
            }
        LazyColumn(
            Modifier.fillMaxSize().testTag("automations").refreshes(refresh),
            state = rememberLazyListState(),
            contentPadding = PaddingValues(top = 8.dp, bottom = 12.dp),
        ) {
            item("webhooks") {
                NavRow("Webhooks", "webhooks") { webhooks = true }
            }
            fun group(title: String, rows: List<AutomationRow>) {
                if (rows.isEmpty()) return
                item(key = title, contentType = "section") { SectionHeading(title) }
                items(rows, { it.key }, { "automation" }) { row ->
                    AutomationItem(row, words, now, sources.size > 1, selected == row.key) {
                        open(row.source.id, row.automation.id)
                    }
                }
            }
            for (source in sources) {
                if (source.directory.cursor == null || forms == null) continue
                val removed = forms.removed(source.id) { source.directory.schedule(it) != null }
                for ((key, draft) in removed) {
                    item(key = "removed-${key.machine}/${key.id}") {
                        NavRow(
                            "Unsaved changes to a removed automation",
                            "automation-removed-${key.id}",
                            detail = draft.name ?: draft.prompt ?: source.name,
                        ) {
                            edit(key)
                        }
                    }
                }
            }
            group("Needs attention", list.attention)
            group("On", list.on)
            group("Off", list.off)
            if (rows.isEmpty()) empty(able, words, kept != null, ::begin, make)
            else if (list == AutomationList(emptyList(), emptyList(), emptyList()))
                item(key = "none", contentType = "empty") {
                    Quiet(
                        LineIcons.search,
                        "No automation matches.",
                        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
            connections(sources)
        }
    }
    if (starting)
        AutomationStarts(
            words,
            kept,
            { starting = false },
            {
                starting = false
                begin(it)
            },
        ) {
            starting = false
            make(it)
        }
    replacing?.let { draft ->
        ReplaceBegun({ replacing = null }) {
            replacing = null
            form(draft)
        }
    }
}

@Composable
internal fun ReplaceBegun(dismiss: () -> Unit, replace: () -> Unit) =
    Confirm("Replace the new automation you began and did not save?", "Replace", dismiss, replace)

/** What a connection that shows no automations, or old ones, needs. */
private fun LazyListScope.connections(sources: List<HomeSource>) {
    for (source in sources) {
        val old = source.sessions?.automations?.old == true
        if (source.connected != null && !old) continue
        item(key = "connection-${source.id}", contentType = "connection") {
            Column(
                Modifier.fillMaxWidth()
                    .padding(horizontal = 24.dp, vertical = 8.dp)
                    .testTag("automations-of-${source.id}")
                    .semantics(mergeDescendants = true) {}
            ) {
                if (sources.size > 1)
                    Text(
                        source.name,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodySmall,
                    )
                if (source.connected == null)
                    ConnectionStatus(source.state, source.directory.cursor != null)
                if (old) {
                    Text(
                        AUTOMATIONS_UPDATE,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    UpdateHere({ it.entry.id == source.id })
                }
            }
        }
    }
}

private fun LazyListScope.empty(
    able: Boolean,
    words: TimeWords,
    kept: Boolean,
    begin: (AutomationDraft?) -> Unit,
    make: (AutomationStart) -> Unit,
) {
    item(key = "about", contentType = "empty") {
        Quiet(LineIcons.calendarClock, ABOUT_AUTOMATIONS)
    }
    if (!able) return
    item(key = "create", contentType = "create") {
        Box(Modifier.fillMaxWidth(), Alignment.Center) {
            Action(
                "Create with agent",
                "create-with-agent",
                enabled = able,
                look = Look.FILLED,
                icon = LineIcons.squarePen,
            ) {
                make(AutomationStart(FIRST_WORDS))
            }
        }
    }
    if (kept)
        item(key = "kept", contentType = "blank") {
            NavRow("Continue the one you began", "automation-continue-draft", LineIcons.pencil) {
                begin(null)
            }
        }
    item(key = "blank", contentType = "blank") {
        NavRow("Blank automation", "automation-blank", LineIcons.plus) { begin(AutomationDraft()) }
    }
    item(key = "templates", contentType = "section") { SectionHeading("Templates") }
    items(automationTemplates, { "template-${it.id}" }, { "template" }) { template ->
        TemplateRow(template, words) {
            begin(template.draft(System.currentTimeMillis(), words.zone))
        }
    }
}

@Composable
internal fun AutomationFailure(book: AutomationBook?) {
    val message = book?.failure ?: return
    Row(Modifier.padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            remember(message) { revealHidden(message) },
            Modifier.weight(1f).testTag("automation-failure").semantics {
                liveRegion = LiveRegionMode.Polite
            },
            inlineContent = marks,
            color = MaterialTheme.colorScheme.error,
        )
        IconAction(LineIcons.x, "Dismiss", "dismiss-automation-failure") { book.dismissFailure() }
    }
}

@Composable
internal fun RunWords.tint(): Color =
    color?.let { LocalWhalesharkColors.current[it] } ?: MaterialTheme.colorScheme.onSurfaceVariant

/** When it runs next, how the last run went, and what keeps it from being current. */
@Composable
private fun AutomationRow.facts(words: TimeWords, now: Long): AnnotatedString {
    val data = automation.data
    val detail = automation.detail
    val last = data.lastRun
    val outcome = last?.outcome?.words(lastSession, lastState)
    val tint = outcome?.tint() ?: Color.Unspecified
    val going = earlier?.takeUnless { it == lastState }?.run
    val goingTint = going?.tint() ?: Color.Unspecified
    val alarm = LocalWhalesharkColors.current[ColorTokens.statusApprBadgeFg]
    return buildAnnotatedString {
        fun part(add: () -> Unit) {
            if (length > 0) append(" · ")
            add()
        }
        if (stale) part { append("Not up to date") }
        if (going != null) part { withStyle(SpanStyle(goingTint)) { append(going.text) } }
        if (!automation.enabled)
            detail?.disabledReason?.let { reason ->
                part { withStyle(SpanStyle(alarm)) { append(revealHidden("Turned off: $reason")) } }
            }
        if (automation.enabled)
            data.nextDueAt?.let { part { append("Next ${words.day(it, now)}") } }
        if (last != null && outcome != null)
            part {
                withStyle(SpanStyle(tint)) { append(outcome.text) }
                if (lastState == null) append(" ${since(last.at, now)}")
            }
        if (length == 0) append("Has not run yet")
    }
}

/** What the line of an automation says. */
@Immutable
internal data class AutomationLook(
    val id: String,
    val name: String,
    /** What stands below the name. */
    val about: String?,
    val facts: AnnotatedString,
    val enabled: Boolean,
    val changeable: Boolean,
    val stale: Boolean,
)

@Composable
internal fun AutomationRow.look(
    about: String?,
    words: TimeWords,
    now: Long,
    changeable: Boolean = true,
) =
    AutomationLook(
        automation.id,
        name ?: "An automation",
        about,
        facts(words, now),
        automation.enabled,
        changeable && source.connected != null && !automation.changing,
        stale,
    )

@Composable
private fun AutomationItem(
    row: AutomationRow,
    words: TimeWords,
    now: Long,
    showConnection: Boolean,
    selected: Boolean,
    open: () -> Unit,
) {
    val automation = row.automation
    val book = checkNotNull(row.source.sessions).automations
    val directory = row.source.directory
    val project = automation.detail?.project(directory)?.let { directory.project(it)?.name }
    val place = listOfNotNull(row.source.name.takeIf { showConnection }, project?.oneLine())
    val unread =
        automation.failure
            ?.takeIf { automation.detail == null }
            ?.let { "Could not load the details of this automation. $it" }
    AutomationLine(
        row.look(unread ?: place.joinToString(" · ").ifEmpty { null }, words, now),
        selected,
        if (unread == null) rowLines() else 2,
        { book.turn(automation.id, it) },
        open,
    )
}

@Composable
internal fun AutomationLine(
    look: AutomationLook,
    selected: Boolean,
    aboutLines: Int,
    turn: (Boolean) -> Unit,
    open: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val name = look.name
    Surface(
        Modifier.padding(horizontal = 8.dp),
        RoundedCornerShape(rowCorner),
        if (selected) colors.surfaceBright else Color.Transparent,
        colors.onSurface,
    ) {
        Row(
            Modifier.fillMaxWidth()
                .heightIn(min = 64.dp)
                .alpha(if (look.stale) STALE_ALPHA else 1f),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                Modifier.weight(1f)
                    .clickable(role = Role.Button, onClick = open)
                    .testTag("automation-${look.id}")
                    .semantics { this.selected = selected }
                    .padding(start = 16.dp, top = 10.dp, bottom = 10.dp)
            ) {
                Text(
                    remember(name) { revealHidden(name.oneLine()) },
                    inlineContent = marks,
                    maxLines = rowLines(),
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyLarge,
                )
                CompositionLocalProvider(LocalContentColor provides colors.onSurfaceVariant) {
                    ProvideTextStyle(MaterialTheme.typography.bodyMedium) {
                        look.about?.let { Revealed(it, aboutLines) }
                        Text(
                            look.facts,
                            inlineContent = marks,
                            maxLines = maxOf(2, rowLines()),
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
            Box(
                Modifier.toggleable(
                        look.enabled,
                        enabled = look.changeable,
                        role = Role.Switch,
                        onValueChange = turn,
                    )
                    .testTag("automation-switch-${look.id}")
                    .semantics { contentDescription = "Run $name on schedule" }
                    .heightIn(min = 64.dp)
                    .padding(horizontal = 14.dp),
                Alignment.Center,
            ) {
                Switch(
                    look.enabled,
                    onCheckedChange = null,
                    enabled = look.changeable,
                )
            }
        }
    }
}
