package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*

internal data class ProjectChoice(val id: String?, val name: String, val count: Int) {
    val label
        get() = "$name ($count)"
}

internal data class ProjectList(val projects: List<ProjectChoice>, val chosen: ProjectChoice)

internal enum class Section {
    NEEDS_YOU,
    SESSIONS,
    SNOOZED,
    ARCHIVED,
}

internal fun EntityData.Session.section(now: Long) =
    when {
        archivedAt != null -> Section.ARCHIVED
        state == SessionState.NEEDS_YOU -> Section.NEEDS_YOU
        (snoozedUntil ?: 0) > now -> Section.SNOOZED
        else -> Section.SESSIONS
    }

internal fun DirectorySnapshot.projectList(project: String?): ProjectList {
    val counts =
        entities.values
            .mapNotNull { it.data as? EntityData.Session }
            .filter { it.archivedAt == null }
            .groupingBy { it.project }
            .eachCount()
    val all = ProjectChoice(null, "All projects", counts.values.sum())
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
    return ProjectList(projects, projects.find { it.id == project } ?: all)
}

/** The id of a session is its own only within its connection. */
internal data class HomeRow(val connection: String, val row: SessionRow) {
    val key
        get() = "$connection/${row.id}"
}

internal data class HomeList(
    val rows: List<HomeRow>,
    val snoozed: List<HomeRow>,
    val waiting: Int,
)

private val byPlace = compareBy<HomeRow>({ it.row.id }, { it.connection })

private val newest = compareByDescending<HomeRow> { it.row.session.lastActivity }.then(byPlace)

private val firstPinnedThenNewest =
    compareByDescending<HomeRow> { it.row.session.pinnedAt ?: Long.MIN_VALUE }.then(newest)

/** Pinned sessions first, then every other one by its last activity, whatever its connection. */
internal fun homeList(all: List<HomeRow>, waitingOnly: Boolean, now: Long): HomeList {
    val sections = all.groupBy { it.row.session.section(now) }
    val waiting = sections[Section.NEEDS_YOU].orEmpty()
    if (waitingOnly) return HomeList(waiting.sortedWith(newest), emptyList(), waiting.size)
    return HomeList(
        (waiting + sections[Section.SESSIONS].orEmpty()).sortedWith(firstPinnedThenNewest),
        sections[Section.SNOOZED]
            .orEmpty()
            .sortedWith(compareBy<HomeRow> { it.row.session.snoozedUntil }.then(byPlace)),
        waiting.size,
    )
}
