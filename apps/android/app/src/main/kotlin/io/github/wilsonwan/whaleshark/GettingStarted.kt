package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight.Companion.Medium
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.ForgeAccount
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.pageTitle
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers

/** Whether Getting started was finished or set aside on this phone. */
@Stable
internal class StartSetting(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("start", scope, context, io)

    /** Null until loaded. */
    var finished by mutableStateOf<Boolean?>(null)
        private set

    /** [hadConnections]: a phone that already had connections before this setting existed. */
    suspend fun load(hadConnections: () -> Boolean) {
        val stored = store.read {
            if (it.contains(FINISHED)) it.getBoolean(FINISHED, false) else null
        }
        if (finished != null) return
        finished = stored ?: hadConnections().also(::save)
    }

    fun finish() {
        if (finished == true) return
        finished = true
        save(true)
    }

    /** Where the person is, or null until they went on from the first thing left to do. */
    var step by mutableStateOf<StartStep?>(null)

    /** True once the page showed in this process, so that a first project does not end it. */
    var showing by mutableStateOf(false)

    /**
     * True from [reopen] or [goOn] until the shell has gone back to Sessions; never restored with
     * the page.
     */
    var backToSessions by mutableStateOf(false)
        private set

    fun wentBackToSessions() {
        backToSessions = false
    }

    fun goOn() {
        backToSessions = true
    }

    fun reopen() {
        backToSessions = true
        showing = true
        step = StartStep.CONNECT
        finished = false
        save(false)
    }

    private fun save(value: Boolean) {
        store.save { putBoolean(FINISHED, value) }
    }

    private companion object {
        const val FINISHED = "finished"
    }
}

internal enum class StartStep {
    CONNECT,
    AGENTS,
    PERMISSIONS,
    GITHUB,
    PROJECT,
    NOTIFICATIONS,
}

internal val LocalStart = staticCompositionLocalOf { StartSetting() }

/** Agents that are ready first, then the others, each group in the server's order. */
internal fun readyFirst(agents: List<Agent>) = agents.sortedBy { !it.isReady }

@Composable
internal fun Machine.projectNames(): List<String> =
    directory().entities.values.mapNotNull { (it.data as? EntityData.Project)?.name }

/**
 * True while Getting started stands in for the session list: until it is finished or set aside,
 * unless a connection already has projects when it would first show.
 */
@Composable
internal fun showsGettingStarted(machines: List<Machine>): Boolean {
    val setting = LocalStart.current
    if (setting.finished != false) return false
    val projects = machines.any { key(it.entry.id) { it.projectNames() }.isNotEmpty() }
    val shows = setting.showing || !projects
    LaunchedEffect(shows) { if (shows) setting.showing = true else setting.finish() }
    return shows
}

private fun notConnected(name: String, state: MachineState?): String {
    val reason =
        when (state) {
            is MachineState.Failed -> state.message.oneLine()
            is MachineState.Reconnecting -> state.lastFailure.oneLine()
            MachineState.Idle -> null
            else -> trouble(name, state)?.text?.plus(".")
        }
    return listOfNotNull(reason, "Connect to $name to see its agents.").joinToString(" ")
}

/** What the choice about notifications needs to know, and what it does. */
internal class StartNotices(
    val allowed: Boolean,
    /** False once Android no longer shows its question. */
    val askable: Boolean,
    val background: Boolean,
    /** Samsung phones have lists of sleeping apps that Android does not tell about. */
    val samsung: Boolean,
    val ask: () -> Unit,
    val allowBackground: () -> Unit,
    val done: () -> Unit,
)

