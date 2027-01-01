package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.computers.OtherComputers
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.PhoneKeys
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.SESSION_TITLE_INSTRUCTIONS
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.WINDOWS_SHELL
import io.github.wilsonwan.whaleshark.setup.UpdateStage
import io.github.wilsonwan.whaleshark.theme.LineIcons

/** A page of Settings, or a place in the side sheet that only search shows here. */
internal class SettingsEntry(
    val id: String,
    val title: String,
    val group: String,
    val icon: ImageVector,
    val words: String,
    val place: Boolean = false,
    val parent: String? = null,
)

/** About stands by itself, under a line. */
private const val ABOUT = ""

internal val settingsEntries =
    listOf(
        SettingsEntry(
            "appearance",
            "Appearance",
            "This phone",
            LineIcons.moon,
            "theme colours colour color mode light dark system wallpaper full screen sessions message size preview code font",
        ),
        SettingsEntry(
            "speech",
            "Dictation and voice",
            "This phone",
            LineIcons.mic,
            "speech",
        ),
        SettingsEntry(
            "dictation",
            "Dictation",
            "This phone",
            LineIcons.mic,
            "voice speech microphone cloud model key clean up try download",
            parent = "speech",
        ),
        SettingsEntry(
            "word-list",
            "Word list",
            "This phone",
            LineIcons.bookA,
            "dictation words vocabulary terms spelling names heard as",
            parent = "speech",
        ),
        SettingsEntry(
            "read-aloud",
            "Read aloud",
            "This phone",
            LineIcons.volume2,
            "speech voice speak listen text to speech tts kokoro speed code blocks sample",
            parent = "speech",
        ),
        SettingsEntry(
            "conversation",
            "Voice conversation",
            "This phone",
            LineIcons.audioLines,
            "talk pause answers read full first part speech",
            parent = "speech",
        ),
        SettingsEntry(
            "notifications",
            "Notifications",
            "This phone",
            LineIcons.bell,
            "alerts approval question finished failed sound",
        ),
        SettingsEntry(
            "lock",
            "App lock",
            "This phone",
            LineIcons.lockKeyhole,
            "lock unlock fingerprint screen lock hide titles privacy",
        ),
        SettingsEntry(
            "key",
            "This phone's key",
            "Connections",
            LineIcons.keyRound,
            "phone key ssh public key copy by hand",
            parent = "connections",
        ),
        SettingsEntry(
            "agents",
            "Agents",
            "Agents",
            LineIcons.bot,
            "set up sign in install update turn off models",
        ),
        SettingsEntry(
            "connections",
            "Connections",
            "Agents",
            LineIcons.server,
            "machines servers ssh connect add same settings everywhere all devices share synchronise sync",
        ),
        SettingsEntry(
            "new-sessions",
            "Sessions",
            "Agents",
            LineIcons.squarePen,
            "new sessions agent browser access screenshot model thinking level title writer written by titles model api key default permission mode permissions trust folder approvals revoke limit resets continue snooze until composer suggest next messages prompt prediction show skills in slash suggestions power keep awake open at my last message answer return key enter physical keyboard send message insert new line",
        ),
        SettingsEntry(
            "worktrees",
            "Worktrees",
            "Agents",
            LineIcons.gitBranch,
            "branch names prefix fixed word kind of work semantic your own rules custom instructions fetch first before creating newest cleanup clean up suggest propose remove merged automatically by itself folder",
        ),
        SettingsEntry(
            "commits",
            "Commits and PRs",
            "Agents",
            LineIcons.gitPullRequest,
            "commit message pull request text title description style like this repository conventional commits your own rules ticket use the repository's template leave out agent credit co-author co-authored-by attribution merge squash keep default branch up to date auto pull",
        ),
        SettingsEntry(
            "hub",
            "Hub",
            "Agents",
            LineIcons.router,
            "always on choose change computer",
        ),
        SettingsEntry(
            "hub-notices",
            "Notices",
            "Hub",
            LineIcons.bell,
            "notifications while closed asleep collects background permission battery",
            parent = "hub",
        ),
        SettingsEntry(
            "hub-computers",
            "Computers on the hub",
            "Hub",
            LineIcons.server,
            "work working on other computers reach ssh join remove change turn off devices approve let in phone MCP servers",
            parent = "hub",
        ),
        SettingsEntry(
            "hub-guests",
            "Guest links",
            "Hub",
            LineIcons.link,
            "guests share a session watch",
            parent = "hub",
        ),
        SettingsEntry(
            "hub-tailscale",
            "Tailscale",
            "Hub",
            LineIcons.globe,
            "sign in out network",
            parent = "hub",
        ),
        SettingsEntry(
            "hub-privacy",
            "What the hub can see",
            "Hub",
            LineIcons.info,
            "privacy how this works",
            parent = "hub",
        ),
        SettingsEntry("mcp", "MCP servers", "Agents", LineIcons.plug, "tools servers"),
        SettingsEntry(
            "diagnostics",
            "Diagnostics",
            ABOUT,
            LineIcons.activity,
            "slow failed failures error errors log logs telemetry performance speed time keep a record of what happened delete turn off save to a file export debug problems crash crashed why the app closed by itself this phone",
        ),
        SettingsEntry(
            "about",
            "About",
            ABOUT,
            LineIcons.info,
            "storage space diagnostics version copy check for updates now release notes what's new connections server getting started help report a problem bug issue details source code github project licence license mit open source licences licenses legal notices",
        ),
        SettingsEntry(
            "projects",
            "Folders",
            "Menu",
            LineIcons.folder,
            "folders trust add rename",
            place = true,
        ),
        SettingsEntry(
            "archived",
            "Archived sessions",
            "Menu",
            LineIcons.archive,
            "archive restore old",
            place = true,
        ),
    )

