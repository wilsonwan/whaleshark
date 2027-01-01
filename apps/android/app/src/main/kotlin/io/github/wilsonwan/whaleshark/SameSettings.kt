package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.FollowedSetting
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.SettingsScope
import io.github.wilsonwan.whaleshark.protocol.keepSettingsHere
import io.github.wilsonwan.whaleshark.protocol.onlyModels
import io.github.wilsonwan.whaleshark.protocol.settingOfParts
import io.github.wilsonwan.whaleshark.saved.InStep
import io.github.wilsonwan.whaleshark.saved.Met
import io.github.wilsonwan.whaleshark.saved.SettingsStorage
import io.github.wilsonwan.whaleshark.saved.SharedSettings
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch

internal class PreferencesStorage(private val file: OrderedPreferences) : SettingsStorage {
    override suspend fun load() =
        file
            .read { stored ->
                stored.all
                    .mapNotNull { (key, text) -> (text as? String)?.let { key to it } }
                    .toMap()
            }
            .orEmpty()

    override fun save(key: String, text: String?) = file.save { putString(key, text) }
}

internal fun sharedSettings(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) =
    SharedSettings(
        PreferencesStorage(OrderedPreferences("saved-settings", scope, context, io)),
        scope,
    )

internal fun SharedSettings.followAll(scope: CoroutineScope, machines: StateFlow<List<Machine>?>) {
    var followed = emptyMap<String, MachineLink>()
    scope.launch {
        machines.filterNotNull().collect { all ->
            val now =
                all.mapNotNull { machine ->
                        machine.sessions?.let { machine.entry.id to it.link }
                    }
                    .toMap()
            for ((id, link) in followed) if (now[id] !== link) leave(id)
            for ((id, link) in now) if (followed[id] !== link) follow(id, link)
            followed = now
        }
    }
}

/** The settings every device shares, and whether the person has several computers. */
internal class Sharers(val settings: SharedSettings, val several: Boolean)

internal val LocalSharers = staticCompositionLocalOf { Sharers(sharedSettings(), false) }

/** Opens a page of Settings by its name. */
internal val LocalOpenSettings = staticCompositionLocalOf<(String) -> Unit> { {} }

@Composable
internal fun ShareSwitch() {
    val shared = LocalSharers.current.settings
    SwitchRow(
        "Same settings on all my devices",
        "same-settings",
        shared.sharing.collectAsState().value,
        "Text sizes and notifications stay as they are on this phone",
    ) {
        shared.shareWithOthers(it)
    }
}

@Composable
private fun inStep(computer: String) =
    LocalSharers.current.settings.inStep.collectAsState().value[computer]

private fun InStep.words(now: Long): String =
    when (this) {
        InStep.Same -> "Settings are the same here and there"
        InStep.Exchanging -> "Settings are being compared…"
        InStep.Off -> "Settings are not shared, as chosen in Connections"
        InStep.OldServer -> "Settings are not shared, because the server there is too old."
        InStep.Clock ->
            "Settings are not all shared, because the clocks here and there are more than a day apart. Set the right time on both, then connect again."
        is InStep.Refused -> "The server there has no room for $settings of your settings"
        is InStep.Failed ->
            "The server there did not take the settings. The app tries again." +
                last?.let { " They were last the same ${lastTime(it, now)}." }.orEmpty()
        is InStep.NotConnected ->
            last?.let { "Settings were last the same ${lastTime(it, now)}" }
                ?: "Settings are shared once it is connected"
    }

private fun lastTime(at: Long, now: Long) =
    since(at, now).let { if (it == "now") "just now" else it }

