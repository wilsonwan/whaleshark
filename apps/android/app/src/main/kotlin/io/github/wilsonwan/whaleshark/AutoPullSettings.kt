package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.GIT_AUTO_PULL
import io.github.wilsonwan.whaleshark.protocol.GitAutoPullStatus
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val KEEP = "Keep the default branch up to date"

@Composable
internal fun AutoPullSettings(every: SettingsTargets) {
    val targets = every.supporting(GIT_AUTO_PULL) ?: return
    Group("Default branch")
    for (target in targets.targets) {
        val name = if (every.all) "$KEEP on ${target.machine.name}" else KEEP
        val tag = if (every.all) "git-auto-pull-${target.sessions.machineId}" else "git-auto-pull"
        SwitchRow(
            name,
            tag,
            target.settings.gitAutoPull == true,
            "Updates clean, idle folders from their remote without creating a merge commit.",
            target.connected && !target.sessions.serverSettings.saving,
        ) {
            target.sessions.serverSettings.save(SettingsChange(gitAutoPull = it))
        }
    }
}

private fun GitAutoPullStatus.line(): String {
    val name = branch?.let(::fileLabel) ?: "The default branch"
    when (state) {
        "checking" -> return "Checking the default branch…"
        "current" -> return "$name is up to date"
        "updated" -> return "$name was advanced"
    }
    val distance =
        when (behind) {
            null,
            0L -> ""
            1L -> "1 commit behind · "
            else -> "$behind commits behind · "
        }
    return distance +
        when (reason) {
            "changes" -> "Files have local changes"
            "untracked" -> "A new file is not tracked by Git"
            "local-commits" -> "There are local commits"
            "diverged" -> "Local and remote commits have diverged"
            "other-branch" -> "The default branch is not checked out with its matching upstream"
            "no-upstream" -> "There is no upstream branch to pull from"
            "unknown-default" -> "Git could not identify the remote’s default branch"
            "agent-working" -> "An agent is working here"
            "git-busy" -> "The checkout is busy"
            "operation" -> "A Git operation is in progress"
            "unavailable" -> "A trusted main checkout is required"
            "authentication" -> "Git could not sign in to the remote"
            "remote" -> "Git could not reach the remote"
            else -> "Git could not complete the check"
        }
}

@Composable
internal fun ProjectAutoPull(sheet: ProjectEditor, places: List<StartPlace>, several: Boolean) {
    val targets = places.filter {
        !it.project.data.withoutFolder && GIT_AUTO_PULL in it.connection.features
    }
    if (targets.isEmpty()) return
    Group("Default branch")
    for (place in targets) key(place.machine.entry.id, place.project.id) {
        val project = place.project
        val choice = project.data.gitAutoPull
        val inherited = place.machine.settings()?.gitAutoPull == true
        val follow = "Use computer setting (${onOff(inherited)})"
        val title = if (several) "$KEEP on ${place.machine.name}" else KEEP
        val enabled = !place.projects.busy(project.id)
        var choosing by rememberSaveable { mutableStateOf(false) }
        StartRow(
            title,
            "project-auto-pull-${project.id}",
            choice?.let { onOff(it) } ?: follow,
            LineIcons.gitBranch,
            enabled,
        ) {
            choosing = true
        }
        if (choice ?: inherited)
            project.data.gitAutoPullStatus?.let {
                Caption(it.line(), Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
            }
        if (choosing)
            Sheet(title, { choosing = false }) {
                Column(
                    Modifier.weight(1f, fill = false)
                        .verticalScroll(rememberScrollState())
                        .selectableGroup()
                        .padding(vertical = 8.dp)
                ) {
                    for (value in listOf(null, true, false)) {
                        val name = value?.let { onOff(it) } ?: follow
                        Option(name, "auto-pull-${value ?: "inherit"}", choice == value, enabled) {
                            choosing = false
                            sheet.error = null
                            place.projects.setAutoPull(project.id, value) {
                                sheet.error =
                                    if (several) "${place.machine.name} did not change. $it" else it
                            }
                        }
                    }
                }
            }
    }
}