@Composable
internal fun GettingStarted(
    machines: List<Machine>,
    notices: StartNotices?,
    whole: Boolean,
    open: (page: String, connection: String?) -> Unit,
) {
    val setting = LocalStart.current
    val machine = machines.firstOrNull()
    val state = machine?.state()
    val connection = state as? MachineState.Connected
    val agents = machine?.sessions?.agents
    LaunchedEffect(connection, agents) { if (connection != null) agents?.refresh(connection) }
    val computer = machine?.server?.let { key(it) { it.view() } }
    val setups = machine?.sessions?.setups
    RetainedEffect(setups) {
        setups?.open()
        onRetire { setups?.leave() }
    }
    val setup = setups?.view
    if (setup != null) {
        key(setup) {
            AgentSetupScreen(machine.sessions, setup, connection, machine.name.marked())
        }
        return
    }
    val listed = connection?.let { agents?.listed(it) }?.let(::readyFirst)
    val projects = machine?.let { key(it.entry.id) { it.projectNames() } }.orEmpty()
    val ready = listed.orEmpty().any { it.isReady }
    val step = if (machine == null) StartStep.CONNECT else setting.step ?: StartStep.AGENTS
    LaunchedEffect(machine == null) { if (machine == null) setting.step = null }
    var missing by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(step, projects.isEmpty()) {
        if (missing && step == StartStep.PROJECT && projects.isNotEmpty())
            setting.step = StartStep.NOTIFICATIONS
        missing = step == StartStep.PROJECT && projects.isEmpty()
    }
    fun go(by: Int) {
        setting.step = StartStep.entries[step.ordinal + by]
    }
    BackHandler(whole && step != StartStep.CONNECT) { go(-1) }
    val shown = machine?.entry?.id
    when (step) {
        StartStep.CONNECT ->
            StepPage(
                step,
                "Connect your computer",
                machine?.let { AnnotatedString("${it.name} is added.") }
                    ?: buildAnnotatedString {
                        append(
                            "On your computer, open Whaleshark, go to Settings, Connections and choose "
                        )
                        withStyle(
                            SpanStyle(MaterialTheme.colorScheme.onSurface, fontWeight = Medium)
                        ) {
                            append("Add a phone")
                        }
                        append(". Then scan the code it shows.\n\n")
                        append(
                            "No Whaleshark on it yet, or no screen? Sign in once with its address and "
                        )
                        append("password, and set it up from this phone.")
                    },
                {
                    if (machine == null)
                        MainAction("Scan a code", "start-scan", LineIcons.scanLine) {
                            open("scan", null)
                        }
                    else MainAction("Continue", "start-next") { go(1) }
                },
                {
                    if (machine == null)
                        QuietAction("Use address and password", "start-add") { open("add", null) }
                    else QuietAction("Add another", "start-add") { open("add", null) }
                },
            ) {
                PhoneGuideLink()
            }
        StartStep.AGENTS ->
            if (machine?.server != null && computer != null && computer.installsNext(state))
                InstallPage(step, machine.name, machine.server, computer) {
                    open("connection", shown)
                }
            else
                StepPage(
                    step,
                    "Check your agents",
                    AnnotatedString(
                        when {
                            connection == null -> notConnected(machine?.name.orEmpty(), state)
                            listed == null -> "Checking…"
                            listed.isEmpty() -> "No agents on ${machine.name}."
                            ready ->
                                "These are on ${machine.name}. One that is ready is enough to start."
                            else -> "Set up one of these on ${machine.name} to start."
                        }
                    ),
                    {
                        if (connection == null)
                            MainAction("Open the connection", "start-connection") {
                                open("connection", shown)
                            }
                        else MainAction("Continue", "start-next", enabled = ready) { go(1) }
                    },
                ) {
                    val sessions = machine?.sessions
                    if (sessions != null && connection != null)
                        for (agent in listed.orEmpty()) key(agent.id) {
                            AgentLine(sessions, agent, connection)
                        }
                    if (connection != null)
                        Action("Default for new sessions", "start-default", look = Look.TONAL) {
                            open("new-sessions", shown)
                        }
                }
        StartStep.PERMISSIONS -> {
            val scroll = rememberScrollState()
            StepPage(
                step,
                "How much may agents do without asking?",
                AnnotatedString(
                    if (connection == null) "Connect to ${machine?.name} to choose this."
                    else "For new sessions. You can change it later in Settings, under Sessions."
                ),
                {
                    if (connection == null)
                        MainAction("Open the connection", "start-connection") {
                            open("connection", shown)
                        }
                    else MainAction("Continue", "start-next") { go(1) }
                },
                scroll = scroll,
                artOnlyIfAllFits = true,
            ) {
                val sessions = machine?.sessions
                if (connection != null && listed != null && sessions != null)
                    PermissionChoice(sessions, listed, scroll)
            }
        }
        StartStep.GITHUB -> {
            val gitHub = machine?.sessions?.gitHub
            LaunchedEffect(connection, gitHub) { gitHub?.readAccount() }
            val reading = gitHub?.account
            val account = (reading as? SessionResult.Success)?.value
            val signedIn = account?.state == "signed-in"
            val signedOut = account?.state == "signed-out"
            StepPage(
                step,
                "Connect GitHub",
                AnnotatedString(
                    if (connection == null) "Connect to ${machine?.name} to check GitHub."
                    else "For pull requests, checks and publishing. You can also do without it."
                ),
                {
                    when {
                        connection == null ->
                            MainAction("Open the connection", "start-connection") {
                                open("connection", shown)
                            }
                        reading == null || signedIn ->
                            MainAction("Continue", "start-next") { go(1) }
                        signedOut && gitHub.offered ->
                            MainAction("Sign in", "start-github") { gitHub.open() }
                        else ->
                            MainAction("Check again", "start-check", onClick = gitHub::readAccount)
                    }
                },
                {
                    if (connection == null || reading != null && !signedIn)
                        QuietAction("Skip", "start-skip") { go(1) }
                },
                later = connection != null && (reading == null || signedIn),
            ) {
                if (connection != null)
                    GitHubAccount(machine.name.marked(), reading, gitHub?.offered == true)
            }
        }
        StartStep.PROJECT ->
            StepPage(
                step,
                "Add your first project",
                AnnotatedString(
                    projects.firstOrNull()?.let { "${it.oneLine()} is added." }
                        ?: "A project is a folder on ${machine?.name} that agents work in. Make a new one, get one from GitHub, or choose one that is there."
                ),
                {
                    if (projects.isEmpty())
                        MainAction("Add a project", "start-project", LineIcons.folder) {
                            machine?.sessions?.projects?.browse()
                            open("projects", shown)
                        }
                    else MainAction("Continue", "start-next") { go(1) }
                },
                {
                    if (projects.isEmpty() && connection != null)
                        QuietAction("From GitHub", "start-from-github") {
                            machine.sessions?.projects?.browse(AddWay.GITHUB)
                            open("projects", shown)
                        }
                },
            ) {
                machine?.sessions?.let { CloneNotices(it, connection) }
            }
        StartStep.NOTIFICATIONS -> {
            fun finish() {
                notices?.done?.invoke()
                setting.finish()
            }
            val asks = notices != null && !notices.allowed && notices.askable
            val background = notices != null && notices.allowed && !notices.background
            StepPage(
                step,
                "Know when an agent needs you",
                AnnotatedString(
                    when {
                        asks ->
                            "Whaleshark can tell you when a session needs you or finishes, while the app is closed."
                        background ->
                            "Allow background use too. Without it, Android may cut the connection while the phone is idle, and notifications come late or not at all."
                        notices?.allowed == false ->
                            "Notifications are off. You can turn them on in Settings, under Notifications."
                        notices?.samsung == true ->
                            "Notifications are on. This phone may still put the app to sleep. Settings, under Notifications, tells you how to stop that."
                        else -> "Notifications are on. You can change this in Settings."
                    }
                ),
                {
                    when {
                        asks ->
                            MainAction("Allow notifications", "start-notify", LineIcons.bell) {
                                notices.ask()
                            }
                        background ->
                            MainAction("Allow background use", "start-background") {
                                notices.allowBackground()
                            }
                        else -> MainAction("Start", "start-done", onClick = ::finish)
                    }
                },
                { if (asks || background) QuietAction("Not now", "start-done", ::finish) },
                later = false,
            )
        }
    }
}

