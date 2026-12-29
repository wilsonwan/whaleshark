package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.DEFAULT_MISSION_RULES
import io.github.wilsonwan.whaleshark.protocol.DEFAULT_MISSION_SESSIONS
import io.github.wilsonwan.whaleshark.protocol.MissionAgent
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.MissionPlan
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import java.util.Locale

internal enum class MissionField {
    TITLE,
    ICON,
    GOAL,
    FOLDERS,
    COORDINATOR,
    WORKER,
    RULES;

    /** Whether it stands behind the line of what has good defaults. */
    val folded
        get() = this >= COORDINATOR
}

internal class MissionProblem(val field: MissionField, val message: String)

/** What the form of a project holds, which starts as [before]. */
internal class MissionDraft(
    val before: MissionPlan? = null,
    private val originalComputer: String? = null,
) {
    var computer by mutableStateOf(originalComputer)
    var icon by mutableStateOf(before?.icon.orEmpty())
    var title by mutableStateOf(before?.title.orEmpty())
    var goal by mutableStateOf(before?.goal.orEmpty())
    var folders by mutableStateOf(before?.folders.orEmpty())
    var coordinator by mutableStateOf(before?.coordinator)
    var worker by mutableStateOf(before?.worker)
    var maxSessions by mutableStateOf(before?.maxSessions ?: DEFAULT_MISSION_SESSIONS)
    var endless by mutableStateOf(before?.endless == true)
    var mode by mutableStateOf<PermissionMode?>(null)
    var rules by mutableStateOf(before?.rules ?: DEFAULT_MISSION_RULES)
    var showsMore by mutableStateOf(false)

    val changed
        get() =
            if (before != null) plan(before.coordinator, before.worker) != before
            else
                computer != originalComputer ||
                    icon.isNotBlank() ||
                    title.isNotBlank() ||
                    goal.isNotBlank() ||
                    folders.isNotEmpty() ||
                    coordinator != null ||
                    worker != null ||
                    maxSessions != DEFAULT_MISSION_SESSIONS ||
                    endless ||
                    mode != null ||
                    rules != DEFAULT_MISSION_RULES

    fun plan(
        coordinator: MissionAgent,
        worker: MissionAgent,
        folders: List<String> = this.folders,
    ) =
        MissionPlan(
            title.trim(),
            icon.trim(),
            goal.trim(),
            folders,
            this.coordinator ?: coordinator,
            this.worker ?: worker,
            endless,
            maxSessions,
            rules,
            mode,
        )
}

internal fun String.points() = codePointCount(0, length)

/** What keeps the [plan] from being sent, where [agent] finds an agent of the computer. */
internal fun missionProblem(
    plan: MissionPlan,
    before: MissionPlan?,
    preferred: String? = null,
    agent: (String) -> Agent?,
): MissionProblem? {
    fun unable(chosen: MissionAgent, coordinates: Boolean): String? {
        val found = agent(chosen.agent) ?: return "Choose an agent."
        return when {
            found.state != AgentState.READY -> "${found.displayName} is not ready."
            coordinates && found.tools == false ->
                "${found.displayName} can’t use Whaleshark’s tools to manage parts and start sessions."
            coordinates &&
                found.offers().isNotEmpty() &&
                (plan.mode?.let { mode -> found.offers().none { it.mode == mode } }
                    ?: (startingMode(found.offers(), preferred) == null)) ->
                "Choose a permission level that ${found.displayName} offers."
            else -> null
        }
    }
    val goalLimit = String.format(Locale.US, "%,d", MissionLimits.GOAL)
    val coordinator = if (before == null) unable(plan.coordinator, true) else null
    val worker = if (plan.worker == before?.worker) null else unable(plan.worker, false)
    val (field, message) =
        when {
            plan.title.isEmpty() -> MissionField.TITLE to "Give it a title."
            plan.title.points() > MissionLimits.TITLE ->
                MissionField.TITLE to "The title is too long."
            plan.icon.points() > MissionLimits.ICON -> MissionField.ICON to "Take one emoji."
            plan.goal.isEmpty() -> MissionField.GOAL to "Say what the goal is."
            plan.goal.points() > MissionLimits.GOAL ->
                MissionField.GOAL to "The goal is longer than $goalLimit characters."
            plan.folders.isEmpty() -> MissionField.FOLDERS to "Choose a folder to work in."
            plan.folders.size > MissionLimits.FOLDERS ->
                MissionField.FOLDERS to "Take ${MissionLimits.FOLDERS} folders at most."
            coordinator != null -> MissionField.COORDINATOR to coordinator
            worker != null -> MissionField.WORKER to worker
            plan.rules.points() > MissionLimits.RULES ->
                MissionField.RULES to "The rules are too long."
            else -> return null
        }
    return MissionProblem(field, message)
}
