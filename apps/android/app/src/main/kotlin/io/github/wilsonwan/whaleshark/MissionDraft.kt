package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.Agent
import io.github.wilsonwan.whaleshark.protocol.AgentState
import io.github.wilsonwan.whaleshark.protocol.DEFAULT_MISSION_RULES
import io.github.wilsonwan.whaleshark.protocol.DEFAULT_MISSION_SESSIONS
import io.github.wilsonwan.whaleshark.protocol.MissionAgent
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.protocol.MissionPlan
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.StandIn
import java.util.Locale

internal enum class MissionField {
    TITLE,
    GOAL,
    FOLDERS,
    FILES,
    COORDINATOR,
    WORKER,
    RULES;

    /** Whether it stands behind the line of what has good defaults. */
    val folded
        get() = this >= COORDINATOR
}

internal class MissionProblem(val field: MissionField, val message: String)

/** A step on the way to a folder for the project. */
internal enum class ContextStep {
    MENU,
    QUESTION,
    FOLDERS,
    FINDER,
    REPOSITORIES,
}

internal open class ContextPlace {
    var step by mutableStateOf<ContextStep?>(null)

    /** Where the person goes on from [ContextStep.QUESTION]. */
    var after by mutableStateOf(ContextStep.FOLDERS)

    /** Whether the person already agreed here to what a folder means. */
    var agreed by mutableStateOf(false)
}

/** What the form of a project holds, which starts as [before] without what [standIn] names. */
internal class MissionDraft(
    val before: MissionPlan? = null,
    private val originalComputer: String? = null,
    private val standIn: Set<StandIn> = emptySet(),
) : ContextPlace() {
    /** The folder that the project got because the person gave none, which is never shown. */
    private val privateFolder = before?.folders?.firstOrNull()?.takeIf { StandIn.FOLDER in standIn }

    var computer by mutableStateOf(originalComputer)
    var looks by mutableStateOf(MissionLooks(before?.icon.orEmpty(), before?.color))
        private set

    /** Whether the icon and the colour still come from the name. */
    var followsName by mutableStateOf(before == null)
        private set

    private var typedTitle by mutableStateOf(before?.title.orEmpty())
    var title
        get() = typedTitle
        set(next) {
            typedTitle = next
            if (followsName) looks = missionLookFor(next)
        }

    var goal by
        mutableStateOf(before?.goal.orEmpty().takeUnless { StandIn.GOAL in standIn }.orEmpty())
    var folders by mutableStateOf(before?.folders.orEmpty() - setOfNotNull(privateFolder))
    val files = MissionDraftFiles()

    /** Whether the person chose the folders. Until then a new project may have the only one. */
    var choseFolders by mutableStateOf(before != null)
    var coordinator by mutableStateOf(before?.coordinator)
    var worker by mutableStateOf(before?.worker)
    var maxSessions by mutableStateOf(before?.maxSessions ?: DEFAULT_MISSION_SESSIONS)
    var endless by mutableStateOf(before?.endless == true && StandIn.GOAL !in standIn)
    var mode by mutableStateOf<PermissionMode?>(null)
    var rules by mutableStateOf(before?.rules ?: DEFAULT_MISSION_RULES)
    var showsMore by mutableStateOf(false)

    /** Whether the sheet of the icon and the colour is open. */
    var choosesLook by mutableStateOf(false)

    /** How many examples of a goal were shown. All were once the person has typed one. */
    var examples by mutableIntStateOf(0)

    /** The field that takes the keyboard when the page is there again, or null for none. */
    var writes by mutableStateOf(MissionField.TITLE.takeIf { before == null })

    fun choose(change: LookChange) {
        followsName = false
        looks =
            MissionLooks(
                change.icon ?: looks.icon,
                if (change.color == null) looks.color
                else MissionColor.entries.find { it.wire == change.color },
            )
    }

    /** Adds a folder to the ones that are [shown]. */
    fun add(folder: String, shown: List<String> = folders) {
        step = null
        choseFolders = true
        folders = (shown + folder).distinct()
    }

    /** Takes a folder out of the ones that are [shown]. */
    fun takeOut(folder: String, shown: List<String> = folders) {
        choseFolders = true
        folders = shown - folder
    }

    /** Whether it can be without a goal, on a server that [names] a project from only its name. */
    fun goalIsOptional(names: Boolean) = if (before == null) names else StandIn.GOAL in standIn

    fun folderIsOptional(names: Boolean) = if (before == null) names else StandIn.FOLDER in standIn

    val changed
        get() =
            if (before != null) plan(before.coordinator, before.worker) != before
            else
                computer != originalComputer ||
                    !followsName && looks != MissionLooks() ||
                    title.isNotBlank() ||
                    goal.isNotBlank() ||
                    folders.isNotEmpty() ||
                    !files.empty ||
                    coordinator != null ||
                    worker != null ||
                    maxSessions != DEFAULT_MISSION_SESSIONS ||
                    endless ||
                    mode != null ||
                    rules != DEFAULT_MISSION_RULES

    /**
     * What to send. Where the server filled something in and the person still gives nothing, it is
     * what the server has.
     */
    fun plan(
        coordinator: MissionAgent,
        worker: MissionAgent,
        folders: List<String> = this.folders,
    ): MissionPlan {
        val given = goal.trim()
        val standsIn = given.isEmpty() && StandIn.GOAL in standIn
        return MissionPlan(
            title.trim(),
            looks.icon,
            if (standsIn) before?.goal.orEmpty() else given,
            listOfNotNull(privateFolder) + folders,
            this.coordinator ?: coordinator,
            this.worker ?: worker,
            if (standsIn) before?.endless == true else endless || before == null && given.isEmpty(),
            maxSessions,
            rules,
            mode,
            looks.color,
        )
    }
}

internal fun String.points() = codePointCount(0, length)

/**
 * What keeps the [plan] from being sent, where [agent] finds an agent of the computer. A name is
 * enough for a new project where the server takes [names] alone.
 */
internal fun missionProblem(
    plan: MissionPlan,
    before: MissionPlan?,
    preferred: String? = null,
    names: Boolean = false,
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
    val nameIsEnough = names && before == null
    val (field, message) =
        when {
            plan.title.isEmpty() -> MissionField.TITLE to "Give it a name."
            plan.title.points() > MissionLimits.TITLE ->
                MissionField.TITLE to "The name is too long."
            plan.goal.isEmpty() && !nameIsEnough -> MissionField.GOAL to "Say what the goal is."
            plan.goal.points() > MissionLimits.GOAL ->
                MissionField.GOAL to "The goal is longer than $goalLimit characters."
            plan.folders.isEmpty() && !nameIsEnough ->
                MissionField.FOLDERS to "Choose a folder to work in."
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
