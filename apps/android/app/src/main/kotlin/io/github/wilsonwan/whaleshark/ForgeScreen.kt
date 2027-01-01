package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.*
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

@Composable
internal fun ForgeScreen(
    frame: Frame,
    all: List<Machine>,
    machine: Machine?,
    overview: ForgeOverview,
    addProject: (Machine) -> Unit,
    pick: (Machine) -> Unit,
    back: () -> Unit,
    active: () -> Boolean,
    create: () -> Unit,
    linked: (String) -> Unit,
    visiting: Boolean,
    side: (@Composable () -> Unit)?,
) {
    val sessions = machine?.sessions
    val nav = sessions?.forge
    if (nav != null) RetainedEffect(nav) { onRetire { nav.close() } }
    val store = nav?.store
    val machineId = machine?.entry?.id
    val kept = machineId?.let(overview::place) ?: ForgePlace()
    var restoring by remember(sessions) { mutableStateOf(store == null && kept.item != null) }
    val view = key(store) { store?.state?.collectAsState()?.value }
    val opened =
        machine != null && view != null && !view.retired && (view.item != null || view.form != null)
    if (opened)
        SideEffect {
            overview.lastOpened =
                ForgeOpened(
                    checkNotNull(machine).entry.id,
                    checkNotNull(store).project,
                    view.item.orEmpty(),
                )
        }
    val leave: (() -> Unit) -> Unit = { go -> store?.leaving(go) ?: go() }
    val home: @Composable () -> Unit = {
        ForgeHome(
            frame,
            all,
            overview,
            addProject,
            if (opened)
                ForgeOpened(
                    checkNotNull(machine).entry.id,
                    checkNotNull(store).project,
                    view.item.orEmpty(),
                )
            else null,
            { chosen, source, key ->
                leave {
                    pick(chosen)
                    chosen.sessions?.forge?.open(source.project, overview.tab, key)
                }
            },
        ) { chosen, source ->
            leave {
                pick(chosen)
                val target = chosen.sessions?.forge ?: return@leave
                target.open(source.project, ForgeTab.ISSUES)
                target.creating = true
            }
        }
    }
    Box(Modifier.fillMaxSize().testTag("forge")) {
        if (machine == null || sessions == null || nav == null) {
            Panes(frame.listWidth, home, side) { ForgeHint(overview.tab) }
            return@Box
        }
        val state = key(sessions) { machine.state() }
        val directory = key(sessions) { machine.directory() }
        val online = state is Connected
        val status: @Composable () -> Unit = {
            if (!online)
                Box(Modifier.padding(horizontal = 16.dp)) {
                    ConnectionStatus(state, directory.cursor != null)
                }
        }
        if (store == null) {
            val shownNow = active()
            LaunchedEffect(sessions, directory.cursor, online, shownNow) {
                if (!restoring) return@LaunchedEffect
                val id = kept.project ?: return@LaunchedEffect
                if (!online || directory.cursor == null || !shownNow) return@LaunchedEffect
                restoring = false
                if (directory.projectList(null).projects.any { it.id == id })
                    nav.open(id, kept.tab, kept.item)
            }
        } else if (view != null) {
            if (view.retired || !store.current()) {
                LaunchedEffect(store) {
                    if (nav.store === store) {
                        overview.keep(machine.entry.id, ForgePlace())
                        nav.close()
                    }
                }
                return@Box
            }
            SideEffect {
                overview.keep(machine.entry.id, ForgePlace(store.project, view.item, view.tab))
            }
        }
        val panel: (@Composable () -> Unit)?
        if (
            store == null || view == null || (view.item == null && view.form == null && !view.full)
        ) {
            if (store != null && !nav.creating)
                LaunchedEffect(store) { if (nav.store === store) nav.close() }
            panel =
                if (store != null && view != null && nav.creating) {
                    { PendingIssue(sessions, store, view, online, status, active) }
                } else null
            if (!frame.wide && side == null) {
                Box(
                    Modifier.layout { measurable, constraints ->
                        val list = measurable.measure(constraints)
                        layout(list.width, list.height) {
                            if (panel == null) list.place(0, 0)
                        }
                    }
                ) {
                    home()
                }
                panel?.invoke()
                return@Box
            }
        } else {
            val whole = visiting || view.selection.path != null || view.selection.log != null
            val enabled = online && Part.ACCOUNT !in view.busy && view.login != null
            val positions =
                retain(store, view.item, view.tab) { mutableMapOf<String, LazyListState>() }
            val folded = retain(store, view.item) { mutableStateMapOf<String, Boolean>() }
            val viewed = retain(store) { mutableStateMapOf<LookKey, FileLook>() }
            val diffPosition = retain(store, view.selection.path) { LazyListState() }
            val actions: @Composable () -> Unit = {
                ForgeActions(store, view) { active() && nav.store === store }
            }
            val archived = directory.project(store.project)?.archived == true
            val detail: @Composable (IssueProposal) -> Unit = { proposal ->
                key(store, view.item, view.tab) {
                    ForgeDetailPane(
                        sessions,
                        store,
                        view,
                        enabled,
                        archived,
                        proposal,
                        positions,
                        folded,
                        viewed,
                        diffPosition,
                    ) {
                        if (
                            active() &&
                                nav.store === store &&
                                store.current() &&
                                view.version == store.state.value.version
                        )
                            store.leaving { linked(it) }
                    }
                }
            }
            panel = {
                val proposal =
                    retain(store, view.version, view.proposalRevision, state) {
                        IssueProposal(sessions, store, active, create)
                    }
                SideEffect {
                    proposal.active = { active() && nav.store === store }
                    proposal.opened = create
                }
                val ready = forgeReady(store, view)
                val controls =
                    when {
                        view.form != null || view.item == null -> emptyList()
                        store.place(view) != null -> view.controls()
                        view.selection.pull != null ->
                            view.controls().filter { it.action == ForgeOperation.MERGE }
                        else -> emptyList()
                    }
                val main = view.mainControls(controls)
                val startable =
                    !archived &&
                        view.form == null &&
                        !whole &&
                        view.selection.runId == null &&
                        (view.detail != null || view.selection.pull != null)
                val startEnabled = enabled && Part.DETAIL !in view.busy && Part.START !in view.busy
                val start = { store.leaving { proposal.prepare() } }
                val startMain = startable && view.tab == ForgeTab.ISSUES
                val github = githubOpener(view.shown()?.url.takeIf { view.form == null })
                val menuFocus = remember { FocusRequester() }
                var menuReturn by remember(store) { mutableStateOf(MenuReturn.NONE) }
                val modal = view.form != null || view.question != null || view.full
                if (menuReturn == MenuReturn.OPENING && modal)
                    SideEffect { menuReturn = MenuReturn.OPEN }
                if (menuReturn == MenuReturn.OPEN && !modal)
                    LaunchedEffect(Unit) {
                        repeat(2) { withFrameNanos {} }
                        if (ready && store.state.value.visit == view.visit) menuFocus.requestFocus()
                        menuReturn = MenuReturn.NONE
                    }
                val menu = buildList {
                    for (control in controls - main.toSet()) add(
                        MenuEntry(
                            listOfNotNull(control.label, control.problem).joinToString(" · "),
                            control.action.icon,
                            enabled = ready && control.problem == null,
                            tag = control.tag,
                        ) {
                            store.begin(control.action, view, control.child)
                            if (control.action.question || control.action.draft)
                                menuReturn = MenuReturn.OPENING
                        }
                    )
                    if (startable && !startMain)
                        add(
                            MenuEntry(
                                "Start session",
                                LineIcons.play,
                                enabled = startEnabled,
                                tag = "forge-start",
                            ) {
                                start()
                            }
                        )
                    if (github != null)
                        add(
                            MenuEntry("Open on GitHub", LineIcons.globe, tag = "forge-url") {
                                github()
                            }
                        )
                    add(
                        MenuEntry(
                            "Refresh",
                            LineIcons.refreshCw,
                            divided = isNotEmpty(),
                            enabled = online && Part.ACCOUNT !in view.busy,
                            tag = "forge-refresh",
                            act = store::refresh,
                        )
                    )
                }
                val destination =
                    directory.projectList(null).projects.find { it.id == store.project }?.name
                        ?: store.project
                Page(
                    view.heading(),
                    back.takeIf {
                        !frame.wide ||
                            whole ||
                            view.selection.runId != null && view.tab == ForgeTab.PULLS
                    },
                    menu = menu,
                    menuFocus = menuFocus,
                    detail = {
                        Text(
                            remember(destination) { forgeLine(destination) },
                            inlineContent = marks,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            fontSize = 13.sp,
                        )
                    },
                ) {
                    if (!frame.wide || whole) {
                        status()
                        Column(Modifier.padding(horizontal = pageEdge)) {
                            ForgeStatus(store, view, Part.ACCOUNT, online)
                        }
                    }
                    actions()
                    if (view.form == null) {
                        Box(Modifier.weight(1f)) { detail(proposal) }
                        ForgeBar(store, view, main, start.takeIf { startMain }, startEnabled)
                    }
                }
            }
            if (whole) {
                CompositionLocalProvider(LocalGitHubSignIn provides sessions) { panel() }
                return@Box
            }
        }
        CompositionLocalProvider(LocalGitHubSignIn provides sessions) {
            Panes(frame.listWidth, home, side ?: panel) { ForgeHint(overview.tab) }
        }
    }
}

