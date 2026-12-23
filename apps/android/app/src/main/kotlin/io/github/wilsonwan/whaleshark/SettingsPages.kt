package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal val branchNames =
    mapOf(
        BranchNaming.PREFIX to "Static prefix",
        BranchNaming.SEMANTIC to "Semantic prefix",
        BranchNaming.CUSTOM to "Custom instructions",
    )

private val branchNamingText =
    mapOf(
        BranchNaming.PREFIX to "Your prefix, then a short description, such as ws/add-search.",
        BranchNaming.SEMANTIC to
            "A prefix for the kind of work, then a short description, such as feat/add-search or fix/login-timeout.",
        BranchNaming.CUSTOM to "Your own instructions for the whole name.",
    )

internal val trustNames =
    mapOf(
        ProjectTrust.ASK to "Ask first",
        ProjectTrust.TRUSTED to "Trusted",
        ProjectTrust.UNTRUSTED to "Not trusted",
    )

@Composable
internal fun Group(title: String, caption: String? = null) {
    Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 4.dp)) {
        Text(
            title,
            Modifier.semantics { heading() },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            fontWeight = FontWeight.Normal,
            style = MaterialTheme.typography.titleSmall,
        )
        if (caption != null) Caption(caption)
    }
}

@Composable
internal fun Caption(text: String, modifier: Modifier = Modifier) =
    Text(
        text,
        modifier,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodySmall,
    )

@Composable
internal fun SwitchRow(
    title: String,
    tag: String,
    checked: Boolean,
    detail: String? = null,
    enabled: Boolean = true,
    side: Dp = 20.dp,
    change: (Boolean) -> Unit,
) {
    Row(
        Modifier.fillMaxWidth()
            .toggleable(checked, enabled = enabled, role = Role.Switch, onValueChange = change)
            .testTag(tag)
            .heightIn(min = 56.dp)
            .padding(horizontal = side, vertical = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            if (detail != null)
                Text(
                    detail,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
        }
        Switch(checked, onCheckedChange = null, enabled = enabled)
    }
}

@Composable
internal fun InfoRow(title: String, value: String, tag: String) {
    RowText(
        title,
        Modifier.fillMaxWidth().testTag(tag).padding(horizontal = 20.dp, vertical = 12.dp),
        value = value,
    )
}

@Composable
internal fun AppearancePage(back: (() -> Unit)?) {
    val phone = LocalPhoneSettings.current
    Page("Appearance", back, Modifier.testTag("appearance")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            Group("Theme", "System follows the light or dark setting of this phone.")
            Segments(
                Theme.entries.map { Segment(it.label, "theme-$it") },
                Theme.entries.indexOf(phone.theme),
                Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
            ) {
                phone.choose(Theme.entries[it])
            }
            Group("Sessions")
            SwitchRow(
                "Full-screen sessions",
                "full-screen-sessions",
                phone.fullScreenSessions,
                "Hide the tab bar while a session is open. The message box then takes the bottom of the screen.",
            ) {
                phone.fullScreenSessions(it)
            }
            ReadingSection()
        }
    }
}

/**
 * A page of settings that servers keep for every device. While [forAll] and two or more computers
 * can share them, it is for all of them until the person chooses one.
 */
