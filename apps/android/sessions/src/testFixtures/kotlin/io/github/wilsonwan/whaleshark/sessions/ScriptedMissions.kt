package io.github.wilsonwan.whaleshark.sessions

import kotlinx.serialization.json.*

private val NONE = JsonArray(emptyList())

/** The missions of a fake server. Ids are padded to the length the protocol asks for. */
class ScriptedMissions {
    private val details = linkedMapOf<String, JsonObject>()
    private val counts = mutableMapOf<String, JsonObject>()
    private val texts = mutableMapOf<Pair<String, String>, String>()
    private val libraries = mutableMapOf<String, ScriptedLibrary>()
    internal val uploaded = mutableMapOf<String, ByteArray>()
    private var clock = 10L
    private var made = 0

    /** The sessions whose work a pause ends. */
    var working = emptyList<String>()

    companion object {
        /** The folder of a mission that was made without one. */
        const val PRIVATE = "private"

        fun id(name: String) = name.padEnd(22, '_')

        fun part(
            id: String,
            title: String,
            state: String,
            note: String = "",
            session: String? = null,
            on: String? = null,
            pulls: List<Int> = emptyList(),
            updatedAt: Long = 1,
            detail: String = "",
        ) = buildJsonObject {
            put("id", id(id))
            put("title", title)
            put("detail", detail)
            put("state", state)
            put("note", note)
            put("session", session)
            putJsonArray("pullRequests") {
                for (pull in pulls) addJsonObject {
                    put("number", pull)
                    put("state", "merged")
                }
            }
            put("updatedAt", updatedAt)
            if (on != null) put("on", elsewhere(on))
        }

        private fun elsewhere(name: String, unreachable: Boolean = false) = buildJsonObject {
            put("computer", "7d1f0c52-3a84-4b6e-9f2d-5c8a1e6b0d94")
            put("name", name)
            put("session", "there")
            if (unreachable) put("unreachable", true)
        }

        fun decision(
            id: String,
            what: String,
            instead: String = "",
            undo: String = "",
            differs: Boolean = false,
            at: Long = 1,
        ) = buildJsonObject {
            put("id", id(id))
            put("what", what)
            put("instead", instead)
            put("undo", undo)
            put("differs", differs)
            put("part", null as String?)
            put("at", at)
        }

        fun ask(
            id: String,
            text: String,
            look: Boolean = false,
            choices: List<String> = emptyList(),
            part: String? = null,
            session: String? = null,
            item: String? = null,
            at: Long = 1,
            blocks: Boolean = !look,
            folder: JsonObject? = null,
        ) = buildJsonObject {
            put("id", id(id))
            put("kind", if (folder != null) "folder" else if (look) "look" else "question")
            folder?.let { put("folder", it) }
            put("text", text)
            putJsonArray("choices") { choices.forEach(::add) }
            put("blocks", blocks)
            put("part", part?.let(::id))
            put("session", session)
            put("item", item)
            put("at", at)
        }

        /** What an ask for one of the [places] is about, by path and whether it has Git. */
        fun folder(
            title: String,
            vararg places: Pair<String, Boolean>,
            starts: Boolean = true,
            worktree: Boolean = starts,
        ) = buildJsonObject {
            put("title", title)
            put("starts", starts)
            putJsonArray("places") {
                for ((path, git) in places) addJsonObject {
                    put("path", path)
                    put("git", git)
                }
            }
            put("worktree", worktree)
        }

        /** A thread as the directory lists it. Its [id] is the one of its part. */
        fun thread(
            id: String,
            title: String,
            state: String = "working",
            session: String? = null,
            mission: String = "shop",
            createdAt: Long = 1,
            origin: String = "coordinator",
            on: String? = null,
            unreachable: Boolean = false,
        ) = buildJsonObject {
            put("id", id(id))
            put("seq", 1)
            put("kind", "mission-thread")
            putJsonObject("data") {
                put("mission", id(mission))
                put("title", title)
                put("state", state)
                put("since", createdAt)
                put("session", session)
                put("about", "")
                put("origin", origin)
                put("resolvedAt", createdAt.takeIf { state == "resolved" })
                put("resolvedBy", "coordinator".takeIf { state == "resolved" })
                put("createdAt", createdAt)
                if (on != null) put("on", elsewhere(on, unreachable))
            }
        }

        val agent = buildJsonObject {
            put("agent", "fake")
            put("model", null as String?)
            put("thinkingLevel", null as String?)
        }
    }