@Composable
private fun InStepText(inStep: InStep, computer: String) =
    Text(
        inStep.words(clock(MINUTE_MS)),
        Modifier.testTag("in-step-$computer"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

private const val MINUTE_MS = 60_000L

/** When the settings here and on a computer were last the same, or why they are not. */
@Composable
internal fun InStepLine(computer: String) {
    inStep(computer)?.let { InStepText(it, computer) }
}

/** Why the settings of a computer are not shared, when the person can do something about it. */
@Composable
internal fun InStepProblem(computer: String) {
    val inStep = inStep(computer)
    if (inStep == InStep.OldServer || inStep == InStep.Clock) InStepText(inStep, computer)
}

/** A notice that stays until the person read it, with a way back. */
@Composable
private fun SettledNotice(
    tag: String,
    title: String,
    text: String,
    undo: (() -> Unit)?,
    enabled: Boolean = true,
    failure: String? = null,
    read: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, top = 8.dp, end = 16.dp).testTag(tag),
        Arrangement.spacedBy(10.dp),
        Alignment.Top,
    ) {
        Icon(
            LineIcons.settings,
            contentDescription = null,
            Modifier.padding(top = 2.dp).size(18.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Column(Modifier.weight(1f)) {
            Column(
                Modifier.semantics(mergeDescendants = true) {
                    liveRegion = LiveRegionMode.Polite
                }
            ) {
                Text(title, style = MaterialTheme.typography.titleSmall)
                Text(
                    text,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            failure?.let { MessageLine(it) }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Chip("Got it", "$tag-read", enabled = enabled, onClick = read)
                Chip("Undo", "$tag-undo", enabled = enabled && undo != null) { undo?.invoke() }
            }
        }
    }
}

/** Says once what changed as this phone and a computer met the person's others. */
@Composable
internal fun MeetingNotices(machines: List<Machine>) {
    val shared = LocalSharers.current.settings
    if (shared.joinedToTell.collectAsState().value)
        return SettledNotice(
            "settings-joined",
            "Your settings are now the same on all your devices.",
            "Some that you chose here changed. Undo brings them back and keeps this phone apart.",
            shared::undoJoined,
            read = shared::dismissJoined,
        )
    val met = shared.met.collectAsState().value
    val (one, machine) =
        met.firstNotNullOfOrNull { one ->
            machines.find { it.entry.id == one.computer }?.let { one to it }
        } ?: return
    key(one.computer) { MetNotice(one, machine, shared) }
}

private val FollowedSetting.words
    get() =
        when (this) {
            FollowedSetting.NEW_SESSION_AGENT -> "agent for new sessions"
            FollowedSetting.BRANCH_PREFIX -> "fixed word of branch names"
            FollowedSetting.BRANCH_NAMING -> "branch names"
            FollowedSetting.BRANCH_INSTRUCTIONS -> "rules for branch names"
            FollowedSetting.TITLE_INSTRUCTIONS -> "instructions for session titles"
            FollowedSetting.GIT_TEXT_STYLE -> "style of commits and pull requests"
            FollowedSetting.GIT_TEXT_RULES -> "rules for commits and pull requests"
            FollowedSetting.PULL_REQUEST_TEMPLATE -> "using a pull request template"
            FollowedSetting.DROP_AGENT_CREDIT -> "leaving out agent credit"
            FollowedSetting.PROMPT_SUGGESTIONS -> "prompt suggestions"
            FollowedSetting.CONTINUE_AFTER_LIMIT -> "continuing after a limit"
            FollowedSetting.SNOOZE_UNTIL_LIMIT -> "snoozing until a limit resets"
            FollowedSetting.WORKTREE_SWEEP -> "removing merged worktrees"
            FollowedSetting.WORKTREE_IDLE_DAYS -> "days until a worktree is proposed"
            FollowedSetting.UPDATE_BY_ITSELF -> "updating by itself"
            FollowedSetting.PRICE_OVERRIDES -> "prices"
            FollowedSetting.MODEL_ALIASES -> "model names"
            FollowedSetting.ONLY_MODELS -> "models shown"
            FollowedSetting.AGENT_PREFERENCES -> "models shown"
            FollowedSetting.AGENT_DETAILS -> "names and colours of agents"
        }

@Composable
private fun MetNotice(met: Met, machine: Machine, shared: SharedSettings) {
    val scope = rememberCoroutineScope()
    var saving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val connected = machine.state() as? MachineState.Connected
    val settings = machine.directory().settings()
    val what = met.had.keys.map { it.words }.distinct().joinToString(", ")
    val undo: (() -> Unit)? =
        if (connected == null || settings == null) null
        else {
            {
                val values =
                    met.had
                        .mapNotNull { (setting, parts) ->
                            settingOfParts(setting, parts, settings.agentPreferences.orEmpty())
                                ?.let { setting to it }
                        }
                        .toMap()
                saving = true
                scope.launch {
                    val result =
                        machine.sessions?.actions?.write(connected) {
                            send(keepSettingsHere(values))
                        }
                    saving = false
                    if (result is SessionResult.Success) shared.undoMet(met.computer)
                    else failure = result.failureText(machine.name)
                }
            }
        }
    SettledNotice(
        "settings-met",
        "${machine.name} and your other computers now use the same settings.",
        "They differed in: $what. Undo lets ${machine.name} keep its own." +
            if (undo == null) " Connect to ${machine.name} to undo." else "",
        undo,
        !saving,
        failure,
    ) {
        shared.forgetMet(met.computer)
    }
}

private fun SessionResult<Unit>?.failureText(name: String) =
    (this as? SessionResult.Failure)?.displayMessage() ?: "Not connected to $name."

internal fun DirectorySnapshot.settings() =
    entities[EntityKey("settings", "machine")]?.data as? EntityData.Settings

/** Marks a setting with a value for one computer only, and leads back to the shared one. */
@Composable
internal fun OnlyHere(tag: String, enabled: Boolean, computer: String? = null, follow: () -> Unit) {
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp).testTag("only-here-$tag"),
        Arrangement.spacedBy(8.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Caption("Only on ${computer ?: "this computer"}")
        Chip(
            "Use the shared value" + computer?.let { " on $it" }.orEmpty(),
            "follow-$tag",
            enabled = enabled,
            onClick = follow,
        )
    }
}

internal val modelSettings = setOf(FollowedSetting.AGENT_PREFERENCES, FollowedSetting.ONLY_MODELS)

/** Whether the models that agents show on a computer are shared, with a way to change that. */
@Composable
internal fun SharedModels(sessions: MachineSessions, computer: String? = null) {
    val settings = sessions.link.directory.snapshot.collectAsState().value.settings() ?: return
    val onlyHere = settings.onlyHere ?: return
    val names = modelSettings
    val writer = sessions.serverSettings
    val enabled = sessions.link.state.collectAsState().value is MachineState.Connected
    if (names.any { it in onlyHere })
        return OnlyHere("models", enabled && !writer.saving, computer) { writer.follow(names) }
    if (!LocalSharers.current.several) return
    FlowRow(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp).testTag("shared-models"),
        Arrangement.spacedBy(8.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        if (computer == null) Caption("Which models agents show is the same on all your computers.")
        Chip(
            "Keep for ${computer ?: "this computer"} only",
            "keep-models",
            enabled = enabled && !writer.saving,
        ) {
            val now = settings.agentPreferences.orEmpty()
            writer.save(
                SettingsChange(
                    agentPreferences = now,
                    onlyModels = onlyModels(now),
                    scope = SettingsScope.HERE,
                )
            )
        }
    }
}
