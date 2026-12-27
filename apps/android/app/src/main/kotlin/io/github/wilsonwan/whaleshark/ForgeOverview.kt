package io.github.wilsonwan.whaleshark

import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.edit
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.ForgeChoices
import io.github.wilsonwan.whaleshark.protocol.ForgeDetail
import io.github.wilsonwan.whaleshark.protocol.ForgeFilter
import io.github.wilsonwan.whaleshark.protocol.ForgeIssue
import io.github.wilsonwan.whaleshark.protocol.ForgePull
import io.github.wilsonwan.whaleshark.protocol.ForgeRepository
import io.github.wilsonwan.whaleshark.protocol.ForgeRow
import io.github.wilsonwan.whaleshark.protocol.ForgeRun
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.protocol.RepositoryAddress
import io.github.wilsonwan.whaleshark.protocol.RepositoryName
import io.github.wilsonwan.whaleshark.protocol.forgeAccount
import io.github.wilsonwan.whaleshark.protocol.forgeChoices
import io.github.wilsonwan.whaleshark.protocol.forgeList
import io.github.wilsonwan.whaleshark.protocol.repositoryAddress
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/** A project on one connection, as the forge list reads it. */
internal data class ForgeSource(
    val machine: String,
    val machineName: String,
    val sessions: MachineSessions,
    val project: String,
    val projectName: String,
    val repository: RepositoryName? = null,
)

/**
 * One project's answer for one tab and filter. [failure] is set when it could not be read; [next]
 * reads the rows after these, and [unreadable] counts rows the server could not read.
 */
internal class ForgeRead(
    val repository: ForgeRepository?,
    val rows: List<ForgeRow>,
    val requested: Set<String>,
    val login: String?,
    val at: Long,
    val failure: SessionResult.Failure?,
    val next: String? = null,
    val unreadable: Long = 0,
    val capped: Boolean = false,
    val requestedNext: String? = null,
) {
    val name =
        repository?.let { RepositoryName(it.owner, it.name) }
            ?: rows.firstNotNullOfOrNull { forgeRepository(it.url) }
}

/** A project, an item in it and the Forge tab it is on. */
internal data class ForgePlace(
    val project: String? = null,
    val item: String? = null,
    val tab: ForgeTab = ForgeTab.PULLS,
) {
    fun write() = buildJsonObject {
        project?.let { put("project", it) }
        item?.let { put("item", it) }
        put("tab", tab.name)
    }
        .toString()

    companion object {
        fun read(text: String): ForgePlace? = runCatching {
            val json = Json.parseToJsonElement(text).jsonObject
            ForgePlace(
                json["project"]?.jsonPrimitive?.content,
                json["item"]?.jsonPrimitive?.content,
                json["tab"]?.jsonPrimitive?.content.toTab(),
            )
        }
            .getOrNull()
    }
}

internal fun forgeRepository(address: String?) =
    (address?.let(::repositoryAddress) as? RepositoryAddress.Found)?.gitHub

internal data class ForgeScope(
    val computers: Set<String> = emptySet(),
    val repositories: Set<String> = emptySet(),
) {
    fun includesComputer(machine: String) = computers.isEmpty() || machine in computers

    fun includes(machine: String, repository: RepositoryName?) =
        includesComputer(machine) && (repositories.isEmpty() || repository?.key in repositories)
}

/** A sheet that opens over the Forge list. */
internal sealed interface ForgeSheet {
    data object Create : ForgeSheet

    class Filters(
        val tab: ForgeTab,
        val initial: ForgeFilter,
        val initialScope: ForgeScope = ForgeScope(),
    ) : ForgeSheet {
        var selection by mutableStateOf(initialScope)
        val filter = mutableStateOf(initial)
        val number = mutableStateOf(initial.pullRequest?.toString().orEmpty())
        val labelSlots = mutableStateOf<List<String?>>(initial.labels.orEmpty())
    }
}

/** A row of the list for all projects, with where it comes from and the group it sits in. */
internal class ForgeEntry(
    val source: ForgeSource,
    val row: ForgeRow,
    val group: String,
    val repository: RepositoryName?,
    val previous: Boolean,
)

/**
 * The forge lists of every project on every connection. Each reads up to four projects at a time,
 * and an answer younger than a minute is used again unless a refresh asks for a new one.
 */