@Composable
private fun PendingIssue(
    sessions: MachineSessions,
    store: ForgeStore,
    view: Browser,
    online: Boolean,
    status: @Composable () -> Unit,
    active: () -> Boolean,
) {
    val nav = sessions.forge
    val cooling by store.work.cooldown.collectAsState()
    val limited = sessions.link in cooling
    val ready = !limited && forgeReady(store, view) && view.offers(ForgeOperation.CREATE)
    LaunchedEffect(store, view, ready, active()) {
        if (nav.store === store && ready && active()) {
            nav.creating = false
            store.begin(ForgeOperation.CREATE, view)
        }
    }
    Page("New issue", null) {
        status()
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = pageEdge)) {
            CompositionLocalProvider(LocalGitHubSignIn provides sessions) {
                when {
                    Part.ACCOUNT in view.busy || Part.ACCOUNT in view.errors ->
                        ForgeStatus(store, view, Part.ACCOUNT, online)
                    Part.LIST in view.busy || Part.LIST in view.errors ->
                        ForgeStatus(store, view, Part.LIST, online)
                    view.stale ->
                        Action(
                            "Try again",
                            "retry-ACCOUNT",
                            enabled = online,
                            onClick = store::refresh,
                        )
                    limited -> Text("Rate limited. Wait before trying again.")
                    !ready -> Text("Loading…")
                }
            }
            ForgeButton("Cancel", "cancel-create", click = nav::close)
        }
    }
}