@Composable
private fun ServerPage(
    title: String,
    tag: String,
    machine: Machine?,
    machines: List<Machine>,
    pick: (String) -> Unit,
    back: (() -> Unit)?,
    forAll: Boolean = false,
    content: @Composable ColumnScope.(SettingsTargets) -> Unit,
) {
    var one by rememberSaveable { mutableStateOf(!forAll) }
    Page(title, back, Modifier.testTag(tag)) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            val several = machines.size > 1
            val connected = connectedTargets(machines)
            val offersAll = forAll && several && connected.any { it.settings.onlyHere != null }
            val all = offersAll && !one
            if (machine != null)
                AppliesTo(
                    machines,
                    machine.takeUnless { all },
                    if (offersAll) ({ one = false }) else null,
                ) {
                    one = true
                    pick(it)
                }
            val target = machine?.settingsTarget()
            when {
                machine?.sessions == null ->
                    Quiet(LineIcons.server, "Add a connection to change these settings.")
                all ->
                    ServerSettingsOf(
                        SettingsTargets(
                            connected.sortedBy { it.settings.onlyHere == null },
                            all = true,
                            several = true,
                        ),
                        content,
                    )
                target == null ->
                    Quiet(
                        LineIcons.server,
                        if (machine.state() is MachineState.Connected)
                            "Update the server on ${machine.name} to change these settings."
                        else "Connect to ${machine.name} to change these settings.",
                    )
                else -> {
                    if (!target.connected)
                        Caption(
                            "Not connected to ${machine.name}. Connect to change these settings.",
                            Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                        )
                    ServerSettingsOf(
                        SettingsTargets(listOf(target), all = false, several),
                        content,
                    )
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.ServerSettingsOf(
    targets: SettingsTargets,
    content: @Composable ColumnScope.(SettingsTargets) -> Unit,
) {
    for (failure in targets.failures) Box(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
        MessageLine(failure)
    }
    content(targets)
}

/** Without a [machine] it is all of them, which [all] chooses. */
@Composable
private fun AppliesTo(
    machines: List<Machine>,
    machine: Machine?,
    all: (() -> Unit)?,
    pick: (String) -> Unit,
) {
    if (machines.size < 2) return
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Text(
            "Applies to",
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.labelLarge,
        )
        ConnectionChip(machines, machine, all = all, choose = pick)
    }
}

/** Names the settings of a page that every computer has for itself. */
@Composable
private fun OfEachComputer(settings: String) =
    Caption(
        "$settings. Choose a computer above to see its own.",
        Modifier.padding(start = 20.dp, end = 20.dp, top = 20.dp).testTag("of-each-computer"),
    )

private fun onOff(on: Boolean?) = if (on == true) "On" else "Off"

@Composable
internal fun NewSessionsPage(
    machine: Machine?,
    machines: List<Machine>,
    pick: (String) -> Unit,
    back: (() -> Unit)?,
) {
    var sheet by rememberSaveable { mutableStateOf<String?>(null) }
    var interrupted by remember { mutableStateOf<String?>(null) }
    interrupted?.let { message ->
        AlertDialog(
            onDismissRequest = { interrupted = null },
            title = { Text("Model API save interrupted") },
            text = { Text(message) },
            confirmButton = { Action("OK", "api-interrupted") { interrupted = null } },
        )
    }
    ServerPage("Sessions", "new-sessions", machine, machines, pick, back, forAll = true) { targets
        ->
        val sessions = targets.sessions
        val settings = targets.settings
        val enabled = targets.enabled
        val all = targets.all
        val writer = sessions.serverSettings
        Group("New sessions")
        if (settings.knowsNewSessionAgent)
            NavRow(
                "Agent and model",
                "preset",
                value = presetText(sessions, settings.newSessionAgent),
                enabled = targets.enabled(FollowedSetting.NEW_SESSION_AGENT),
            ) {
                writer.presetSheet.show()
            }
        targets.Apart(FollowedSetting.NEW_SESSION_AGENT) {
            presetText(it.sessions, it.settings.newSessionAgent)
        }
        settings.titleWriter
            ?.takeUnless { all }
            ?.let { titleWriter ->
                key(sessions) {
                    TitleWriterRow(sessions, titleWriter, settings.titleApi, enabled) { message ->
                        interrupted = "${sessions.name}: $message"
                    }
                }
            }
        if (!all)
            NavRow(
                "Default permission mode",
                "default-mode",
                value = settings.defaultPermissionMode.modeName(),
                enabled = enabled,
            ) {
                sheet = "mode"
            }
        if (!all)
            NavRow(
                "Default project trust",
                "default-trust",
                value = trustNames.getValue(settings.defaultProjectTrust),
                enabled = enabled,
            ) {
                sheet = "trust"
            }
        if (settings.continueAfterLimit != null || settings.snoozeUntilLimit != null) {
            Group(
                "When a limit stops a turn",
                "Snooze lasts until a known reset. Continuation sends a fixed message one minute after the reset, up to three automatic turns in a row. Sending a message or switching continuation off cancels it. Both can be on together.",
            )
            settings.continueAfterLimit?.let {
                SwitchRow(
                    "Continue after the limit resets",
                    "continue-after-limit",
                    it,
                    enabled = targets.enabled(FollowedSetting.CONTINUE_AFTER_LIMIT),
                ) { on ->
                    targets.save(SettingsChange(continueAfterLimit = on))
                }
                targets.Apart(FollowedSetting.CONTINUE_AFTER_LIMIT) { target ->
                    onOff(target.settings.continueAfterLimit)
                }
            }
            settings.snoozeUntilLimit?.let {
                SwitchRow(
                    "Snooze until the limit resets",
                    "snooze-until-limit",
                    it,
                    enabled = targets.enabled(FollowedSetting.SNOOZE_UNTIL_LIMIT),
                ) { on ->
                    targets.save(SettingsChange(snoozeUntilLimit = on))
                }
                targets.Apart(FollowedSetting.SNOOZE_UNTIL_LIMIT) { target ->
                    onOff(target.settings.snoozeUntilLimit)
                }
            }
        }
        if (!all)
            settings.keepAwake?.let {
                Group("Power")
                SwitchRow(
                    "Keep awake while an agent works",
                    "keep-awake",
                    it,
                    "The computer does not go to sleep by itself until every agent is done or waits for you. Closing the lid, choosing Sleep and a low battery still put it to sleep.",
                    enabled = enabled,
                ) { on ->
                    targets.save(SettingsChange(keepAwake = on))
                }
            }
        settings.promptSuggestions?.let {
            Group("Composer")
            SwitchRow(
                "Suggest next prompt",
                "prompt-suggestions",
                it,
                "After a turn, show the message the agent predicts you send next. Tap Use or swipe right on the empty composer to put it in the composer. For some agents each suggestion counts toward usage: for Codex each one is an extra small request.",
                enabled = targets.enabled(FollowedSetting.PROMPT_SUGGESTIONS),
            ) { on ->
                targets.save(SettingsChange(promptSuggestions = on))
            }
            targets.Apart(FollowedSetting.PROMPT_SUGGESTIONS) { target ->
                onOff(target.settings.promptSuggestions)
            }
        }
        if (all)
            OfEachComputer(
                "Every computer has its own title writer, permission mode, project trust and power setting"
            )
        if (writer.presetSheet.open)
            PresetSheet(
                sessions,
                settings.newSessionAgent,
                writer.presetSheet,
                save = targets::save,
            )
        val close = { sheet = null }
        when (sheet) {
            "mode" ->
                Sheet("Default permission mode", close) {
                    Caption(
                        "New sessions start in this mode, or in the nearest mode their agent offers.",
                        Modifier.padding(horizontal = 24.dp),
                    )
                    Column(Modifier.padding(vertical = 8.dp)) {
                        for (mode in PermissionMode.entries) Option(
                            mode.wire.modeName(),
                            "mode-${mode.wire}",
                            settings.defaultPermissionMode == mode.wire,
                        ) {
                            targets.save(SettingsChange(defaultPermissionMode = mode))
                            close()
                        }
                    }
                }
            "trust" ->
                Sheet("Default project trust", close) {
                    Caption(
                        "What a newly added project starts with.",
                        Modifier.padding(horizontal = 24.dp),
                    )
                    Column(Modifier.padding(vertical = 8.dp)) {
                        for ((trust, name) in trustNames) Option(
                            name,
                            "trust-${trust.wire}",
                            settings.defaultProjectTrust == trust,
                        ) {
                            targets.save(SettingsChange(defaultProjectTrust = trust))
                            close()
                        }
                    }
                }
        }
    }
}

@Composable
internal fun presetText(sessions: MachineSessions, preset: NewSessionAgent?): String {
    if (preset == null) return "Automatic"
    val lists = sessions.models
    DisposableEffect(lists, preset.agent) { onDispose(lists.hold(preset.agent)) }
    val model =
        sessions.connection?.let { lists.offered(it, preset.agent) }?.find { it.id == preset.model }
    val level = preset.thinkingLevel
    return listOfNotNull(
            sessions.agents.name(preset.agent),
            model?.name ?: preset.model,
            model?.thinkingLevels?.find { it.id == level }?.name ?: level,
        )
        .joinToString(" · ") { it.oneLine() }
}

@Composable
internal fun PresetSheet(
    sessions: MachineSessions,
    preset: NewSessionAgent?,
    sheet: AgentSheetState,
    titleWriter: TitleWriter? = null,
    api: TitleApi? = null,
    save: (SettingsChange) -> Unit = sessions.serverSettings::save,
) {
    val titles = titleWriter != null
    val writer = sessions.serverSettings
    val connection = sessions.connection
    LaunchedEffect(connection) { connection?.let { sessions.agents.refresh(it) } }
    val agents = sessions.agents.cached.filter { !titles || it.canWriteTitles }
    val agent =
        agents.find {
            it.id == preset?.agent && (!titles || it.state == AgentState.READY)
        } ?: agents.firstOrNull { it.state == AgentState.READY }
    val lists = sessions.models
    DisposableEffect(lists, agent?.id) { onDispose(agent?.let { lists.hold(it.id) } ?: {}) }
    fun offered(id: String) = connection?.let { lists.offered(it, id) }
    val models = agent?.let { offered(it.id) }
    fun choose(next: NewSessionAgent) =
        save(
            if (titles)
                SettingsChange(
                    titleWriter = TitleWriter.Chosen(next.agent, next.model, next.thinkingLevel)
                )
            else SettingsChange(newSessionAgent = next)
        )
    val mine = preset?.takeIf { it.agent == agent?.id }
    val choices =
        AgentChoices(
            lists,
            connection,
            agent,
            agent?.id,
            mine?.let { ModelChoice(it.model, it.thinkingLevel, it.fast) } ?: ModelChoice(),
            mode = null,
            busy = writer.saving,
            modeBusy = true,
            failure = writer.failure.takeUnless { titles },
            chooseModel = { next ->
                if (agent != null) {
                    val model = next.running(models.orEmpty())
                    choose(
                        NewSessionAgent(
                            agent.id,
                            model?.id ?: next.model,
                            next.level ?: model?.defaultThinkingLevel,
                            next.fast && model?.fast == true,
                        )
                    )
                }
            },
            chooseMode = {},
            agents = agents,
            starting = true,
            stars = sessions.stars.on(connection),
            chooseOther = { (id, wanted) ->
                val model = ModelChoice(wanted).running(offered(id).orEmpty())
                choose(NewSessionAgent(id, model?.id ?: wanted, model?.defaultThinkingLevel))
            },
            speed = !titles,
            ultracode = false,
            chosen = mine != null,
            preferences =
                sessions.agentPreferences.current?.let { preferences ->
                    if (titles) preferences.mapValues { it.value.copy(off = false) }
                    else preferences
                },
        )
    AgentSheet(
        choices,
        Running(choices),
        sheet,
        title = if (titles) "Title writer" else "Model",
        automatic =
            Automatic("The agent used last, or the first ready one", preset == null) {
                    save(SettingsChange(clearNewSessionAgent = true))
                }
                .takeUnless { titles },
        options =
            titleWriter?.let {
                {
                    TitleOptions(it, api, writer.saving, writer.titleWriterFailure) { next ->
                        save(SettingsChange(titleWriter = next))
                    }
                }
            },
    )
}

@Composable
internal fun WorktreesPage(
    machine: Machine?,
    machines: List<Machine>,
    pick: (String) -> Unit,
    back: (() -> Unit)?,
) {
    val phone = LocalPhoneSettings.current
    var sheet by rememberSaveable { mutableStateOf<String?>(null) }
    ServerPage("Worktrees", "worktrees", machine, machines, pick, back, forAll = true) { targets ->
        val settings = targets.settings
        val owner = if (targets.all) "" else targets.sessions.machineId
        Group("New worktrees")
        if (!targets.all)
            InfoRow(
                "Worktree folder",
                settings.worktreeFolder ?: "worktrees in the data folder",
                "worktree-folder",
            )
        val naming = settings.branchNaming
        if (naming != null)
            NavRow(
                "Branch names",
                "branch-naming",
                value = branchNames.getValue(naming),
                enabled = targets.enabled(FollowedSetting.BRANCH_NAMING),
            ) {
                sheet = "naming"
            }
        targets.Apart(FollowedSetting.BRANCH_NAMING) { target ->
            target.settings.branchNaming?.let(branchNames::getValue).orEmpty()
        }
        if (naming == BranchNaming.PREFIX || naming == null && settings.branchPrefix != null) {
            TextSetting(
                owner,
                "Branch name prefix",
                "branch-prefix",
                settings.branchPrefix.orEmpty(),
                "Leave empty for no prefix.",
                targets.enabled(FollowedSetting.BRANCH_PREFIX),
            ) {
                targets.save(SettingsChange(branchPrefix = it))
            }
            targets.Apart(FollowedSetting.BRANCH_PREFIX) { target ->
                target.settings.branchPrefix.orEmpty().ifEmpty { "no prefix" }
            }
        }
        if (naming == BranchNaming.CUSTOM) {
            TextSetting(
                owner,
                "Branch name instructions",
                "branch-instructions",
                settings.branchInstructions.orEmpty(),
                "A model follows these for the whole name. Leave empty for a short description without a prefix.",
                targets.enabled(FollowedSetting.BRANCH_INSTRUCTIONS),
                lines = 3,
            ) {
                targets.save(SettingsChange(branchInstructions = it))
            }
            targets.Apart(FollowedSetting.BRANCH_INSTRUCTIONS) { target ->
                target.settings.branchInstructions.orEmpty().ifEmpty { "none" }
            }
        }
        Group("Fetching")
        SwitchRow(
            "Fetch before creating a worktree",
            "fetch-before-worktree",
            phone.fetchBeforeWorktree,
            "Update the remote branch before starting a new session. Turn this off to use the last fetched commit.",
        ) {
            phone.fetchBeforeWorktree(it)
        }
        if (settings.worktreeIdleDays != null || settings.worktreeSweep != null) Group("Cleanup")
        settings.worktreeIdleDays?.let { days ->
            NavRow(
                "Propose worktrees not used for",
                "idle-days",
                "Inactivity alone never causes automatic removal.",
                "$days days",
                enabled = targets.enabled(FollowedSetting.WORKTREE_IDLE_DAYS),
            ) {
                sheet = "idle"
            }
            targets.Apart(FollowedSetting.WORKTREE_IDLE_DAYS) { target ->
                "${target.settings.worktreeIdleDays} days"
            }
        }
        settings.worktreeSweep?.let { on ->
            SwitchRow(
                "Remove merged worktrees automatically",
                "worktree-sweep",
                on,
                "Removes merged worktrees and their branches only when nothing is uncommitted or unpushed. Each removal is reported in its session.",
                targets.enabled(FollowedSetting.WORKTREE_SWEEP),
            ) {
                if (it) sheet = "sweep" else targets.save(SettingsChange(worktreeSweep = false))
            }
            targets.Apart(FollowedSetting.WORKTREE_SWEEP) { target ->
                onOff(target.settings.worktreeSweep)
            }
        }
        if (targets.all) OfEachComputer("Every computer has its own worktree folder")
        val close = { sheet = null }
        when (sheet) {
            "naming" ->
                Sheet("Branch names", close) {
                    Column(Modifier.padding(vertical = 8.dp)) {
                        for ((choice, name) in branchNames) Option(
                            name,
                            "naming-${choice.wire}",
                            naming == choice,
                            detail = branchNamingText.getValue(choice),
                        ) {
                            targets.save(SettingsChange(branchNaming = choice))
                            close()
                        }
                    }
                }
            "idle" ->
                IdleDaysSheet(settings.worktreeIdleDays ?: 30, close) {
                    targets.save(SettingsChange(worktreeIdleDays = it))
                }
            "sweep" ->
                AlertDialog(
                    onDismissRequest = close,
                    title = { Text("Remove merged worktrees automatically?") },
                    text = {
                        Text(
                            (if (targets.all) "The server on each computer"
                            else "The server on ${targets.sessions.name}") +
                                " starts within a minute and then checks every day, even while no app is open. It removes merged worktrees and their branches when nothing is uncommitted or unpushed."
                        )
                    },
                    confirmButton = {
                        Action("Turn on", "confirm-sweep", look = Look.FILLED) {
                            targets.save(SettingsChange(worktreeSweep = true))
                            close()
                        }
                    },
                    dismissButton = { Action("Cancel", "cancel-sweep", onClick = close) },
                )
        }
    }
}

/** [owner] names whose setting it is, so that unsaved text never moves to another's. */
@Composable
internal fun TextSetting(
    owner: String,
    title: String,
    tag: String,
    saved: String,
    help: String,
    enabled: Boolean,
    lines: Int = 1,
    save: (String) -> Unit,
) {
    var typed by rememberSaveable(owner, saved) { mutableStateOf(saved) }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        OutlinedTextField(
            typed,
            { typed = it },
            Modifier.fillMaxWidth().testTag(tag),
            enabled = enabled,
            label = { Text(title) },
            supportingText = { Text(help) },
            singleLine = lines == 1,
            minLines = lines,
        )
        if (typed != saved)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Action("Save", "$tag-save", enabled = enabled, look = Look.FILLED) { save(typed) }
                Action("Undo", "$tag-undo") { typed = saved }
            }
    }
}

