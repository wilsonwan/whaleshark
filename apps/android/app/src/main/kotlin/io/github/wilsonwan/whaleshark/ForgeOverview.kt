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
import io.github.wilsonwan.whaleshark.protocol.forgeAccount
import io.github.wilsonwan.whaleshark.protocol.forgeChoices
import io.github.wilsonwan.whaleshark.protocol.forgeList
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
)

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

/** A sheet that opens over the Forge list. */
internal sealed interface ForgeSheet {
    data object Create : ForgeSheet

    class Filters(val tab: ForgeTab, val initial: ForgeFilter) : ForgeSheet {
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
    val project: String,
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

    /** The machine and project the list is narrowed to, or null for all projects. */
    var chosen by mutableStateOf(prefs?.getString("chosen", null)?.toChoice())
        private set

    private val filters = mutableStateMapOf<ForgeTab, ForgeFilter>()

    fun filter(tab: ForgeTab = this.tab) = filters[tab] ?: ForgeFilter()

    fun openFilters() {
        sheet = ForgeSheet.Filters(tab, filter().copy(query = null))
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

    fun choose(choice: Pair<String, String>?) {
        chosen = choice
        prefs?.edit {
            if (choice == null) remove("chosen")
            else putString("chosen", "${choice.first}\n${choice.second}")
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
                            val requested =
                                if (cursor != null) old?.requested.orEmpty()
                                else if (
                                    tab == ForgeTab.PULLS &&
                                        filter.review == null &&
                                        list is SessionResult.Success
                                )
                                    (actions.forge(
                                            connected,
                                            forgeList(
                                                target,
                                                tab,
                                                filter.copy(review = "requested-from-me"),
                                                limit = 50,
                                                refresh = fresh.takeIf { it },
                                            ),
                                            eligible,
                                        ) as? SessionResult.Success)
                                        ?.value
                                        ?.items
                                        ?.map { it.key }
                                        ?.toSet()
                                        .orEmpty()
                                else emptySet()
                            if (!eligible()) return@withPermit
                            reads[key] =
                                when (list) {
                                    is SessionResult.Success -> {
                                        val page = list.value
                                        val earlier =
                                            if (cursor == null) emptyList() else old?.rows.orEmpty()
                                        val keys = earlier.map { it.key }.toSet()
                                        val rows = earlier + page.items.filter { it.key !in keys }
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
                                            )
                                            .also { if (cursor == null) readAfter[key] = writes }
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
            ) {
                it.sessions.link.state.value is Connected
            }
            .map { (source, row, group) ->
                val project =
                    if (tab == ForgeTab.RUNS && previous(source))
                        "Showing previous data · ${source.projectName}"
                    else source.projectName
                ForgeEntry(source, row, group, project)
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
            online: (S) -> Boolean,
        ): List<Triple<S, ForgeRow, String>> {
            val seen = mutableSetOf<Pair<ForgeRepository, String>>()
            val chosen =
                reads
                    .sortedBy { !online(it.first) }
                    .flatMap { (source, read) ->
                        read.rows.mapNotNull { row ->
                            val repository = read.repository
                            if (repository != null && !seen.add(repository to row.key)) null
                            else Triple(source, row, group(row, read))
                        }
                    }
            val order = groups(tab)
            val position = reads.withIndex().associate { (i, it) -> it.first to i }
            return chosen.sortedWith(
                compareBy<Triple<S, ForgeRow, String>> { order.indexOf(it.third) }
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
                ForgeTab.PULLS -> listOf(ASKED, "Yours", "Other open", "Other")
                ForgeTab.ISSUES -> listOf("Assigned to you", "Yours", "Other open", "Other")
                ForgeTab.RUNS -> listOf("Waits for your yes", "Running", "Failed", "Earlier")
            }

        fun group(row: ForgeRow, read: ForgeRead): String {
            val me = read.login
            return when (row) {
                is ForgePull ->
                    when {
                        row.key in read.requested && row.author?.login != me -> ASKED
                        me != null && row.author?.login == me -> "Yours"
                        row.state == "open" || row.state == "draft" -> "Other open"
                        else -> "Other"
                    }
                is ForgeIssue ->
                    when {
                        me != null && row.assignees.any { it.login == me } -> "Assigned to you"
                        me != null && row.author?.login == me -> "Yours"
                        row.state == "open" -> "Other open"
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

private fun String.toChoice() = split('\n').takeIf { it.size == 2 }?.let { it[0] to it[1] }