private enum class MenuReturn {
    NONE,
    OPENING,
    OPEN,
}

internal val ForgeTab.label
    get() =
        when (this) {
            ForgeTab.PULLS -> "PRs"
            ForgeTab.ISSUES -> "Issues"
            ForgeTab.RUNS -> "Runs"
        }

@Composable
private fun ForgeHint(tab: ForgeTab) =
    Page(null, null) {
        when (tab) {
            ForgeTab.PULLS -> Quiet(LineIcons.gitPullRequest, "Choose a pull request", hintSize)
            ForgeTab.ISSUES -> Quiet(LineIcons.circleDot, "Choose an issue", hintSize)
            ForgeTab.RUNS -> Quiet(LineIcons.circlePlay, "Choose a run", hintSize)
        }
    }

private val hintSize = Modifier.fillMaxHeight()

internal val pageEdge = 20.dp

/** The tab's items as they read inside a sentence. */
internal val ForgeTab.items
    get() = if (this == ForgeTab.PULLS) label else label.lowercase()

/** A message of the server or GitHub with the app's short word for a pull request. */
internal fun String.shortenPulls() = replace("pull request", "PR").replace("Pull request", "PR")

internal fun Browser.heading(): String {
    val shown = shown()
    return when {
        selection.log != null -> "Log"
        selection.path != null -> "Changes"
        item == null -> "New issue"
        selection.runId != null || tab == ForgeTab.RUNS ->
            (shown as? ForgeRun)?.let { "Run #${it.number}" } ?: "Run"
        tab == ForgeTab.PULLS -> "PR #${(shown as? ForgePull)?.number ?: item}"
        else -> "Issue #$item"
    }
}

@Composable
internal fun ForgeButton(label: String, tag: String, enabled: Boolean = true, click: () -> Unit) {
    TextButton(
        onClick = click,
        enabled = enabled,
        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp).testTag(tag),
    ) {
        Text(fileLabel(label), inlineContent = marks)
    }
}

/** The connection whose forge is shown. */
internal val LocalGitHubSignIn = staticCompositionLocalOf<MachineSessions?> { null }