@Composable
internal fun MainAction(
    text: String,
    tag: String,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    onClick: () -> Unit,
) =
    Action(
        text,
        tag,
        Modifier.fillMaxWidth().heightIn(min = 52.dp),
        enabled = enabled,
        look = Look.FILLED,
        icon = icon,
        onClick = onClick,
    )

@Composable
internal fun QuietAction(text: String, tag: String, onClick: () -> Unit) =
    TextButton(
        onClick,
        Modifier.heightIn(min = touchTarget).testTag(tag),
        colors =
            ButtonDefaults.textButtonColors(
                contentColor = MaterialTheme.colorScheme.onSurfaceVariant
            ),
    ) {
        Text(text)
    }

@Composable
internal fun StepPage(
    step: StartStep,
    title: String,
    text: AnnotatedString,
    main: @Composable () -> Unit,
    quiet: @Composable () -> Unit = {},
    later: Boolean = true,
    scroll: ScrollState = rememberScrollState(),
    artOnlyIfAllFits: Boolean = false,
    content: @Composable ColumnScope.() -> Unit = {},
) {
    val setting = LocalStart.current
    val colors = MaterialTheme.colorScheme
    Column(Modifier.fillMaxSize().bottomInset().testTag("getting-started")) {
        BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
            val art = (maxHeight * ART_SHARE).coerceIn(72.dp, 176.dp)
            val room = if (artOnlyIfAllFits) maxHeight - pagePadding * 2 else Dp.Infinity
            ArtAbove(
                art,
                room,
                Modifier.fillMaxWidth()
                    .verticalScroll(scroll)
                    .padding(horizontal = 24.dp, vertical = pagePadding),
            ) {
                StepBar(step, Modifier.padding(vertical = 24.dp))
                Text(
                    title,
                    Modifier.semantics { heading() }.testTag("start-step-${step.ordinal + 1}"),
                    style = pageTitle.copy(fontSize = 26.sp, lineHeight = 32.sp),
                )
                Text(
                    text,
                    Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyLarge,
                )
                content()
            }
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 8.dp)) {
            main()
            FlowRow(
                Modifier.fillMaxWidth().heightIn(min = touchTarget),
                Arrangement.SpaceEvenly,
            ) {
                quiet()
                if (later) QuietAction("Set up later", "start-later", setting::finish)
            }
        }
    }
}

