package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.FollowedSetting
import io.github.wilsonwan.whaleshark.protocol.SavedSettings
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.SettingsScope

/** A computer whose settings a page shows. */
internal class SettingsTarget(
    val machine: Machine,
    val sessions: MachineSessions,
    val settings: EntityData.Settings,
    val connected: Boolean,
) {
    val sharesSettings
        get() = sessions.connection?.features?.contains(SavedSettings.FEATURE) == true

    fun hasOwn(setting: FollowedSetting) = settings.onlyHere?.contains(setting) == true
}

@Composable
internal fun Machine.settingsTarget(): SettingsTarget? {
    val sessions = sessions ?: return null
    val settings = directory().settings() ?: return null
    return SettingsTarget(this, sessions, settings, state() is MachineState.Connected)
}

internal fun List<SettingsTarget>.offersAll() = any { it.settings.onlyHere != null }

/** The targets among [machines] that are connected and have settings. */
@Composable
internal fun connectedTargets(machines: List<Machine>): List<SettingsTarget> =
    machines.mapNotNull { machine ->
        key(machine.entry.id) { machine.settingsTarget() }?.takeIf { it.connected }
    }

/**
 * What a page of settings shows and changes. With [all] a change is for every computer but those
 * with a value of their own, and otherwise for the only one in [targets].
 */
internal class SettingsTargets(
    val targets: List<SettingsTarget>,
    val all: Boolean,
    private val several: Boolean,
) {
    /** Lists of models and agents come from this one. */
    val first = targets.first()
    val sessions = first.sessions

    /** Those whose settings [have] what a page is about, or null when none do. */
    fun only(have: (EntityData.Settings) -> Boolean): SettingsTargets? =
        targets
            .filter { have(it.settings) }
            .takeIf { it.isNotEmpty() }
            ?.let { SettingsTargets(it, all, several) }

    fun supporting(feature: String): SettingsTargets? =
        targets
            .filter { feature in it.sessions.connection?.features.orEmpty() }
            .takeIf { it.isNotEmpty() }
            ?.let { SettingsTargets(it, all, several) }

    fun sharing(setting: FollowedSetting) = targets.filter { !all || !it.hasOwn(setting) }

    /**
     * The settings that hold for a change of [setting], or null when every computer has its own.
     */
    private fun shown(setting: FollowedSetting) = (sharing(setting).firstOrNull() ?: first).settings

    /** Each followed setting as the computers share it, and the others as [first] has them. */
    val settings =
        first.settings.copy(
            newSessionAgent = shown(FollowedSetting.NEW_SESSION_AGENT).newSessionAgent,
            branchPrefix = shown(FollowedSetting.BRANCH_PREFIX).branchPrefix,
            branchNaming = shown(FollowedSetting.BRANCH_NAMING).branchNaming,
            branchInstructions = shown(FollowedSetting.BRANCH_INSTRUCTIONS).branchInstructions,
            titleInstructions = shown(FollowedSetting.TITLE_INSTRUCTIONS).titleInstructions,
            gitTextStyle = shown(FollowedSetting.GIT_TEXT_STYLE).gitTextStyle,
            gitTextRules = shown(FollowedSetting.GIT_TEXT_RULES).gitTextRules,
            pullRequestTemplate = shown(FollowedSetting.PULL_REQUEST_TEMPLATE).pullRequestTemplate,
            dropAgentCredit = shown(FollowedSetting.DROP_AGENT_CREDIT).dropAgentCredit,
            promptSuggestions = shown(FollowedSetting.PROMPT_SUGGESTIONS).promptSuggestions,
            continueAfterLimit = shown(FollowedSetting.CONTINUE_AFTER_LIMIT).continueAfterLimit,
            snoozeUntilLimit = shown(FollowedSetting.SNOOZE_UNTIL_LIMIT).snoozeUntilLimit,
            worktreeSweep = shown(FollowedSetting.WORKTREE_SWEEP).worktreeSweep,
            worktreeIdleDays = shown(FollowedSetting.WORKTREE_IDLE_DAYS).worktreeIdleDays,
            updateByItself = shown(FollowedSetting.UPDATE_BY_ITSELF).updateByItself,
        )

    val saving
        get() = targets.any { it.sessions.serverSettings.saving }

    val failures
        get() = targets.mapNotNull { target ->
            target.sessions.serverSettings.failure?.let {
                if (all) "${target.machine.name} did not change: $it" else it
            }
        }

    val enabled
        get() = targets.all { it.connected } && !saving

    fun enabled(setting: FollowedSetting) = enabled && sharing(setting).isNotEmpty()

    fun save(change: SettingsChange) {
        val followed = change.names.mapNotNull(FollowedSetting::of)
        val setting = followed.firstOrNull()
        for (target in if (setting == null) targets else sharing(setting)) {
            val scope =
                when {
                    setting == null || target.settings.onlyHere == null -> null
                    all || !several -> SettingsScope.EVERYWHERE
                    else -> SettingsScope.HERE
                }
            target.sessions.serverSettings.save(change.copy(scope = scope))
        }
    }

    /** Says which computers have their own [setting], as [show] words it. */
    @Composable
    fun Apart(setting: FollowedSetting, show: @Composable (SettingsTarget) -> String) {
        if (!all) {
            if (first.hasOwn(setting))
                OnlyHere(setting.wire, enabled) {
                    first.sessions.serverSettings.follow(setOf(setting))
                }
            return
        }
        val apart = targets.filter { it.hasOwn(setting) }
        if (apart.isEmpty()) return
        val lines =
            apart.map { "Only on ${it.machine.name}: ${show(it)}" } +
                listOf("Each computer has its own. Choose one of them to change it.").filter {
                    apart.size == targets.size
                }
        Caption(
            lines.joinToString("\n"),
            Modifier.padding(horizontal = 20.dp).testTag("apart-${setting.wire}"),
        )
    }
}
