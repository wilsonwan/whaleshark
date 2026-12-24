package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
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