/** The entries whose words hold every word of [query], or the pages when it is blank. */
internal fun settingsMatches(
    query: String,
    sharesSettings: Boolean = false,
    titleInstructions: Boolean = true,
    windowsShell: Boolean = false,
    aliases: Map<String, String> = emptyMap(),
): List<SettingsEntry> {
    val terms = query.trim().lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
    if (terms.isEmpty()) return settingsEntries.filter { !it.place && it.parent == null }
    val sessionWords = buildString {
        if (sharesSettings)
            append(" messages while the agent works send wait for the end tell it at once")
        if (titleInstructions) append(" title instructions language")
        if (windowsShell) append(" shell terminals powershell git bash commands worktree setup")
    }
    return settingsEntries.filter { entry ->
        val extra = if (entry.id == "new-sessions") sessionWords else ""
        val text =
            "${entry.group} ${entry.title} ${entry.words}$extra ${aliases[entry.id].orEmpty()}"
                .lowercase()
        terms.all { it in text }
    }
}

internal data class SettingsKeywords(
    val sharesSettings: Boolean = false,
    val titleInstructions: Boolean = false,
    val windowsShell: Boolean = false,
) {
    fun matches(query: String, aliases: Map<String, String> = emptyMap()) =
        settingsMatches(query, sharesSettings, titleInstructions, windowsShell, aliases)
}

@Composable
internal fun settingsKeywords(machine: Machine?, machines: List<Machine>): SettingsKeywords {
    val connected = connectedTargets(machines)
    val targets =
        if (machines.size > 1 && connected.offersAll()) connected
        else listOfNotNull(machine?.settingsTarget())
    return SettingsKeywords(
        targets.any { it.sharesSettings },
        targets.any { SESSION_TITLE_INSTRUCTIONS in it.sessions.connection?.features.orEmpty() },
        targets.any { WINDOWS_SHELL in it.sessions.connection?.features.orEmpty() },
    )
}

