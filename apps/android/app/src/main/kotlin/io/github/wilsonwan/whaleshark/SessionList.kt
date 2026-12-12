package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionState

internal data class ProjectChoice(val id: String?, val name: String, val count: Int) {
    val label
        get() = "$name ($count)"
}

internal data class SessionList(
    val projects: List<ProjectChoice>,
    val chosen: ProjectChoice,
    val needsYou: List<SessionRow>,
    val others: List<SessionRow>,
) {
    fun emptyText(machine: String) =
        if (chosen.id == null) "No sessions on $machine yet." else "No sessions in ${chosen.name}."
}

internal fun DirectorySnapshot.sessionList(project: String?): SessionList {
    val rows = sessions()
    val counts = rows.groupingBy { it.session.project }.eachCount()
    val all = ProjectChoice(null, "All projects", rows.size)
    val projects =
        listOf(all) +
            entities.values
                .mapNotNull { entity ->
                    val data = entity.data as? EntityData.Project ?: return@mapNotNull null
                    ProjectChoice(entity.id, data.name.oneLine(), counts[entity.id] ?: 0)
                }
                .sortedWith(
                    compareBy<ProjectChoice, String>(String.CASE_INSENSITIVE_ORDER) { it.name }
                        .thenBy { it.id }
                )
    val chosen = projects.find { it.id == project } ?: all
    val filtered = if (chosen.id == null) rows else rows.filter { it.session.project == chosen.id }
    val (waiting, others) = filtered.partition { it.session.state == SessionState.NEEDS_YOU }
    val (requests, missing) = waiting.partition { it.session.request != null }
    val oldest = requests.sortedWith(compareBy<SessionRow> { it.at }.thenBy { it.id })
    return SessionList(projects, chosen, oldest + missing, others)
}
