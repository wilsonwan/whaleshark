package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.hub.SessionAt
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

internal fun DirectorySnapshot.projectList(
    project: String?,
    forNewSession: Boolean = false,
): ProjectList {
    val counts =
        sessions()
            .filter { it.session.archivedAt == null }
            .groupingBy { it.session.project }
            .eachCount()
    val all = ProjectChoice(null, "All folders", counts.values.sum())
    val projects =
        listOf(all) +
            entities.values
                .mapNotNull { entity ->
                    val data = entity.data as? EntityData.Project ?: return@mapNotNull null
                    if (data.withoutFolder || forNewSession && data.archived) return@mapNotNull null
                    ProjectChoice(entity.id, data.name.oneLine(), counts[entity.id] ?: 0)
                }
                .sortedWith(
                    compareBy<ProjectChoice, String>(String.CASE_INSENSITIVE_ORDER) { it.name }
                        .thenBy { it.id }
                )
    return ProjectList(projects, projects.find { it.id == project } ?: all)
}

/** The id of a session is its own only within its connection. */
internal data class HomeRow(
    val connection: String,
    val row: SessionRow,
    /** The title of the session of another computer that it stands below. */
    val starter: String? = null,
    val reason: String? = null,
    val exact: Boolean = false,
    val withoutFolder: Boolean = false,
) {
    val key
        get() = "$connection/${row.id}"

    val at
        get() = SessionAt(connection, row.id)

    val asks
        get() = row.session.subagentState == SubagentState.ASKS
}

private val spaces = Regex("\\s+")

internal fun SearchLink.label() = "#$number ${title.oneLine()}".trimEnd()

internal fun HomeRow.match(query: String, extended: Boolean): HomeRow? {
    if (!extended) return takeIf { row.title.contains(query, ignoreCase = true) }
    val search = row.session.search
    val branch = search?.branch
    val links = search?.links.orEmpty()
    val number = query.removePrefix("#")
    links
        .find { it.number.toString() == number }
        ?.let {
            return copy(reason = it.label(), exact = true)
        }
    if (branch.equals(query, ignoreCase = true)) return copy(reason = branch, exact = true)
    val words = query.split(spaces)
    fun String.holds() = words.all { contains(it, ignoreCase = true) }
    val title = row.session.title.ifEmpty { row.title }
    if (title.holds()) return this
    if (branch != null && branch.holds()) return copy(reason = branch)
    links
        .find { it.title.holds() }
        ?.let {
            return copy(reason = it.label())
        }
    return if ("$title ${row.project}".holds()) copy(reason = row.project) else null
}

internal fun searchResults(active: List<HomeRow>, archived: List<HomeRow>) =
    (active + archived).sortedByDescending { it.exact }

internal data class HomeList(
    val waiting: List<HomeRow>,
    val recent: List<HomeRow>,
    val earlier: List<HomeRow>,
    val snoozed: List<HomeRow>,
    val withoutFolder: List<HomeRow> = emptyList(),
) {
    val all
        get() = waiting + recent + withoutFolder + earlier + snoozed
}

internal fun HomeList.displayed(inProject: Boolean, earlierOpen: Boolean, snoozedOpen: Boolean) =
    buildList {
        addAll(waiting)
        addAll(recent)
        if (!inProject) addAll(withoutFolder)
        if (inProject || earlierOpen) addAll(earlier)
        if (inProject || snoozedOpen) addAll(snoozed)
    }

private const val EARLIER_AFTER = 24 * 60 * 60 * 1000L

private fun EntityData.Session.earlier(now: Long) =
    !unread && pinnedAt == null && state != SessionState.WORKING && movedAt <= now - EARLIER_AFTER

private val byPlace = compareBy<HomeRow>({ it.row.id }, { it.connection })

private val newest = compareByDescending<HomeRow> { it.row.session.movedAt }.then(byPlace)

private val firstPinnedThenNewest =
    compareByDescending<HomeRow> { it.row.session.pinnedAt ?: Long.MIN_VALUE }.then(newest)

private val firstPinnedThenBack =
    compareByDescending<HomeRow> { it.row.session.pinnedAt ?: Long.MIN_VALUE }
        .thenByDescending { row -> row.row.session.run { if (back) wokeAt else null } ?: 0L }
        .then(newest)