    /** Adds a mission and returns its entity. The [files] are by name. */
    fun add(
        name: String,
        title: String = name,
        icon: String = "",
        goal: String = "People can order in the new shop.",
        session: String? = null,
        parts: List<JsonObject> = emptyList(),
        decisions: List<JsonObject> = emptyList(),
        asks: List<JsonObject> = emptyList(),
        files: Map<String, String> = emptyMap(),
        rules: String = "- Ask before a release.",
        endless: Boolean = false,
        folders: List<String> = listOf("p"),
        reached: JsonObject? = null,
        needsYou: Int = asks.size,
        newDecisions: Int = 0,
        archivedAt: Long? = null,
        pausedAt: Long? = null,
        createdAt: Long = ++clock,
        notify: String? = "coordinator-and-needs-you",
        color: String? = null,
        worker: JsonObject = agent,
        standIn: List<String> = emptyList(),
        opening: String? = null,
        projectMessages: Boolean? = null,
        missing: Map<String, String> = emptyMap(),
        continues: Boolean? = null,
        cutOff: List<String> = emptyList(),
        newsWaiting: Int = 0,
    ): JsonObject {
        val id = id(name)
        val updatedAt = ++clock
        details[id] = buildJsonObject {
            putJsonObject("mission") {
                put("id", id)
                put("title", title)
                put("icon", icon)
                color?.let { put("color", it) }
                put("goal", goal)
                put("endless", endless)
                putJsonArray("folders") { folders.forEach(::add) }
                put("coordinator", agent)
                put("worker", worker)
                put("maxSessions", 4)
                put("rules", rules)
                put("state", if (reached == null) "working" else "reached")
                put("reached", reached ?: JsonNull)
                put("session", session)
                put("seenAt", 0)
                put("createdAt", createdAt)
                put("updatedAt", updatedAt)
                put("archivedAt", archivedAt)
                if (pausedAt != null) put("pausedAt", pausedAt)
                if (notify != null) put("notify", notify)
                if (standIn.isNotEmpty()) putJsonArray("standIn") { standIn.forEach(::add) }
                if (opening != null) put("opening", opening)
                if (projectMessages != null) put("projectMessages", projectMessages)
                if (continues != null) put("continueAfterLimit", continues)
                putJsonArray("goneFolders") {
                    for ((folder, named) in missing) addJsonObject {
                        put("id", folder)
                        put("name", named)
                        put("path", "/home/sam/$named")
                    }
                }
            }
            put("parts", JsonArray(parts))
            put("decisions", JsonArray(decisions))
            put("asks", JsonArray(asks))
            putJsonArray("files") {
                for (file in files.keys) addJsonObject {
                    put("name", file)
                    put("updatedAt", updatedAt)
                }
            }
        }
        for ((file, text) in files) texts[id to file] = text
        counts[id] = buildJsonObject {
            put("needsYou", needsYou)
            put("newDecisions", newDecisions)
            putJsonArray("cutOff") { cutOff.forEach(::add) }
            put("newsWaiting", newsWaiting)
        }
        return entity(id)
    }

    fun detail(name: String) = details[id(name)]

    /** The files of the next mission that the app makes, or null from an older server. */
    var nextLibrary: ScriptedLibrary? = null

    /** Gives a mission files and returns its entity as it is now. */
    fun keeps(name: String, library: ScriptedLibrary): JsonObject {
        libraries[id(name)] = library
        return entity(id(name))
    }

    internal fun media(params: JsonObject): JsonObject? {
        val mission = params["source"]?.jsonObject?.get("mission")?.jsonPrimitive?.content
        return libraries[mission]?.media(params)
    }

    private fun entity(id: String) = buildJsonObject {
        val detail = details.getValue(id)
        val mission = detail.getValue("mission").jsonObject
        val parts = detail.getValue("parts").jsonArray.map { it.jsonObject }
        put("id", id)
        put("seq", 1)
        put("kind", "mission")
        putJsonObject("data") {
            for (key in
                listOf(
                    "title",
                    "icon",
                    "state",
                    "session",
                    "createdAt",
                    "updatedAt",
                    "archivedAt",
                )) put(key, mission.getValue(key))
            mission["notify"]?.let { put("notify", it) }
            mission["color"]?.let { put("color", it) }
            mission["pausedAt"]?.let { put("pausedAt", it) }
            put("done", parts.count { it["state"] == JsonPrimitive("done") })
            put("total", parts.size)
            counts.getValue(id).forEach(::put)
            libraries[id]?.let { put("library", it.state()) }
        }
    }

