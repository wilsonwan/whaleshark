package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal data class ConversationSource(
    val machine: MachineSessions,
    val connection: Connected,
    val id: String,
    val attach: Boolean,
    val server: String? = null,
) {
    fun current(owner: MachineSessions) =
        machine.connection === connection &&
            (machine === owner || machine in owner.computers()) &&
            (server == null || server == owner.linkedServer(machine))
}

private fun List<Suggestion>.ranked(query: String): List<Suggestion> {
    val needle = query.foldCase()
    val matches = filter { needle in it.label.foldCase() }
    val (prefix, rest) = matches.partition { it.label.foldCase().startsWith(needle) }
    return (prefix + rest).take(ProtocolLimits.MAX_FIND_PATHS)
}

private fun MachineSessions.sessionRows(
    computers: List<MachineSessions>,
    current: String?,
    mission: String?,
    query: String,
): List<Suggestion> {
    val here = shownDirectory()
    val owner =
        mission
            ?: current?.let {
                (here.session(it)?.data as? EntityData.Session)?.mission?.id
                    ?: here.missionOf(it)?.mission
            }
    return computers
        .flatMap { other ->
            val on = other.connection ?: return@flatMap emptyList()
            val local = other === this
            val server = if (local) null else linkedServer(other)
            val directory = other.shownDirectory()
            directory.entities.values.mapNotNull { entity ->
                val row = entity.data as? EntityData.Session ?: return@mapNotNull null
                if (
                    local && (entity.id == current || mission != null && row.mission?.id == mission)
                )
                    return@mapNotNull null
                if (row.title.isBlank()) return@mapNotNull null
                if (owner != null) {
                    val otherMission = row.mission?.id ?: directory.missionOf(entity.id)?.mission
                    if (otherMission != null && (!local || otherMission != owner))
                        return@mapNotNull null
                }
                val id =
                    when {
                        local -> entity.id
                        server != null -> AwaySession(server, entity.id).awaySessionId()
                        else -> null
                    }
                val reference =
                    if (id == null) ""
                    else " (session_read " + buildJsonObject { put("session", id) } + ")"
                val details =
                    listOfNotNull(
                            other.name.takeUnless { local },
                            directory.project(row.project)?.name,
                            other.agents.name(row.agent),
                            entity.id,
                        )
                        .joinToString(" · ")
                row.lastActivity to
                    Suggestion(
                        SuggestionKind.SESSION,
                        row.title,
                        "${row.title}$reference ",
                        details,
                        conversation = ConversationSource(other, on, entity.id, id == null, server),
                    )
            }
        }
        .sortedByDescending { it.first }
        .map { it.second }
        .ranked(query)
}

private fun MachineSessions.projectRows(current: String?, query: String) =
    shownDirectory()
        .entities
        .values
        .mapNotNull { entity ->
            val p = entity.data as? EntityData.Project ?: return@mapNotNull null
            if (
                entity.id == current ||
                    p.archived ||
                    p.withoutFolder ||
                    p.folderMissing == true ||
                    p.path.isBlank()
            )
                return@mapNotNull null
            val name =
                if (query.foldCase() in p.name.foldCase()) p.name
                else p.path.substringAfterLast('/')
            Suggestion(SuggestionKind.PROJECT, name, mention(p.path), p.path)
        }
        .sortedWith(compareBy({ it.label.foldCase() }, { it.about }))
        .ranked(query)

private suspend fun MachineSessions.chats(query: String): Suggestions {
    val on = connection ?: return Suggestions(FILES_TITLE)
    if (COMPOSER_REFERENCES !in on.features) return Suggestions(FILES_TITLE)
    val result = actions.sideChats.find(on, query)
    if (connection !== on) return Suggestions(FILES_TITLE, failure = "The connection changed.")
    return when (result) {
        is SessionResult.Failure -> Suggestions(FILES_TITLE, failure = result.message)
        is SessionResult.Success -> {
            val directory = shownDirectory()
            val rows =
                result.value.map { chat ->
                    val parent = directory.session(chat.session)?.data as? EntityData.Session
                    Suggestion(
                        SuggestionKind.SIDE,
                        chat.title,
                        "${chat.title} ",
                        (parent?.title?.takeIf { it.isNotBlank() } ?: chat.session) + " · " + name,
                        conversation = ConversationSource(this, on, chat.id, true),
                    )
                }
            Suggestions(FILES_TITLE, rows)
        }
    }
}