internal const val GITHUB_TOOL_PAGE = "https://github.com/cli/cli/blob/trunk/docs/install_linux.md"

private val pagePadding = 32.dp
private val pageGap = 12.dp

/** The app's picture over [content], left out when the two together are higher than [room]. */
@Composable
private fun ArtAbove(
    art: Dp,
    room: Dp,
    modifier: Modifier,
    content: @Composable ColumnScope.() -> Unit,
) =
    Layout(
        listOf(
            { AppArt(art) },
            { Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(pageGap), content = content) },
        ),
        modifier,
    ) { (pictures, pages), constraints ->
        val page = pages.single().measure(constraints)
        val picture = pictures.single().measure(constraints.copy(minWidth = 0, minHeight = 0))
        val above = picture.height + pageGap.roundToPx()
        val fits = page.height + above <= room.toPx()
        layout(page.width, page.height + if (fits) above else 0) {
            if (fits) picture.placeRelative((page.width - picture.width) / 2, 0)
            page.placeRelative(0, if (fits) above else 0)
        }
    }

@Composable
private fun StepBar(step: StartStep, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    val steps = StartStep.entries.size
    Row(
        modifier.fillMaxWidth().clearAndSetSemantics {
            contentDescription = "Step ${step.ordinal + 1} of $steps"
        },
        Arrangement.spacedBy(6.dp),
    ) {
        for (part in StartStep.entries) {
            val fill by
                animateColorAsState(
                    if (part <= step) colors.primary else colors.surfaceContainerHigh,
                    tween(200),
                )
            Box(Modifier.weight(1f).height(4.dp).background(fill, CircleShape))
        }
    }
}

/** The picture of the launcher icon, as much of it as a launcher shows. */
@Composable
internal fun AppArt(edge: Dp, modifier: Modifier = Modifier) =
    Image(
        painterResource(R.drawable.ic_launcher_picture),
        contentDescription = null,
        modifier.size(edge).clip(RoundedCornerShape(edge / 4)).scale(ICON_LAYER / ICON_MASK),
    )

/** An adaptive icon has layers of 108 dp, of which a launcher shows the middle 72 dp. */
private const val ICON_LAYER = 108f
private const val ICON_MASK = 72f

private const val ART_SHARE = 0.32f