@Composable
internal fun SettingsScreen(
    page: String?,
    machine: Machine?,
    machines: List<Machine>,
    notifies: Boolean?,
    back: () -> Unit,
    open: (page: String) -> Unit,
) {
    var query by rememberSaveable { mutableStateOf<String?>(null) }
    val values = settingsValues(machine, machines.size, notifies)
    Page(
        "Settings",
        back,
        Modifier.testTag("settings"),
        actions =
            listOf(
                HeaderAction(LineIcons.search, "Search settings", "settings-search-open") {
                    query = ""
                }
            ),
        search =
            query?.let {
                HeaderSearch(it, "Search settings", "settings-search", { text -> query = text }) {
                    query = null
                }
            },
    ) {
        val shown = settingsKeywords(machine, machines).matches(query.orEmpty())
        LazyColumn(
            Modifier.weight(1f).testTag("settings-list"),
            contentPadding = PaddingValues(vertical = 12.dp),
        ) {
            if (shown.isEmpty())
                item(key = "none", contentType = "none") {
                    Quiet(LineIcons.search, "No settings match.")
                }
            for ((group, entries) in shown.groupBy { it.group }) {
                item(key = "group-$group", contentType = "group") {
                    if (group == ABOUT)
                        HorizontalDivider(Modifier.padding(horizontal = 20.dp, vertical = 12.dp))
                    else SectionHeading(group, side = 20.dp)
                }
                items(entries, key = { it.id }, contentType = { "row" }) { entry ->
                    NavRow(
                        entry.title,
                        "settings-${entry.id}",
                        entry.icon,
                        values[entry.id],
                        selected = page == entry.id,
                    ) {
                        open(entry.id)
                    }
                }
            }
        }
    }
}

/** The short current value of each page, where there is one. */
@Composable
private fun settingsValues(
    machine: Machine?,
    connections: Int,
    notifies: Boolean?,
): Map<String, String> {
    val lock = LocalAppLock.current?.settings?.collectAsState()?.value
    fun onOff(on: Boolean) = if (on) "On" else "Off"
    val phone = LocalPhoneSettings.current
    val directory = machine?.directory()
    val settings =
        directory?.entities?.get(EntityKey("settings", "machine"))?.data as? EntityData.Settings
    val mcp = directory?.entities?.get(EntityKey("mcp", "machine"))?.data as? EntityData.Mcp
    val sessions = machine?.sessions
    return buildMap {
        put("appearance", phone.theme.label)
        notifies?.let { put("notifications", onOff(it)) }
        lock?.let { put("lock", onOff(it.enabled)) }
        put("connections", if (connections == 0) "None" else "$connections")
        if (settings != null && sessions != null && settings.knowsNewSessionAgent)
            put("new-sessions", presetText(sessions, settings.newSessionAgent))
        settings?.branchNaming?.let { put("worktrees", branchNames.getValue(it)) }
        settings?.gitTextStyle?.let { put("commits", it.label) }
        mcp?.let {
            put(
                "mcp",
                if (it.servers.isEmpty()) "None"
                else "${it.servers.count { server -> server.enabled }} of ${it.servers.size} on",
            )
        }
        put("about", shownAppVersion)
    }
}

@Composable
internal fun ConnectionsPage(
    sources: List<HomeSource>,
    machines: List<Machine>,
    dialogs: ServerDialogs,
    back: (() -> Unit)?,
    actions: ConnectionActions,
    others: OtherComputers?,
    shell: Shell,
    phoneKey: () -> Unit,
    byHand: (ListedComputer) -> Unit,
) {
    var asksFor by remember { mutableStateOf<List<ListedComputer>?>(null) }
    val attempt = others?.connecting?.collectAsState()?.value
    fun connect(computers: List<ListedComputer>) {
        if (shell.needsPermission(computers.flatMap { it.reachedAt() })) asksFor = computers
        else others?.connect(computers)
    }
    if (others != null && attempt != null)
        return ConnectPage(
            attempt,
            ::connect,
            {
                others.stop()
                byHand(it)
            },
            others::stop,
        )
    asksFor?.let {
        AskForLocalNetwork {
            asksFor = null
            shell.refreshPermission()
            others?.connect(it)
        }
    }
    Page("Connections", back, Modifier.testTag("connections")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            if (sources.isEmpty()) Quiet(LineIcons.server, "No connections yet.")
            ConnectionRows(sources, machines, dialogs, actions)
            others?.let { YourOtherComputers(it, ::connect) }
            ShareSwitch()
            NavRow(
                "This phone's key",
                "connections-key",
                "Only for a computer you connect by hand",
                onClick = phoneKey,
            )
        }
    }
}