@Composable
private fun IdleDaysSheet(days: Int, close: () -> Unit, save: (Int) -> Unit) {
    var typed by rememberSaveable { mutableStateOf("$days") }
    val value = typed.trim().toIntOrNull()?.takeIf { it in 1..365 }
    Sheet("Propose worktrees not used for", close) {
        Column(
            Modifier.padding(horizontal = 24.dp, vertical = 8.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            OutlinedTextField(
                typed,
                { typed = it.filter(Char::isDigit).take(3) },
                Modifier.fillMaxWidth().testTag("idle-days-field"),
                label = { Text("Days") },
                singleLine = true,
                isError = value == null,
                supportingText = {
                    Text(
                        if (value == null) "Use 1 to 365 days."
                        else "Inactivity alone never causes automatic removal."
                    )
                },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            )
            Action("Save", "idle-days-save", enabled = value != null, look = Look.FILLED) {
                value?.let(save)
                close()
            }
        }
    }
}

private val mcpStatus =
    mapOf(
        McpStatus.NEEDS_SECRET to "Needs a credential",
        McpStatus.NEEDS_SIGN_IN to "Needs sign-in",
    )

@Composable
internal fun McpPage(
    machine: Machine?,
    machines: List<Machine>,
    pick: (String) -> Unit,
    back: (() -> Unit)?,
) {
    ServerPage("MCP servers", "mcp", machine, machines, pick, back) { targets ->
        val sessions = targets.sessions
        val enabled = targets.enabled
        val writer = sessions.serverSettings
        val mcp =
            sessions.link.directory.snapshot
                .collectAsState()
                .value
                .entities[EntityKey("mcp", "machine")]
                ?.data as? EntityData.Mcp
        when {
            mcp == null ->
                Quiet(
                    LineIcons.wrench,
                    "Update the server on ${sessions.name} to see its MCP servers.",
                )
            mcp.servers.isEmpty() ->
                Quiet(
                    LineIcons.wrench,
                    "No MCP servers on ${sessions.name}. Add them on a computer.",
                )
            else -> {
                Caption(
                    "Agents on ${sessions.name} can use the servers that are on. A project or an agent can still have its own switch.",
                    Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                )
                for (server in mcp.servers) SwitchRow(
                    server.name,
                    "mcp-${server.id}",
                    server.enabled,
                    listOfNotNull(server.target, mcpStatus[server.status]).joinToString(" · "),
                    enabled && server.id !in writer.switching,
                ) {
                    writer.enable(server.id, it)
                }
            }
        }
    }
}