@Composable
private fun AgentLine(
    sessions: MachineSessions,
    agent: Agent,
    connection: MachineState.Connected,
) {
    Column(Modifier.fillMaxWidth().testTag("start-agent-${agent.id}")) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = touchTarget),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            AgentIcon(agent.id, size = 24.dp)
            Column(Modifier.weight(1f)) {
                Text(agent.displayName.marked(), style = MaterialTheme.typography.bodyLarge)
                AgentStatus(agent, sessions.setups)
            }
            AgentAction(sessions, agent, connection)
        }
        Column(Modifier.padding(start = 36.dp)) { AgentNote(sessions.setups, agent) }
    }
}

@Composable
private fun GitHubAccount(
    computer: String,
    reading: SessionResult<ForgeAccount>?,
    signsIn: Boolean,
) {
    val account =
        when (reading) {
            null -> return Text("Checking…")
            is SessionResult.Failure ->
                return Text(fileLabel(reading.message), inlineContent = marks)
            is SessionResult.Success -> reading.value
        }
    val context = LocalContext.current
    when (account.state) {
        "signed-in" -> Text("Signed in as ${account.login.orEmpty().marked()}")
        "signed-out" -> Text("Not signed in.")
        else -> Text(fileLabel(account.message.orEmpty()), inlineContent = marks)
    }
    if (account.state == "unavailable")
        Action("How to install GitHub's tool", "start-gh") {
            context.openPage(GITHUB_TOOL_PAGE)
        }
    if (account.state == "signed-in" || signsIn) return
    Text("Run this in a terminal on $computer:")
    SelectionContainer { Text("gh auth login", fontFamily = FontFamily.Monospace) }
}

/** What the agent of new sessions offers, with the mode they start in chosen. */
@Composable
private fun PermissionChoice(sessions: MachineSessions, agents: List<Agent>, scroll: ScrollState) {
    val writer = sessions.serverSettings
    val settings =
        sessions.link.directory.snapshot
            .collectAsState()
            .value
            .entities[EntityKey("settings", "machine")]
            ?.data as? EntityData.Settings
    if (settings == null) {
        Text("The server on ${sessions.name} is too old to choose this here.")
        UpdateHere(sessions)
        return
    }
    val preferences = sessions.agentPreferences.current
    val ready = agents.filter { it.isReady && !preferences.off(it.id) }
    val agent = ready.find { it.id == settings.newSessionAgent?.agent } ?: ready.firstOrNull()
    if (agent == null) {
        Text("Get an agent ready first.")
        return
    }
    val offers = agent.offers()
    if (offers.isEmpty()) {
        Text("${agent.displayName} has no choice of permissions.")
        return
    }
    val chosen = startingMode(offers, settings.defaultPermissionMode)
    val place = remember { BringIntoViewRequester() }
    LaunchedEffect(scroll.viewportSize) { place.bringIntoView() }
    Column(Modifier.selectableGroup(), Arrangement.spacedBy(8.dp)) {
        for (mode in offers.map { it.mode }) Box(
            (if (mode == chosen) Modifier.bringIntoViewRequester(place) else Modifier).clip(
                MaterialTheme.shapes.large
            )
        ) {
            Option(
                mode.wire.modeName(),
                "start-mode-${mode.wire}",
                mode == chosen,
                enabled = !writer.saving,
                detail = mode.sentence,
                icon = { ModeIcon(mode.wire) },
            ) {
                writer.save(SettingsChange(defaultPermissionMode = mode))
            }
        }
    }
    writer.failure?.let { MessageLine(it) }
}

/** The desktop app says the same in its own Getting started. */
private val PermissionMode.sentence
    get() =
        when (this) {
            PermissionMode.ASK ->
                "You approve every change, and every command that does more than read."
            PermissionMode.ACCEPT_EDITS ->
                "Changes files in the project without asking, and asks before most else."
            PermissionMode.AUTO -> "The agent decides when to ask you."
            PermissionMode.FULL_ACCESS ->
                "Runs commands and changes files without asking. Quickest, and right for a project you can restore with Git."
        }

/** Brings Getting started back on Sessions, from its first step. */
@Composable
internal fun StartAgainRow() {
    val setting = LocalStart.current
    NavRow(
        "Getting started",
        "about-start",
        if (setting.finished == false) "Shown on Sessions" else null,
    ) {
        setting.reopen()
    }
}