    private fun change(id: String, mission: Map<String, JsonElement>) {
        val detail = details.getValue(id)
        val next =
            detail.getValue("mission").jsonObject +
                mission +
                ("updatedAt" to JsonPrimitive(++clock))
        details[id] = JsonObject(detail + ("mission" to JsonObject(next)))
        if (mission["pausedAt"]?.jsonPrimitive?.longOrNull != null)
            count(id, "cutOff", JsonArray(working.map(::JsonPrimitive)))
    }

    private fun count(id: String, key: String, value: JsonElement) {
        counts[id] = JsonObject(counts.getValue(id) + (key to value))
    }

    fun present(name: String) = entity(id(name))

    fun file(name: String, file: String) = texts[id(name) to file]

    private fun drop(id: String, list: String, entry: JsonElement?) {
        val detail = details.getValue(id)
        val left = detail.getValue(list).jsonArray.filter { it.jsonObject["id"] != entry }
        details[id] = JsonObject(detail + (list to JsonArray(left)))
        change(id, emptyMap())
    }

    /** Replaces the parts of a mission and returns its entity. */
    fun plan(name: String, vararg parts: JsonObject): JsonObject {
        val id = id(name)
        details[id] = JsonObject(details.getValue(id) + ("parts" to JsonArray(parts.toList())))
        change(id, emptyMap())
        return entity(id)
    }

    private fun files(id: String) =
        details.getValue(id).getValue("files").jsonArray.associate {
            it.jsonObject.getValue("name").jsonPrimitive.content to
                it.jsonObject.getValue("updatedAt")
        }

    private fun mission(id: String) = buildJsonObject {
        put("mission", details.getValue(id).getValue("mission"))
    }

    /** The rules before each change that the coordinator made to them. */
    val rulesBefore = mutableMapOf<String, String>()

    internal fun movedIn(id: String, thread: String, title: String, session: String): JsonObject {
        val detail = details.getValue(id)
        val next = part(thread, title, "working", session = session, updatedAt = ++clock)
        val parts = JsonArray(detail.getValue("parts").jsonArray + next)
        details[id] = JsonObject(detail + ("parts" to parts))
        change(id, emptyMap())
        return entity(id)
    }

    internal fun takenOut(id: String, thread: String): JsonObject {
        drop(id, "parts", JsonPrimitive(thread))
        return entity(id)
    }

    /** Resolves the part [thread], or opens it again. False when there is no such part. */
    internal fun changeThread(id: String, thread: String, resolved: Boolean): Boolean {
        val detail = details[id] ?: return false
        val parts = detail.getValue("parts").jsonArray.map { it.jsonObject }
        if (parts.none { it["id"] == JsonPrimitive(thread) }) return false
        val state = JsonPrimitive(if (resolved) "done" else "working")
        val next = parts.map {
            if (it["id"] != JsonPrimitive(thread)) it else JsonObject(it + ("state" to state))
        }
        details[id] = JsonObject(detail + ("parts" to JsonArray(next)))
        change(id, emptyMap())
        return true
    }

