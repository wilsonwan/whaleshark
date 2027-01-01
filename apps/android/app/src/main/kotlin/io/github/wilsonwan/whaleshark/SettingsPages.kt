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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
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
import io.github.wilsonwan.whaleshark.protocol.AUTOMATIC_ARCHIVE
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal val branchNames =
    mapOf(
        BranchNaming.PREFIX to "Fixed",
        BranchNaming.SEMANTIC to "Semantic",
        BranchNaming.CUSTOM to "Custom",
    )

private val branchNamingText =
    mapOf(
        BranchNaming.PREFIX to "A fixed word and a short description, like whaleshark/add-search",
        BranchNaming.SEMANTIC to "The kind of work and a short description, like feat/add-search",
        BranchNaming.CUSTOM to "The whole name follows your rules",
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
            Group(
                "Colours",
                "System switches between light and dark with Android. Wallpaper applies only to this phone.",
            )
            Segments(
                Theme.entries.map { Segment(it.label, "theme-$it") },
                Theme.entries.indexOf(phone.theme),
                Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
            ) {
                phone.choose(Theme.entries[it])
            }
            ThemeChoices(phone, false)
            ThemeChoices(phone, true)
            ChangeChoices(phone)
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
internal fun ServerPage(
    title: String,
    tag: String,
    machine: Machine?,
    machines: List<Machine>,
    pick: (String) -> Unit,
    back: (() -> Unit)?,
    forAll: Boolean = false,
    actions: List<HeaderAction> = emptyList(),
    onPhone: @Composable (sharesSettings: Boolean) -> Unit = {},
    content: @Composable ColumnScope.(SettingsTargets) -> Unit,
) {
    var one by rememberSaveable { mutableStateOf(!forAll) }
    Page(title, back, Modifier.testTag(tag), actions = actions) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 16.dp)) {
            val several = machines.size > 1
            val connected = connectedTargets(machines)
            val offersAll = forAll && several && connected.offersAll()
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
                target == null && machine.state() is MachineState.Connected ->
                    NeedsNewerServer(
                        LineIcons.server,
                        "The server on ${machine.name} is too old to change these settings here.",
                    ) {
                        it.entry.id == machine.entry.id
                    }
                target == null ->
                    Quiet(
                        LineIcons.server,
                        if (loads(machine.state())) CONNECTING
                        else "Connect to ${machine.name} to change these settings.",
                    )
                else -> {
                    if (!target.connected)
                        Caption(
                            if (loads(machine.state())) CONNECTING
                            else
                                "Not connected to ${machine.name}. Connect to change these settings.",
                            Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                        )
                    ServerSettingsOf(
                        SettingsTargets(listOf(target), all = false, several),
                        content,
                    )
                }
            }
            onPhone(
                if (all) connected.any { it.sharesSettings } else target?.sharesSettings == true
            )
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

@Composable
internal fun UpdateByItself(on: Boolean, enabled: Boolean, change: (Boolean) -> Unit) =
    SwitchRow(
        "Update by itself",
        "update-by-itself",
        on,
        "When this app has a newer server and nothing runs on the computer",
        enabled = enabled,
        change = change,
    )

internal fun onOff(on: Boolean?) = if (on == true) "On" else "Off"

internal val returnKeys =
    listOf(PickEntry("send", "Send message"), PickEntry("newline", "Insert new line"))