/**
 * In every group pinned sessions come first, then those back from a snooze, the latest first, and
 * then the others by their last activity or the end of a snooze. Among those that need the person
 * the ones back from a snooze have no place of their own. A search also finds the sessions of
 * subagents, and shows each by itself. A session that one of another computer started stands below
 * it in the same section. One that belongs to something else through its starter is left out,
 * unless it needs the person.
 */
internal fun homeList(
    all: List<HomeRow>,
    now: Long,
    search: String = "",
    across: SessionsAcross = SessionsAcross(),
    extended: Set<String> = emptySet(),
): HomeList {
    val words = search.trim()
    val listed =
        if (words.isEmpty()) all.filter { it.asks || across.ownerOf(it.at) == null }.nested()
        else all.mapNotNull { it.match(words, it.connection in extended) }
    val starters = if (words.isEmpty()) listed.starters(across, now) else emptyMap()
    val below =
        listed
            .filter { it.key in starters }
            .sortedWith(firstPinnedThenBack)
            .groupBy { starters.getValue(it.key).key }
    fun List<HomeRow>.withThoseBelow() = flatMap { row ->
        listOf(row) + below[row.key].orEmpty().map { it.copy(starter = row.row.title) }
    }
    val sections = listed.filter { it.key !in starters }.groupBy { it.row.session.section(now) }
    fun HomeRow.isEarlier() = row.subagents == 0 && row.session.earlier(now)
    val (earlier, recent) =
        sections[Section.SESSIONS].orEmpty().sortedWith(firstPinnedThenBack).partition {
            it.isEarlier() && below[it.key].orEmpty().all { row -> row.isEarlier() }
        }
    val (privateRows, ordinary) = recent.partition { words.isEmpty() && it.withoutFolder }
    return HomeList(
        sections[Section.NEEDS_YOU].orEmpty().sortedWith(firstPinnedThenNewest).withThoseBelow(),
        ordinary.withThoseBelow(),
        earlier.withThoseBelow(),
        sections[Section.SNOOZED]
            .orEmpty()
            .sortedWith(compareBy<HomeRow> { it.row.session.snoozedUntil }.then(byPlace))
            .withThoseBelow(),
        privateRows.withThoseBelow(),
    )
}

internal class FolderSessions(
    val folder: JoinedProject,
    val recent: List<HomeRow>,
    val earlier: List<HomeRow>,
)

internal class FolderSections(val groups: List<FolderSessions>, val other: HomeList)

internal fun FolderSections.displayed(
    inProject: Boolean,
    earlierOpen: Boolean,
    snoozedOpen: Boolean,
    expanded: (FolderSessions) -> Boolean,
): List<HomeRow> {
    val grouped = groups.flatMap { if (expanded(it)) it.recent + it.earlier else it.recent }
    return other
        .copy(recent = grouped + other.recent)
        .displayed(inProject, earlierOpen, snoozedOpen)
}

/** Keeps a session started by another in its starter's group, including across computers. */
internal fun HomeList.byFolder(folders: List<JoinedProject>): FolderSections {
    if (folders.isEmpty()) return FolderSections(emptyList(), this)
    val at =
        folders
            .flatMap { folder ->
                folder.places.map { (it.machine to it.project.id) to folder }
            }
            .toMap()
    fun grouped(rows: List<HomeRow>): Map<JoinedProject?, List<HomeRow>> {
        var current: JoinedProject? = null
        return rows.groupBy { row ->
            if (row.starter == null) current = at[row.connection to row.row.session.project]
            current
        }
    }
    val recentGroups = grouped(recent)
    val earlierGroups = grouped(earlier)
    val groups = folders.mapNotNull { folder ->
        val shown = recentGroups[folder].orEmpty()
        val quiet = earlierGroups[folder].orEmpty()
        if (shown.isEmpty() && quiet.isEmpty()) null else FolderSessions(folder, shown, quiet)
    }
    return FolderSections(
        groups,
        copy(recent = recentGroups[null].orEmpty(), earlier = earlierGroups[null].orEmpty()),
    )
}

internal val SessionRow.comparisonLabel: String?
    get() = session.comparison?.let { "Compare ${it.id.take(8)} · ${it.agent} / ${it.model}" }
