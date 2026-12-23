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
    val waiting: List<HomeRow>,
    val recent: List<HomeRow>,
    val earlier: List<HomeRow>,
    val snoozed: List<HomeRow>,
) {
    val all
        get() = waiting + recent + earlier + snoozed
}

private const val EARLIER_AFTER = 24 * 60 * 60 * 1000L

private fun EntityData.Session.earlier(now: Long) =
    !unread &&
        pinnedAt == null &&
        state != SessionState.WORKING &&
        lastActivity <= now - EARLIER_AFTER

private val byPlace = compareBy<HomeRow>({ it.row.id }, { it.connection })

private val newest = compareByDescending<HomeRow> { it.row.session.lastActivity }.then(byPlace)

private val firstPinnedThenNewest =
    compareByDescending<HomeRow> { it.row.session.pinnedAt ?: Long.MIN_VALUE }.then(newest)

/**
 * In every group pinned sessions come first, then the others by their last activity. A search also
 * finds the sessions of subagents.
 */
internal fun homeList(all: List<HomeRow>, now: Long, search: String = ""): HomeList {
    val words = search.trim()
    val sections =
        (if (words.isEmpty()) all.nested()
            else all.filter { it.row.title.contains(words, ignoreCase = true) })
            .groupBy { it.row.session.section(now) }
    val (earlier, recent) =
        sections[Section.SESSIONS].orEmpty().sortedWith(firstPinnedThenNewest).partition {
            it.row.subagents == 0 && it.row.session.earlier(now)
        }
    return HomeList(
        sections[Section.NEEDS_YOU].orEmpty().sortedWith(firstPinnedThenNewest),
        recent,
        earlier,
        sections[Section.SNOOZED]
            .orEmpty()
            .sortedWith(compareBy<HomeRow> { it.row.session.snoozedUntil }.then(byPlace)),
    )
}