@Composable
private fun ReturnKey(phone: PhoneSettings) {
    PickRow(
        "Return key",
        "return-key",
        returnKeys,
        phone.returnKey,
        detail =
            "On a physical keyboard. Shift+Return inserts a new line. Ctrl+Return or Meta+Return sends.",
        choose = phone::returnKey,
    )
}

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
    val phone = LocalPhoneSettings.current
    ServerPage(
        "Sessions",
        "new-sessions",
        machine,
        machines,
        pick,
        back,
        forAll = true,
        onPhone = { sharesSettings ->
            if (!sharesSettings) {
                Group("Sending")
                ReturnKey(phone)
            }
            Group("Messages", "On this phone")
            SwitchRow(
                "Open at my last message",
                "open-at-last-message",
                phone.openAtLastMessage,
                "Open a session with the last message you sent at the top and the answer below.",
            ) {
                phone.openAtLastMessage(it)
            }
            SwitchRow(
                "Show skills in slash suggestions",
                "show-skills-in-slash",
                phone.showSkillsInSlash,
                "When off, use + → Skills to invoke a skill or type : to insert its text.",
            ) {
                phone.showSkillsInSlash(it)
            }
        },
    ) { targets ->
        val sessions = targets.sessions
        val settings = targets.settings
        val enabled = targets.enabled
        val all = targets.all
        val writer = sessions.serverSettings
        Group("New sessions")
        for (target in targets.targets) key(target.machine.entry.id) {
            FolderApprovalEntry(target.sessions, targets.targets.size > 1)
        }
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
        if (!all)
            NavRow(
                "Permissions",
                "default-mode",
                "What a new session may do without asking",
                settings.defaultPermissionMode.modeName(),
                enabled = enabled,
            ) {
                sheet = "mode"
            }
        if (!all)
            NavRow(
                "Default folder trust",
                "default-trust",
                "What a new folder starts with",
                trustNames.getValue(settings.defaultProjectTrust),
                enabled = enabled,
            ) {
                sheet = "trust"
            }
        if (!all && targets.sessions.connection?.features?.contains(PROJECT_PLACES) == true)
            NavRow(
                "Place for new folders",
                "projects-folder",
                "New folders and clones go into it",
                (settings.projectsFolder ?: NEW_PROJECTS_FOLDER).marked(),
                enabled = enabled,
            ) {
                sheet = "folder"
            }
        settings.promptSuggestions?.let {
            SwitchRow(
                "Suggest the next message",
                "prompt-suggestions",
                it,
                "After each answer. Tap Use to take it. Codex uses a little of your usage for each.",
                enabled = targets.enabled(FollowedSetting.PROMPT_SUGGESTIONS),
            ) { on ->
                targets.save(SettingsChange(promptSuggestions = on))
            }
            targets.Apart(FollowedSetting.PROMPT_SUGGESTIONS) { target ->
                onOff(target.settings.promptSuggestions)
            }
        }
        if (targets.targets.any { it.sharesSettings }) {
            Group("Sending")
            PickRow(
                "Messages while the agent works",
                "working-messages",
                listOf(
                    PickEntry("queue", "Wait for the end"),
                    PickEntry("steer", "Tell it at once"),
                ),
                if (phone.waitForEnd) "queue" else "steer",
                detail = "Applies to all computers".takeIf { !all && machines.size > 1 },
            ) {
                phone.waitForEnd(it == "queue")
            }
            ReturnKey(phone)
        }
        if (
            !all &&
                (settings.archiveAfterMerge != null ||
                    targets.supporting(AUTOMATIC_ARCHIVE) != null)
        )
            Group("Archive")
        if (!all)
            settings.archiveAfterMerge?.let { choice ->
                PickRow(
                    "Archive a session after its pull request was merged",
                    "archive-after-merge",
                    listOf(
                        PickEntry("off", "Off"),
                        PickEntry("now", "At once"),
                        PickEntry("day", "After a day"),
                        PickEntry("week", "After a week"),
                    ),
                    choice,
                    detail = "Wait for all linked pull requests to merge and for work to stop.",
                ) {
                    if (enabled) targets.save(SettingsChange(archiveAfterMerge = it))
                }
            }
        if (!all) AutomaticArchive(targets)
        if (settings.continueAfterLimit != null || settings.snoozeUntilLimit != null) {
            Group("When a limit stops an agent")
            settings.continueAfterLimit?.let {
                SwitchRow(
                    "Continue when the limit resets",
                    "continue-after-limit",
                    it,
                    "Up to three times in a row",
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
                    "Snooze the session until then",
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
        val titleWriter = settings.titleWriter?.takeUnless { all }
        val titles = targets.supporting(SESSION_TITLE_INSTRUCTIONS)
        if (titleWriter != null || titles != null) {
            Group("Titles and branch names")
            if (titleWriter != null)
                key(sessions) {
                    TitleWriterRow(
                        sessions,
                        titleWriter,
                        settings.titleApi,
                        settings.titleKeySet,
                        enabled,
                    ) { message ->
                        interrupted = "${sessions.name}: $message"
                    }
                }
            if (titles != null)
                TitleInstructionsSetting(titles, targets.targets - titles.targets.toSet())
        }
        if (!all && WINDOWS_SHELL in sessions.connection?.features.orEmpty())
            key(sessions) { WindowsShellSetting(targets) }
        if (all) {
            Group("Power")
            ComparePower(machines, targets)
        } else
            settings.keepAwake?.let {
                Group("Power")
                SwitchRow(
                    "Keep awake while an agent works",
                    "keep-awake",
                    it,
                    "Closing the lid or a low battery still puts the computer to sleep",
                    enabled = enabled,
                ) { on ->
                    targets.save(SettingsChange(keepAwake = on))
                }
            }
        if (!all) {
            val discovery =
                settings.discoverSessionPorts?.takeIf {
                    sessions.connection?.features?.contains(SESSION_SERVERS) == true
                }
            val access = AGENT_BROWSER_ACCESS in sessions.connection?.features.orEmpty()
            if (access || discovery != null || settings.allowPortForwardStreams != null)
                Group("Browser")
            if (access)
                SwitchRow(
                    "Agent browser access",
                    "agent-browser-access",
                    settings.agentBrowserAccess ?: true,
                    "Let agents use Browser on this computer unless a folder chooses otherwise. Changes apply when the agent next starts.",
                    enabled = enabled,
                ) { on ->
                    targets.save(SettingsChange(agentBrowserAccess = on))
                }
            discovery?.let {
                SwitchRow(
                    "Find local servers",
                    "find-local-servers",
                    it,
                    "Looks for programs serving pages on ${sessions.name.marked()}. Turning this off leaves running programs and open pages alone.",
                    enabled = enabled,
                ) { on ->
                    targets.save(SettingsChange(discoverSessionPorts = on))
                }
            }
            settings.allowPortForwardStreams?.let {
                SwitchRow(
                    "Allow port forwarding",
                    "port-forwarding",
                    it,
                    "Lets the browser in Whaleshark open pages that programs on ${sessions.name.marked()} serve",
                    enabled = enabled,
                ) { on ->
                    targets.save(SettingsChange(allowPortForwardStreams = on))
                }
            }
        }
        settings.updateByItself?.let {
            Group("Updates")
            UpdateByItself(it, targets.enabled(FollowedSetting.UPDATE_BY_ITSELF)) { on ->
                targets.save(SettingsChange(updateByItself = on))
            }
            targets.Apart(FollowedSetting.UPDATE_BY_ITSELF) { target ->
                onOff(target.settings.updateByItself)
            }
        }
        if (all)
            OfEachComputer(
                "Every computer has its own writer of titles, permissions, folder trust, agent browser access and port forwarding"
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
                DefaultModeSheet(settings.defaultPermissionMode, close) {
                    targets.save(SettingsChange(defaultPermissionMode = it))
                }
            "folder" -> ProjectsFolderSheet(targets, close)
            "trust" ->
                Sheet("Default folder trust", close) {
                    Caption(
                        "What a new folder starts with",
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
private fun ProjectsFolderSheet(targets: SettingsTargets, close: () -> Unit) {
    val connection = targets.sessions.connection ?: return
    FolderSheet(
        "Place for new folders",
        targets.sessions,
        connection,
        close,
        more = {
            if (targets.settings.projectsFolder != null)
                Action("Use $NEW_PROJECTS_FOLDER", "projects-folder-usual") {
                    targets.save(SettingsChange(clearProjectsFolder = true))
                    close()
                }
        },
    ) {
        targets.save(SettingsChange(projectsFolder = it))
        close()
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
    automatic: String = "The agent used last, or the first ready one",
    folder: EntityData.Project? = null,
    save: (SettingsChange) -> Unit = sessions.serverSettings::save,
) {
    val titles = titleWriter != null
    val writer = sessions.serverSettings
    val connection = sessions.connection
    LaunchedEffect(connection) { connection?.let { sessions.agents.refresh(it) } }
    val preferences = sessions.folderPreferences(folder)
    val agents =
        sessions.agents.cached.filter {
            (!titles || it.canWriteTitles) && (folder == null || !preferences.off(it.id))
        }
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
                if (titles) preferences?.mapValues { it.value.copy(off = false) } else preferences,
        )
    AgentSheet(
        choices,
        Running(choices),
        sheet,
        title = if (titles) "Written by" else "Model",
        automatic =
            Automatic(automatic, preset == null) {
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
                "Folder",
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
                "Fixed word",
                "branch-prefix",
                settings.branchPrefix.orEmpty(),
                "Leave empty for the description alone.",
                targets.enabled(FollowedSetting.BRANCH_PREFIX),
            ) {
                targets.save(SettingsChange(branchPrefix = it))
            }
            targets.Apart(FollowedSetting.BRANCH_PREFIX) { target ->
                target.settings.branchPrefix.orEmpty().ifEmpty { "no word" }
            }
        }
        if (naming == BranchNaming.CUSTOM) {
            TextSetting(
                owner,
                "Your rules",
                "branch-instructions",
                settings.branchInstructions.orEmpty(),
                "Leave empty for a short description.",
                targets.enabled(FollowedSetting.BRANCH_INSTRUCTIONS),
                lines = 3,
            ) {
                targets.save(SettingsChange(branchInstructions = it))
            }
            targets.Apart(FollowedSetting.BRANCH_INSTRUCTIONS) { target ->
                target.settings.branchInstructions.orEmpty().ifEmpty { "none" }
            }
        }
        SwitchRow(
            "Fetch first",
            "fetch-before-worktree",
            phone.fetchBeforeWorktree,
            "Start from the newest version of the branch",
        ) {
            phone.fetchBeforeWorktree(it)
        }
        targets.supporting(WORKTREE_PREPARATION)?.let { supported ->
            SwitchRow(
                "Prepare worktrees while typing",
                "prepare-worktrees",
                supported.settings.prepareWorktrees == true,
                "Uses disk space before Send. Unused copies are cleared after five minutes.",
                enabled = supported.enabled,
            ) {
                supported.save(SettingsChange(prepareWorktrees = it))
            }
        }
        if (settings.worktreeIdleDays != null || settings.worktreeSweep != null) Group("Clean up")
        settings.worktreeIdleDays?.let { days ->
            NavRow(
                "Suggest worktrees not used for",
                "idle-days",
                "They are never removed for this alone",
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
                "Remove merged ones by itself",
                "worktree-sweep",
                on,
                "Once a day, with their branches, and only when everything is committed and pushed",
                targets.enabled(FollowedSetting.WORKTREE_SWEEP),
            ) {
                targets.save(SettingsChange(worktreeSweep = it))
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
    TypedSetting(title, tag, typed, saved, help, enabled, { typed = it }, lines, save = save)
}

/** A field whose text the caller holds, with what to do while it is not what is [saved]. */
@Composable
internal fun TypedSetting(
    title: String,
    tag: String,
    typed: String,
    saved: String,
    help: String,
    enabled: Boolean,
    type: (String) -> Unit,
    lines: Int = 1,
    refused: Boolean = false,
    focus: FocusRequester? = null,
    placeholder: String? = null,
    edited: Boolean = typed != saved,
    save: (String) -> Unit,
) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        OutlinedTextField(
            typed,
            type,
            Modifier.fillMaxWidth()
                .testTag(tag)
                .then(if (focus == null) Modifier else Modifier.focusRequester(focus)),
            enabled = enabled,
            label = { Text(title) },
            placeholder =
                if (placeholder == null) null
                else {
                    { Text(placeholder) }
                },
            supportingText = { Text(help) },
            isError = refused,
            singleLine = lines == 1,
            minLines = lines,
        )
        if (edited)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Action("Save", "$tag-save", enabled = enabled && !refused, look = Look.FILLED) {
                    save(typed)
                }
                Action("Undo", "$tag-undo") { type(saved) }
            }
    }
}

@Composable
private fun IdleDaysSheet(days: Int, close: () -> Unit, save: (Int) -> Unit) {
    var typed by rememberSaveable { mutableStateOf("$days") }
    val value = typed.trim().toIntOrNull()?.takeIf { it in 1..365 }
    Sheet("Suggest worktrees not used for", close) {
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
                        else "They are never removed for this alone"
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

/** What new sessions on a computer may do without asking. */
@Composable
internal fun DefaultModeSheet(
    current: String,
    close: () -> Unit,
    choose: (PermissionMode) -> Unit,
) =
    Sheet("Permissions", close) {
        Caption(
            "What a new session may do without asking",
            Modifier.padding(horizontal = 24.dp),
        )
        Column(Modifier.padding(vertical = 8.dp)) {
            for (mode in PermissionMode.entries) Option(
                mode.wire.modeName(),
                "mode-${mode.wire}",
                current == mode.wire,
            ) {
                choose(mode)
                close()
            }
        }
    }