    /**
     * What a call answers, with the entity it changes. Null when the mission is gone. A server with
     * [names] says how a mission began and what it filled in.
     */
    internal fun respond(
        method: String,
        params: JsonObject,
        names: Boolean,
    ): Pair<JsonObject, JsonObject?>? {
        if (method == "missions.create") {
            val filled =
                listOfNotNull(
                    "goal".takeIf { "goal" !in params },
                    "folder".takeIf { "folders" !in params },
                )
            val first = details.isEmpty() && (filled.size < 2 || "files" in params)
            val name = "made-${++made}"
            add(
                name,
                goal = params.getValue("title").jsonPrimitive.content,
                folders = listOf(PRIVATE),
                standIn = filled.takeIf { names }.orEmpty(),
                opening = if (!names) null else if (first) "begins" else "waits",
            )
            change(id(name), params - "mode" - "files")
            nextLibrary?.let { libraries[id(name)] = it }
            return mission(id(name)) to entity(id(name))
        }
        val id = params.getValue("id").jsonPrimitive.content
        val detail = details[id] ?: return null
        if (method.startsWith("missions.library")) {
            val library = libraries[id] ?: return null
            val before = library.changedAt
            val result = library.answer(method, params, uploaded::getValue)
            return result to entity(id).takeIf { library.changedAt != before }
        }
        val nothing = JsonObject(emptyMap())
        val file = params["name"]?.jsonPrimitive?.content.orEmpty()
        return when (method) {
            "missions.get" -> detail to null
            "missions.update" -> {
                val kept = if ("folders" in params) mapOf("goneFolders" to NONE) else emptyMap()
                change(id, params - "id" - "ifUnchanged" + kept)
                val filled = mission(id)["mission"]?.jsonObject?.get("standIn")?.jsonArray
                if (filled != null && "goal" in params)
                    change(
                        id,
                        mapOf(
                            "standIn" to JsonArray(filled.filter { it != JsonPrimitive("goal") })
                        ),
                    )
                mission(id) to entity(id)
            }
            "missions.undoRules" -> {
                val before =
                    rulesBefore[params.getValue("change").jsonPrimitive.content] ?: return null
                change(id, mapOf("rules" to JsonPrimitive(before)))
                mission(id) to entity(id)
            }
            "missions.goOn" -> {
                val which = params["sessions"]?.jsonArray
                val left = counts.getValue(id).getValue("cutOff").jsonArray
                count(
                    id,
                    "cutOff",
                    JsonArray(left.filter { which != null && it !in which }),
                )
                nothing to entity(id)
            }
            "missions.tellNews" -> {
                count(id, "newsWaiting", JsonPrimitive(0))
                nothing to entity(id)
            }
            "missions.archive" -> {
                val archived = params.getValue("archived").jsonPrimitive.boolean
                change(
                    id,
                    mapOf("archivedAt" to if (archived) JsonPrimitive(++clock) else JsonNull),
                )
                mission(id) to entity(id)
            }
            "missions.restartCoordinator" -> nothing to null
            "missions.pause" -> {
                val paused = params.getValue("paused").jsonPrimitive.boolean
                change(id, mapOf("pausedAt" to if (paused) JsonPrimitive(++clock) else JsonNull))
                mission(id) to entity(id)
            }
            "missions.changeThread" -> nothing to null
            "missions.answer" -> {
                drop(id, "asks", params["ask"])
                counts[id] =
                    JsonObject(
                        counts.getValue(id) +
                            ("needsYou" to
                                JsonPrimitive(details.getValue(id).getValue("asks").jsonArray.size))
                    )
                nothing to entity(id)
            }
            "missions.startThreads" ->
                buildJsonObject {
                    putJsonArray("threads") {
                        for (thread in params.getValue("threads").jsonArray) addJsonObject {
                            put("id", thread)
                            put("state", "queued")
                        }
                    }
                } to null
            "missions.changeTask" -> {
                val parts =
                    detail.getValue("parts").jsonArray.map {
                        if (it.jsonObject["id"] != params["thread"]) it
                        else
                            JsonObject(
                                it.jsonObject +
                                    ("detail" to params.getValue("task")) +
                                    ("updatedAt" to JsonPrimitive(++clock))
                            )
                    }
                details[id] = JsonObject(detail + ("parts" to JsonArray(parts)))
                change(id, emptyMap())
                nothing to entity(id)
            }
            "missions.keepDecision" -> {
                val kept =
                    detail.getValue("decisions").jsonArray.map {
                        if (it.jsonObject["id"] != params["decision"]) it
                        else JsonObject(it.jsonObject + ("differs" to JsonPrimitive(false)))
                    }
                details[id] = JsonObject(detail + ("decisions" to JsonArray(kept)))
                change(id, emptyMap())
                nothing to entity(id)
            }
            "missions.seen" -> {
                counts[id] = JsonObject(counts.getValue(id) + ("newDecisions" to JsonPrimitive(0)))
                change(id, mapOf("seenAt" to params.getValue("at")))
                nothing to entity(id)
            }
            "missions.readFile" ->
                buildJsonObject {
                    put("name", file)
                    put("updatedAt", files(id).getValue(file))
                    put("text", texts.getValue(id to file))
                } to null
            "missions.writeFile" -> {
                val text = params.getValue("text").jsonPrimitive.contentOrNull
                val written =
                    if (text == null) files(id) - file
                    else files(id) + (file to JsonPrimitive(clock + 1))
                if (text == null) texts -= id to file else texts[id to file] = text
                details[id] =
                    JsonObject(
                        detail +
                            ("files" to
                                buildJsonArray {
                                    for ((name, at) in written) addJsonObject {
                                        put("name", name)
                                        put("updatedAt", at)
                                    }
                                })
                    )
                change(id, emptyMap())
                nothing to entity(id)
            }
            else -> null
        }
    }
}
