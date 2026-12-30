package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf

internal enum class SettingsSection {
    GENERAL,
    RULES,
    FOLDERS,
    MODELS,
    MEMORY,
    NOTIFICATIONS,
    PAUSE,
}

/** What the person typed over a text, which had been [original] with the stamp [since]. */
internal data class TypedText(val text: String, val original: String, val since: Long? = null)

internal val typedSaver =
    Saver<TypedText?, Any>(
        save = { typed -> typed?.let { arrayListOf(it.text, it.original, it.since) } },
        restore = { saved ->
            val (text, original, since) = saved as List<*>
            TypedText(text as String, original as String, since as Long?)
        },
    )

internal const val GOAL_PAGE = "goal"
internal const val RULES_PAGE = "rules"

@Stable
internal class SettingsPlace(
    connection: String? = null,
    mission: String? = null,
    page: String? = null,
    typed: TypedText? = null,
    name: TypedText? = null,
    openedAt: Long? = null,
    section: SettingsSection? = null,
) {
    var connection by mutableStateOf(connection)
        private set

    var mission by mutableStateOf(mission)
        private set

    /** Where the page starts, until it is there. */
    var section by mutableStateOf(section)

    /** Either [GOAL_PAGE], [RULES_PAGE], a file name, or null for the settings list. */
    var page by mutableStateOf(page)
        private set

    var typed by mutableStateOf(typed)

    var name by mutableStateOf(name)

    /** The version of the file when this page opened, or when the person last saved it. */
    var openedAt by mutableStateOf(openedAt)

    fun openSettings(
        connection: String,
        mission: String,
        section: SettingsSection? = null,
        page: String? = null,
    ) {
        this.connection = connection
        this.mission = mission
        this.section = section
        show(page)
        name = null
    }

    fun show(page: String?, updatedAt: Long? = null) {
        this.page = page
        openedAt = updatedAt
        typed = null
    }

    fun close() {
        connection = null
        mission = null
        section = null
        show(null)
        name = null
    }

    companion object {
        val saver =
            listSaver<SettingsPlace, Any?>(
                save = {
                    fun parts(typed: TypedText?) =
                        listOf(typed?.text, typed?.original, typed?.since)
                    listOf(it.connection, it.mission, it.page) +
                        parts(it.typed) +
                        parts(it.name) +
                        listOf(it.openedAt, it.section?.name)
                },
                restore = { saved ->
                    fun text(index: Int) = saved.getOrNull(index) as? String
                    fun typed(index: Int): TypedText? {
                        val text = text(index) ?: return null
                        val original = text(index + 1) ?: return null
                        return TypedText(text, original, saved.getOrNull(index + 2) as? Long)
                    }
                    SettingsPlace(
                        text(0),
                        text(1),
                        text(2),
                        typed(3),
                        typed(6),
                        saved.getOrNull(9) as? Long,
                        SettingsSection.entries.find { it.name == text(10) },
                    )
                },
            )
    }
}

/** Opens the settings at the folders, with the menu of what can be added. */
internal fun SettingsPlace.openToAddFolder(machine: MachineSessions, mission: String) {
    openSettings(machine.machineId, mission, SettingsSection.FOLDERS)
    machine.missions.settings(mission).context.step = ContextStep.MENU
}

@Composable
internal fun rememberSettingsPlace() =
    rememberSaveable(saver = SettingsPlace.saver) { SettingsPlace() }

private const val OLD_EDIT = "change-project"
private const val OLD_FOLDER = "add-to-project"

/** Android can restore either old page before the computer has sent its list of projects. */
@Composable
internal fun ReopenSettings(
    settings: SettingsPlace,
    machine: Machine?,
    selected: String?,
    session: String?,
    route: String?,
    behind: (String?) -> Unit,
) {
    var pending by rememberSaveable(selected, session) { mutableStateOf<String?>(null) }
    if (route == OLD_EDIT || route == OLD_FOLDER)
        LaunchedEffect(route) {
            pending = route
            behind(OVERVIEW.takeIf { route == OLD_EDIT })
        }
    val old = pending ?: return
    if (session == null || machine == null) return
    val directory = machine.shownDirectory()
    val mission = directory.missionOf(session)?.mission
    LaunchedEffect(old, machine, mission, directory.cursor != null) {
        if (mission == null && directory.cursor == null) return@LaunchedEffect
        pending = null
        if (mission != null && settings.mission == null) {
            if (old == OLD_FOLDER && machine.sessions != null)
                settings.openToAddFolder(machine.sessions, mission)
            else settings.openSettings(machine.entry.id, mission)
        }
    }
}

internal val LocalSettingsPlace = staticCompositionLocalOf<SettingsPlace?> { null }