internal class ForgeOverview(
    private val scope: CoroutineScope,
    private val prefs: SharedPreferences?,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private data class Key(
        val machine: String,
        val project: String,
        val tab: ForgeTab,
        val filter: ForgeFilter,
    )

    private val reads = mutableStateMapOf<Key, ForgeRead>()
    private val loading = mutableStateMapOf<Key, Boolean>()
    private val jobs = mutableMapOf<Key, Job>()
    private val logins = mutableMapOf<String, String>()
    private val gates = mutableMapOf<String, Semaphore>()

    var tab by mutableStateOf(prefs?.getString("tab", null).toTab())
        private set

    private val places = mutableMapOf<String, ForgePlace>()

    /** Where the Forge page of [machine] was last, kept across restarts of the app. */
    fun place(machine: String): ForgePlace =
        places.getOrPut(machine) {
            prefs?.getString("place:$machine", null)?.let(ForgePlace::read) ?: ForgePlace()
        }

    fun keep(machine: String, place: ForgePlace) {
        if (place(machine) == place) return
        places[machine] = place
        prefs?.edit { putString("place:$machine", place.write()) }
    }

    /** The sheet open over the list, kept while the screen turns, folds or unfolds. */
    var sheet by mutableStateOf<ForgeSheet?>(null)

    /** The item last shown beside or instead of the list; its row takes focus when it closes. */
    var lastOpened by mutableStateOf<ForgeOpened?>(null)

    var selection by
        mutableStateOf(
            ForgeScope(
                prefs?.getStringSet("computers", null).orEmpty(),
                prefs?.getStringSet("repositories", null).orEmpty(),
            )
        )
        private set

    private val repositories = mutableStateMapOf<Pair<String, String>, RepositoryName>()

    fun repository(source: ForgeSource) =
        read(source)?.name ?: repositories[source.machine to source.project] ?: source.repository

    private val filters = mutableStateMapOf<ForgeTab, ForgeFilter>()

    fun filter(tab: ForgeTab = this.tab) = filters[tab] ?: ForgeFilter()

    fun openFilters() {
        sheet = ForgeSheet.Filters(tab, filter().copy(query = null), selection)
    }

    fun select(next: ForgeTab) {
        if (next != tab) {
            if (sheet is ForgeSheet.Filters) sheet = null
            for (key in jobs.keys.filter { it.tab == tab }) {
                jobs.remove(key)?.cancel()
                loading.remove(key)
            }
        }
        tab = next
        prefs?.edit { putString("tab", next.name) }
    }

    fun choose(value: ForgeScope) {
        selection = value
        prefs?.edit {
            putStringSet("computers", value.computers)
            putStringSet("repositories", value.repositories)
        }
    }

    fun setFilter(value: ForgeFilter) {
        filters[tab] = value
    }

    fun read(source: ForgeSource, tab: ForgeTab = this.tab): ForgeRead? =
        reads[Key(source.machine, source.project, tab, filter(tab))]

    fun loading(source: ForgeSource, tab: ForgeTab = this.tab) =
        Key(source.machine, source.project, tab, filter(tab)) in loading

    private val choiceReads = mutableStateMapOf<Pair<String, String>, ForgeChoices>()

    /** The labels, milestones and people of [source], once [loadChoices] has read them. */
    fun choices(source: ForgeSource) = choiceReads[source.machine to source.project]

    fun loadChoices(source: ForgeSource) {
        val connected = source.sessions.link.state.value as? Connected ?: return
        scope.launch {
            val result =
                source.sessions.actions.forge(
                    connected,
                    forgeChoices(FileTarget.Project(source.project)),
                ) {
                    source.sessions.link.state.value === connected
                }
            if (result is SessionResult.Success)
                choiceReads[source.machine to source.project] = result.value
        }
    }

    /** Reads each of [sources] for the current tab, reusing young answers unless [fresh]. */
    fun load(sources: List<ForgeSource>, fresh: Boolean = false) {
        for (source in sources) load(source, tab, filter(tab), fresh)
    }

    /** Reads the rows of [source] after those it has, when there are more. */
    fun more(source: ForgeSource) {
        val tab = tab
        val filter = filter(tab)
        val cursor = reads[Key(source.machine, source.project, tab, filter)]?.next ?: return
        load(source, tab, filter, false, cursor)
    }

    private val readAfter = mutableMapOf<Key, Int>()

    private fun ForgeSource.writes() = sessions.drafts.forge.written.value[project] ?: 0

    private fun load(
        source: ForgeSource,
        tab: ForgeTab,
        filter: ForgeFilter,
        fresh: Boolean,
        cursor: String? = null,
    ) {
        val key = Key(source.machine, source.project, tab, filter)
        val old = reads[key]
        val writes = source.writes()
        if (
            cursor == null &&
                !fresh &&
                (key in jobs ||
                    old != null &&
                        old.failure == null &&
                        now() - old.at < AGE &&
                        readAfter[key] == writes)
        )
            return
        val connected = source.sessions.link.state.value as? Connected ?: return
        jobs.remove(key)?.cancel()
        loading[key] = cursor == null
        lateinit var job: Job
        job =
            scope.launch(start = CoroutineStart.LAZY) {
                try {
                    gates
                        .getOrPut(source.machine) { Semaphore(4) }
                        .withPermit {
                            val eligible = {
                                isActive && source.sessions.link.state.value === connected
                            }
                            val actions = source.sessions.actions
                            val known = logins[source.machine]
                            val login =
                                if (tab == ForgeTab.RUNS) null
                                else if (known != null && !fresh) known
                                else
                                    when (
                                        val account =
                                            actions.forge(connected, forgeAccount(), eligible)
                                    ) {
                                        is SessionResult.Success -> {
                                            val name = account.value.login
                                            if (name == null) logins.remove(source.machine)
                                            else logins[source.machine] = name
                                            name
                                        }
                                        is SessionResult.Failure -> known
                                    }
                            val target = FileTarget.Project(source.project)
                            val list =
                                actions.forge(
                                    connected,
                                    forgeList(
                                        target,
                                        tab,
                                        filter,
                                        cursor,
                                        limit = 50,
                                        refresh = fresh.takeIf { it },
                                    ),
                                    eligible,
                                )
                            val previous = old.takeIf { cursor != null }
                            val requested = previous?.requested.orEmpty().toMutableSet()
                            var requestedNext = previous?.requestedNext
                            if (
                                tab == ForgeTab.PULLS &&
                                    filter.review != "requested-from-me" &&
                                    list is SessionResult.Success &&
                                    (cursor == null || requestedNext != null)
                            ) {
                                val seen = mutableSetOf<String?>()
                                do {
                                    val result =
                                        actions.forge(
                                            connected,
                                            forgeList(
                                                target,
                                                tab,
                                                filter.copy(review = "requested-from-me"),
                                                requestedNext,
                                                limit = 50,
                                                refresh = fresh.takeIf { it },
                                            ),
                                            eligible,
                                        )
                                    if (result !is SessionResult.Success) break
                                    result.value.items.mapTo(requested) { it.key }
                                    requestedNext = result.value.next
                                } while (
                                    filter.review != null &&
                                        requestedNext != null &&
                                        seen.add(requestedNext) &&
                                        eligible()
                                )
                            }
                            if (!eligible()) return@withPermit
                            reads[key] =
                                when (list) {
                                    is SessionResult.Success -> {
                                        val page = list.value
                                        val earlier =
                                            if (cursor == null) emptyList() else old?.rows.orEmpty()
                                        val rows = (earlier + page.items).distinctBy { it.key }
                                        ForgeRead(
                                                page.repository,
                                                rows,
                                                if (filter.review == "requested-from-me")
                                                    rows.mapTo(mutableSetOf()) { it.key }
                                                else requested,
                                                login,
                                                now(),
                                                null,
                                                page.next,
                                                (if (cursor == null) 0 else old?.unreadable ?: 0) +
                                                    page.unreadable,
                                                page.capped,
                                                requestedNext,
                                            )
                                            .also { read ->
                                                read.name?.let {
                                                    repositories[source.machine to source.project] =
                                                        it
                                                }
                                                if (cursor == null) readAfter[key] = writes
                                            }
                                    }
                                    is SessionResult.Failure ->
                                        ForgeRead(
                                            old?.repository,
                                            old?.rows.orEmpty(),
                                            old?.requested.orEmpty(),
                                            login,
                                            now(),
                                            list,
                                            old?.next,
                                            old?.unreadable ?: 0,
                                            old?.capped ?: false,
                                            old?.requestedNext,
                                        )
                                }
                        }
                } finally {
                    if (jobs[key] === job) {
                        jobs.remove(key)
                        loading.remove(key)
                    }
                }
            }
        jobs[key] = job
        job.start()
    }

    /**
     * The rows of [sources] for the current tab, grouped and newest first within each group. A
     * shared repository shows each row once, preferring current runs and online sources.
     */
    fun entries(sources: List<ForgeSource>): List<ForgeEntry> {
        val tab = tab
        return merge(
                sources
                    .mapNotNull { source -> read(source, tab)?.let { source to it } }
                    .sortedBy { tab == ForgeTab.RUNS && previous(it.first) },
                tab,
                filter().sort,
                ::repository,
            ) {
                it.sessions.link.state.value is Connected
            }
            .map { (source, row, group) ->
                ForgeEntry(
                    source,
                    row,
                    group,
                    repository(source),
                    previous = tab == ForgeTab.RUNS && previous(source),
                )
            }
    }

    private fun previous(source: ForgeSource): Boolean {
        val key = Key(source.machine, source.project, tab, filter())
        return source.sessions.link.state.value !is Connected ||
            loading[key] == true ||
            reads[key]?.failure != null
    }

    companion object {
        const val ASKED = "Needs your review"

        const val AGE = 60_000L

        /**
         * The rows of [reads] for [tab] as (source, row, group), grouped and newest first within
         * each group. A row of a repository that several sources share comes once, from the first
         * [online] source that has it, or else from the first source.
         */
        fun <S> merge(
            reads: List<Pair<S, ForgeRead>>,
            tab: ForgeTab,
            sort: String?,
            repository: (S) -> RepositoryName? = { null },
            online: (S) -> Boolean,
        ): List<Triple<S, ForgeRow, String>> {
            val order = groups(tab)
            val position = reads.withIndex().associate { (i, it) -> it.first to i }
            val names = reads.associate { (source, read) ->
                source to (read.name ?: repository(source))?.key
            }
            val chosen = mutableMapOf<Triple<String?, S?, String>, Triple<S, ForgeRow, String>>()
            for ((source, read) in reads.sortedBy { !online(it.first) }) {
                for (row in read.rows) {
                    val name = names[source]
                    val key = Triple(name, source.takeIf { name == null }, row.key)
                    val old = chosen[key]
                    val priority = group(row, read)
                    if (old == null) chosen[key] = Triple(source, row, priority)
                    else if (
                        tab != ForgeTab.RUNS && order.indexOf(priority) < order.indexOf(old.third)
                    )
                        chosen[key] = old.copy(third = priority)
                }
            }
            return chosen.values.sortedWith(
                compareBy<Triple<S, ForgeRow, String>> { names[it.first] }
                    .thenBy { order.indexOf(it.third) }
                    .thenByDescending { it.second.sortedBy(sort) }
                    .thenByDescending { it.second.updatedAt }
                    .thenBy { position[it.first] }
            )
        }

        private fun ForgeRow.sortedBy(sort: String?): Long =
            when (sort) {
                "created" ->
                    when (this) {
                        is ForgePull -> createdAt
                        is ForgeIssue -> createdAt
                        is ForgeDetail -> createdAt
                        is ForgeRun -> createdAt
                    }
                "comments" ->
                    when (this) {
                        is ForgePull -> comments
                        is ForgeIssue -> comments
                        is ForgeDetail -> comments
                        is ForgeRun -> 0
                    }
                else -> updatedAt
            }

        fun groups(tab: ForgeTab) =
            when (tab) {
                ForgeTab.PULLS -> listOf(ASKED, "Yours", "Other")
                ForgeTab.ISSUES -> listOf("Assigned to you", "Yours", "Other")
                ForgeTab.RUNS -> listOf("Waits for your yes", "Running", "Failed", "Earlier")
            }

        fun group(row: ForgeRow, read: ForgeRead): String {
            val me = read.login
            return when (row) {
                is ForgePull ->
                    when {
                        row.key in read.requested &&
                            (me == null || !row.author?.login.equals(me, true)) -> ASKED
                        me != null && row.author?.login.equals(me, true) -> "Yours"
                        else -> "Other"
                    }
                is ForgeIssue ->
                    when {
                        me != null && row.assignees.any { it.login.equals(me, true) } ->
                            "Assigned to you"
                        me != null && row.author?.login.equals(me, true) -> "Yours"
                        else -> "Other"
                    }
                is ForgeRun ->
                    when {
                        row.status != "completed" -> "Running"
                        row.result == "needs-action" -> "Waits for your yes"
                        row.result in setOf("failed", "timed-out") -> "Failed"
                        else -> "Earlier"
                    }
                else -> "Other"
            }
        }
    }
}

private fun String?.toTab() = ForgeTab.entries.find { it.name == this } ?: ForgeTab.PULLS