internal suspend fun MachineSessions.modelRows(
    on: Connected,
    query: String,
    publish: (Suggestions) -> Unit,
) = coroutineScope {
    val offered: SessionResult<List<Agent>> = agents.current(on) ?: actions.agents(on)
    if (offered is SessionResult.Failure)
        return@coroutineScope publish(
            Suggestions(FILES_TITLE, message = offered.message, failure = offered.message)
        )
    val preferences = agentPreferences.current
    val who = query.substringAfterLast(':', "").foldCase()
    val needle = query.substringBeforeLast(':').foldCase()
    val listed = (offered as SessionResult.Success).value
    val available =
        offeredAgents(listed, preferences, null).filter {
            it.state == AgentState.READY &&
                it.models &&
                (who in it.id.foldCase() || who in it.displayName.foldCase())
        }
    fun matching(agent: Agent, models: List<AgentModel>) =
        pickerModels(models, preferences?.get(agent.id), null).mapNotNull { model ->
            val names = listOf(model.name.foldCase(), model.id.foldCase())
            if (names.none { needle in it }) return@mapNotNull null
            val ids = buildJsonObject {
                put("agent", agent.id)
                put("model", model.id)
            }
            names.any { it.startsWith(needle) } to
                Suggestion(
                    SuggestionKind.MODEL,
                    model.name,
                    "${model.name} (subagent_start $ids) ",
                    listOfNotNull(agent.displayName, model.provider, model.id).joinToString(" · "),
                )
        }
    val rows = Array(available.size) { emptyList<Pair<Boolean, Suggestion>>() }
    var pending = available.size
    var failure: String? = null
    fun update() {
        val matches = rows.flatMap { it }.sortedByDescending { it.first }
        publish(
            Suggestions(
                FILES_TITLE,
                matches.take(ProtocolLimits.MAX_FIND_PATHS).map { it.second },
                message = if (matches.isEmpty() && pending == 0) failure ?: "No matches." else null,
                loading = pending > 0,
                failure = failure,
            )
        )
    }
    if (available.isEmpty()) update()
    available.forEachIndexed { index, agent ->
        launch {
            when (val result = actions.models(on, agent.id)) {
                is SessionResult.Failure -> if (failure == null) failure = result.message
                is SessionResult.Success -> rows[index] = matching(agent, result.value)
            }
            pending--
            update()
        }
    }
}

internal suspend fun MachineSessions.referenceRows(
    on: Connected,
    target: FileTarget,
    project: String?,
    mission: String?,
    query: String,
    publish: (Suggestions) -> Unit,
) = coroutineScope {
    val all = (listOf(this@referenceRows) + computers()).distinct().filter { it.connection != null }
    val conversations = sessionRows(all, (target as? FileTarget.Session)?.id, mission, query)
    val folders = projectRows((target as? FileTarget.Project)?.id ?: project, query)
    val side = arrayOfNulls<Suggestions>(all.size)
    var models = Suggestions(FILES_TITLE, loading = true)
    fun update() {
        val chats = side.filterNotNull()
        val rows = conversations + chats.flatMap { it.rows }.ranked(query) + folders + models.rows
        publish(
            Suggestions(
                FILES_TITLE,
                rows.filter { it.conversation?.current(this@referenceRows) != false },
                loading = chats.size < all.size || models.loading,
                failure = chats.firstNotNullOfOrNull { it.failure } ?: models.failure,
            )
        )
    }
    update()
    all.forEachIndexed { index, other ->
        launch {
            side[index] = other.chats(query)
            update()
        }
    }
    modelRows(on, query) {
        models = it
        update()
    }
}

internal const val PULLS_TITLE = "Pull requests"

private fun ForgePull.suggestion(repository: ForgeRepository): Suggestion {
    val address =
        url?.takeIf { it.isNotBlank() } ?: "${repository.owner}/${repository.name}#$number"
    return Suggestion(SuggestionKind.PULL, "#$number $title", "$address ", state)
}

internal suspend fun MachineSessions.pullRows(
    on: Connected,
    target: FileTarget,
    query: String,
): Suggestions {
    fun unavailable(error: SessionResult.Failure): Suggestions {
        val message =
            if (error.code in outsideGitHub)
                "Pull requests need a folder with a supported repository. ${error.message}"
            else error.message
        return Suggestions(PULLS_TITLE, message = message, failure = message)
    }
    val none = Suggestions(PULLS_TITLE, message = "No pull request matches.")
    if (query.isNotEmpty() && query.all { it in '0'..'9' }) {
        val number = query.toIntOrNull()?.takeIf { it > 0 } ?: return none
        val result = actions.forge(on, forgePullRequest(target, number)) { true }
        return when (result) {
            is SessionResult.Failure ->
                if (result.code == "not_found") none else unavailable(result)
            is SessionResult.Success -> {
                val detail = result.value
                Suggestions(PULLS_TITLE, listOf(detail.pull.summary.suggestion(detail.repository)))
            }
        }
    }
    if ('\u0000' in query) return none
    val filter = ForgeFilter(state = "all", query = query.ifEmpty { null }, sort = "updated")
    val call = forgeList(target, ForgeTab.PULLS, filter)
    return when (val result = actions.forge(on, call) { true }) {
        is SessionResult.Failure -> unavailable(result)
        is SessionResult.Success -> {
            val page = result.value
            val items = page.items.filterIsInstance<ForgePull>()
            val sorted =
                if (query.isEmpty()) items.sortedByDescending { it.sessions.isNotEmpty() }
                else items
            val more = page.capped || page.next != null || page.unreadable > 0
            Suggestions(
                PULLS_TITLE,
                sorted.take(ProtocolLimits.MAX_FIND_PATHS).map { it.suggestion(page.repository) },
                none.message.takeIf { items.isEmpty() && !more },
                warning = "More pull requests may match.".takeIf { more },
            )
        }
    }
}