@Composable
internal fun ForgeStatus(store: ForgeStore, view: Browser, part: Part, enabled: Boolean) {
    if (part in view.busy) Text("Loading…", Modifier.testTag("loading-$part"))
    val answer = store.answerLink
    if (
        answer != null &&
            part == Part.ACCOUNT &&
            view.stale &&
            view.busy.isEmpty() &&
            view.errors.isEmpty()
    ) {
        Text("The connection changed. Reload this PR to see the latest details.")
        AnswerActions(answer, part, enabled, store::refresh)
    }
    view.errors[part]?.let { failure ->
        val signIn = LocalGitHubSignIn.current
        if (answer != null && (part == Part.ACCOUNT || part == Part.DETAIL)) {
            Text(fileLabel(failure.message.shortenPulls()), inlineContent = marks)
            if (failure.code == "forge_signed_out" && signIn?.gitHub?.offered == true)
                GitHubSignInButton(signIn.gitHub, "sign-in-$part")
            else if (failure.code == "forge_signed_out" || failure.code == "forge_unavailable")
                Text("Sign in to GitHub on this computer with gh auth login, then retry.")
            AnswerActions(answer, part, enabled) { store.retry(part) }
            return
        }
        if (failure.code == "forge_signed_out" && signIn?.gitHub?.offered == true) {
            Text(notSignedIn(signIn.name.marked()))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                GitHubSignInButton(signIn.gitHub, "sign-in-$part")
                Action("Try again", "retry-$part", enabled = enabled) { store.retry(part) }
            }
            return
        }
        val text =
            if (failure.code in outsideGitHub) outsideText(failure.code.orEmpty())
            else failure.message.shortenPulls()
        Text(fileLabel(text), inlineContent = marks)
        if (failure.code == "unknown_method") signIn?.let { UpdateHere(it) { store.retry(part) } }
        Action("Try again", "retry-$part", enabled = enabled) { store.retry(part) }
    }
}

@Composable
private fun AnswerActions(
    answer: ConversationPull,
    part: Part,
    enabled: Boolean,
    retry: () -> Unit,
) {
    var opening by remember(answer) { mutableStateOf(false) }
    Action("Retry", "retry-$part", enabled = enabled, onClick = retry)
    Action("Open on GitHub", "answer-url") { opening = true }
    if (opening) LinkDialog(answer.url) { opening = false }
}

internal fun forgeLine(text: String) = revealHidden(text.forgePlain().oneLine())

internal fun String.forgePlain() =
    replace(Regex("[\\p{Cc}&&[^\n]]")) {
        "⟨U+" + it.value.single().code.toString(16).uppercase().padStart(4, '0') + "⟩"
    }

private fun labels(labels: List<ForgeLabel>, more: Boolean) =
    labels.joinToString { it.name } + if (more) " (more labels)" else ""

private fun people(assignees: List<ForgePerson>, more: Boolean) =
    assignees.joinToString { it.login } + if (more) " (more assignees)" else ""

internal fun ForgeRow.description(time: TimeWords): String = buildString {
    fun issue(
        number: Int,
        state: String,
        author: ForgePerson?,
        tags: List<ForgeLabel>,
        tagsMore: Boolean,
        assignees: List<ForgePerson>,
        assigneesMore: Boolean,
        milestone: ForgeMilestone?,
        comments: Long,
        progress: ForgeProgress?,
    ) {
        appendLine("Issue #$number $title · $state")
        appendLine("By ${author?.login?:"ghost"} · $comments comments")
        appendLine("Labels ${labels(tags,tagsMore)}")
        appendLine("Assignees ${people(assignees,assigneesMore)}")
        milestone?.let { appendLine("Milestone ${it.title}") }
        progress?.let { appendLine("${it.completed} of ${it.total} sub-issues complete") }
    }
    when (val row = this@description) {
        is ForgeIssue ->
            with(row) {
                issue(
                    number,
                    state,
                    author,
                    labels,
                    labelsMore,
                    assignees,
                    assigneesMore,
                    milestone,
                    comments,
                    subIssues,
                )
            }
        is ForgeDetail ->
            with(row) {
                issue(
                    number,
                    state,
                    author,
                    labels,
                    labelsMore,
                    assignees,
                    assigneesMore,
                    milestone,
                    comments,
                    subIssues,
                )
            }
        is ForgePull ->
            with(row) {
                appendLine("PR #$number $title · $state")
                appendLine("$head into $base · By ${author?.login?:"ghost"}")
                appendLine("Labels ${labels(labels,labelsMore)}")
                appendLine("Assignees ${people(assignees,assigneesMore)}")
                val status =
                    if (checks.waitsForApproval) "Waits for your yes"
                    else "Checks ${checks.summary}"
                appendLine("Review ${review?:"none"} · $status · Mergeability $mergeable")
                appendLine("$additions additions, $deletions deletions")
            }
        is ForgeRun ->
            with(row) {
                appendLine("Run #$number $title · ${forgeState().words}")
                appendLine("$workflow · ${branch.orEmpty()} · $event · ${actor?.login?:"ghost"}")
            }
    }
    append("Updated ${time.dated(updatedAt)}")
}
