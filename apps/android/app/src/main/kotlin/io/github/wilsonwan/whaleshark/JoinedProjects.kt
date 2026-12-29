package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.FOLDER_PINS
import io.github.wilsonwan.whaleshark.protocol.Project
import io.github.wilsonwan.whaleshark.protocol.bringWay

/** A project on the computer that is reached by the connection [machine]. */
internal class ProjectPlace(val machine: String, val project: Project)

/** One project as the person sees it, with the computers it is on, each at most once. */
internal class JoinedProject(
    /** The same for as long as the project is on any computer. */
    val id: String,
    val places: List<ProjectPlace>,
) {
    private val first
        get() = places.first().project.data

    private val projectKeys = places.map { "project:${it.project.id}" }
    private val shared = id.takeIf { it.startsWith("shared:") }
    val pinKey = listOfNotNull(projectKeys.first(), shared).joinToString("\n")

    private val identities = projectKeys + listOfNotNull(shared)

    fun rank(positions: Map<String, Int>) =
        identities.mapNotNull(positions::get).minOrNull() ?: Int.MAX_VALUE

    fun matchesPin(pin: String) = pin.split('\n').any { it in identities }

    val archived = places.all { it.project.data.archived }

    val name
        get() = first.name.oneLine()

    val address = places.firstNotNullOfOrNull { it.project.data.address }

    val sharedKey
        get() = first.sharedKey

    /** Whether the person keeps it apart from others whose folder has the same name. */
    val apart
        get() = first.apart

    /** What brings it to another computer, or null when nothing can. */
    val way
        get() = if (apart) null else bringWay(sharedKey, address)

    fun on(machine: String) = places.find { it.machine == machine }?.project
}

/** The projects of all computers, those that are the same one as one, sorted by name. */
internal fun joinProjects(all: List<Pair<String, DirectorySnapshot>>): List<JoinedProject> {
    val groups = linkedMapOf<String, MutableList<ProjectPlace>>()
    for ((machine, directory) in all) for (project in directory.projects()) {
        if (project.data.withoutFolder) continue
        val alone = "$machine/${project.id}"
        val shared = project.data.sharedKey?.takeUnless { project.data.apart }
        val group = groups.getOrPut(shared?.let { "shared:$it" } ?: alone, ::mutableListOf)
        val place = ProjectPlace(machine, project)
        if (group.none { it.machine == machine }) group += place
        else groups[alone] = mutableListOf(place)
    }
    return groups
        .map { (id, places) -> JoinedProject(id, places) }
        .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })
}

internal fun List<JoinedProject>.forNewSessions() = mapNotNull { folder ->
    val active = folder.places.filterNot { it.project.data.archived }
    if (active.isEmpty()) null else JoinedProject(folder.id, active)
}

internal fun List<String>.pinPositions(): Map<String, Int> = buildMap {
    this@pinPositions.forEachIndexed { index, pin ->
        for (key in pin.split('\n')) putIfAbsent(key, index)
    }
}

internal fun List<JoinedProject>.pinsFirst(
    pins: List<String>,
    enabled: Set<String>,
): List<JoinedProject> {
    if (pins.isEmpty()) return this
    val positions = pins.pinPositions()
    return sortedBy { project ->
        if (project.places.any { it.machine in enabled }) project.rank(positions) else Int.MAX_VALUE
    }
}

@Composable
internal fun orderedProjects(
    machines: List<Machine>,
    directories: List<Pair<String, DirectorySnapshot>>,
): List<JoinedProject> = remember(directories) { joinProjects(directories) }.pinsFirst(machines)

@Composable
internal fun List<JoinedProject>.pinsFirst(machines: List<Machine>): List<JoinedProject> {
    val pins = LocalReading.current.pinnedFolders
    val enabled =
        machines
            .mapNotNull { machine ->
                val state = key(machine.entry.id) { machine.state() as? Connected }
                machine.entry.id.takeIf { state != null && FOLDER_PINS in state.features }
            }
            .toSet()
    return remember(this, pins, enabled) { pinsFirst(pins, enabled) }
}

@Composable
internal fun DirectorySnapshot.pinRanks(connection: Connected?): Map<String, Int> {
    val pins = LocalReading.current.pinnedFolders
    return remember(this, pins, connection) {
        if (pins.isEmpty() || connection == null || FOLDER_PINS !in connection.features) emptyMap()
        else {
            val positions = pins.pinPositions()
            joinProjects(listOf("here" to this)).associate {
                it.places.first().project.id to it.rank(positions)
            }
        }
    }
}

@Composable
internal fun DirectorySnapshot.orderedChoices(connection: Connected?): List<ProjectChoice> {
    val ranks = pinRanks(connection)
    return remember(this, ranks) {
        projectList(null).projects.sortedBy { it.id?.let(ranks::get) ?: -1 }
    }
}

@Composable
internal fun DirectorySnapshot.orderedFolders(connection: Connected?): List<Project> {
    val ranks = pinRanks(connection)
    return remember(this, ranks) { projects().sortedBy { ranks[it.id] } }
}

internal fun <Computer, Folder> folderGroups(
    groups: List<Pair<Computer, List<Folder>>>,
    rank: (Computer, Folder) -> Int?,
): List<Pair<Computer, List<Folder>>> {
    val rows =
        groups
            .flatMap { (computer, folders) -> folders.map { computer to it } }
            .sortedBy { (computer, folder) -> rank(computer, folder) ?: Int.MAX_VALUE }
    val ordered = mutableListOf<Pair<Computer, MutableList<Folder>>>()
    for ((computer, folder) in rows) {
        if (ordered.lastOrNull()?.first != computer) ordered.add(computer to mutableListOf())
        ordered.last().second.add(folder)
    }
    return ordered
}