@Composable
internal fun ConnectionPage(
    openSession: (String) -> Unit,
    machine: Machine,
    dialogs: ServerDialogs,
    back: (() -> Unit)?,
    connect: () -> Unit,
    identify: () -> Unit,
    open: (page: String) -> Unit,
    keys: PhoneKeys,
) {
    val state = machine.state()
    val refusal = state.refusal()
    val directory = machine.directory()
    val panel = machine.server
    val connected = state is MachineState.Connected
    val installs = machine.installs()
    val repair = panel?.view()?.repair == true && state !is MachineState.NeedsPerson
    val showsServer =
        panel != null &&
            (installs || repair || state.needsServerCard() || !connected && machine.installFailed())
    Page(machine.name, back, Modifier.testTag("connection"), icon = machine.icon) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
                Arrangement.spacedBy(6.dp),
            ) {
                if (!installs && !repair) {
                    if (refusal == null) ConnectionStatus(state)
                    else RefusalText(machine.name, machine.entry.user, refusal, state, keys)
                }
                if (showsServer) ServerCard(machine, panel, dialogs)
                else UpdateSection(machine, look = Look.FILLED)
                val goesOn =
                    machine.updateStage().let {
                        it is UpdateStage.Waiting || it is UpdateStage.Updating
                    }
                if (refusal != null && !installs && !repair && !goesOn)
                    when (refusal) {
                        ConnectionRefusal.HOST_KEY_CHANGED ->
                            Action(refusal.button, "review-key", look = Look.FILLED) {
                                open("edit")
                            }
                        ConnectionRefusal.PHONE_KEY_UNREADABLE ->
                            Action(refusal.button, "open-key", look = Look.FILLED) { open("key") }
                        ConnectionRefusal.APP_OLD ->
                            Action(refusal.button, "update-app", look = Look.FILLED) {
                                open("about")
                            }
                        else ->
                            Action(
                                when {
                                    refusal.connects -> refusal.button
                                    showsServer -> "Connect again"
                                    else -> "Try again"
                                },
                                "connect",
                                look = if (showsServer) Look.OUTLINED else Look.FILLED,
                                onClick = connect,
                            )
                    }
                if (connected && state.warnings().isNotEmpty())
                    Action("Review", "review-key", look = Look.FILLED) { open("edit") }
                if (
                    refusal == ConnectionRefusal.PAIRING_ENDED ||
                        refusal == ConnectionRefusal.NOT_LET_IN
                )
                    Action("Scan a code", "pair-again", icon = LineIcons.scanLine) { open("scan") }
                machine.sessions?.let { ExpiredGitHubSignIn(it, machine.name) }
                val start = LocalStart.current
                if (connected && start.finished == false)
                    Action(
                        "Continue getting started",
                        "continue-start",
                        look = Look.FILLED,
                        onClick = start::goOn,
                    )
                InStepLine(machine.entry.id)
                directory.machine?.awakeProblem?.let {
                    Text(
                        awakeProblemText(it),
                        Modifier.testTag("awake-problem"),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
                ConnectionWays(
                    machine.entry.user,
                    machine.ways(),
                    state,
                    machine.connection?.currentAttach?.target?.address,
                )
                ConnectedPhones(machine, keys)
                InUseNow(machine, openSession)
                if (state is MachineState.Incompatible) {
                    Text("Server version ${state.server.version.oneLine()}")
                }
            }
            machine.settingsTarget()?.let { target ->
                target.settings.updateByItself?.let { on ->
                    val here = SettingsTargets(listOf(target), all = false, several = true)
                    for (failure in here.failures) MessageLine(failure)
                    UpdateByItself(on, here.enabled) {
                        here.save(SettingsChange(updateByItself = it))
                    }
                }
            }
            NavRow("Name and icon", "identify", LineIcons.pencil, onClick = identify)
            NavRow("Connection settings", "configure", LineIcons.settings) { open("edit") }
            NavRow("Connection help", "check-connection", LineIcons.circleHelp) { open("help") }
            if (panel != null && !showsServer)
                NavRow("Server", "server", LineIcons.terminal) { open("server") }
        }
    }
}
