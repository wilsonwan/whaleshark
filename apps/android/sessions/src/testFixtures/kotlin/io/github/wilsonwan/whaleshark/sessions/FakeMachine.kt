package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.connection.NotConnectedException
import io.github.wilsonwan.whaleshark.connection.Upload
import io.github.wilsonwan.whaleshark.connection.UploadQueue
import io.github.wilsonwan.whaleshark.connection.phoneFeatures
import io.github.wilsonwan.whaleshark.protocol.AppInfo
import io.github.wilsonwan.whaleshark.protocol.AppRecord
import io.github.wilsonwan.whaleshark.protocol.CONVERSATION_SEARCH
import io.github.wilsonwan.whaleshark.protocol.ClientConnection
import io.github.wilsonwan.whaleshark.protocol.ConnectionState
import io.github.wilsonwan.whaleshark.protocol.DATA_KIND
import io.github.wilsonwan.whaleshark.protocol.DirectoryStore
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.Event
import io.github.wilsonwan.whaleshark.protocol.GOING_BACK
import io.github.wilsonwan.whaleshark.protocol.Hello
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MESSAGE_KEYS
import io.github.wilsonwan.whaleshark.protocol.MISSIONS
import io.github.wilsonwan.whaleshark.protocol.MISSION_LIBRARY
import io.github.wilsonwan.whaleshark.protocol.MISSION_LOOKS
import io.github.wilsonwan.whaleshark.protocol.MISSION_MOVES
import io.github.wilsonwan.whaleshark.protocol.MISSION_NAMES
import io.github.wilsonwan.whaleshark.protocol.MISSION_RESTART
import io.github.wilsonwan.whaleshark.protocol.MISSION_THREAD_NAMES
import io.github.wilsonwan.whaleshark.protocol.NO_FOLDER
import io.github.wilsonwan.whaleshark.protocol.PREAMBLE
import io.github.wilsonwan.whaleshark.protocol.ParsedMessage
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.PortStream
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.REPLACE_SIDE_CHAT
import io.github.wilsonwan.whaleshark.protocol.Reply
import io.github.wilsonwan.whaleshark.protocol.ReplyError
import io.github.wilsonwan.whaleshark.protocol.Request
import io.github.wilsonwan.whaleshark.protocol.SCHEDULES
import io.github.wilsonwan.whaleshark.protocol.SESSION_LINKS
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHATS
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHAT_KEYS
import io.github.wilsonwan.whaleshark.protocol.SIDE_CHAT_LIST
import io.github.wilsonwan.whaleshark.protocol.SavedSettings
import io.github.wilsonwan.whaleshark.protocol.SessionMethods
import io.github.wilsonwan.whaleshark.protocol.TerminalOutput
import io.github.wilsonwan.whaleshark.protocol.USAGE_CHOICE
import io.github.wilsonwan.whaleshark.protocol.encodeFrame
import io.github.wilsonwan.whaleshark.protocol.encodeMessage
import io.github.wilsonwan.whaleshark.protocol.occurrences
import io.github.wilsonwan.whaleshark.protocol.parseMessage
import io.github.wilsonwan.whaleshark.protocol.timelineWords
import io.github.wilsonwan.whaleshark.protocol.uploadAttachment
import java.nio.ByteBuffer
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

private fun JsonObject.string(key: String) = getValue(key).jsonPrimitive.content

/** What a list becomes when a change names the entries it [changed], or [value] without names. */
/** The answer of a server that gives each agent the name in the settings. */
private fun named(answer: JsonObject, details: JsonObject?): JsonObject {
    val listed = answer["agents"] as? JsonArray ?: return answer
    return answer.updated {
        putJsonArray("agents") {
            for (agent in listed.map { it.jsonObject }) {
                val name = (details?.get(agent.string("id")) as? JsonObject)?.get("name")
                add(
                    if (name == null) agent
                    else
                        agent.updated {
                            put("name", name)
                            put("usualName", agent.getValue("name"))
                        }
                )
            }
        }
    }
}

private fun merged(
    setting: String,
    before: JsonElement?,
    value: JsonElement,
    changed: JsonElement?,
): JsonElement {
    if (changed == null || before !is JsonObject || value !is JsonObject) return value
    val entries = changed.jsonArray.map { it.jsonPrimitive.content }
    val names =
        (if (setting == "agentPreferences") entries.map { it.substringBefore('/') } else entries)
            .toSet()
    return JsonObject(before - names + value.filterKeys { it in names })
}

private fun JsonObject.number(key: String) = getValue(key).jsonPrimitive.long

private fun JsonObject.updated(block: JsonObjectBuilder.() -> Unit) = buildJsonObject {
    this@updated.forEach { (key, value) -> put(key, value) }
    block()
}

enum class Turn {
    REPLY,
    TOOL,
    APPROVAL,
    QUESTION,
    TRUST,
    SECRET,
    FAILURE,
}

/** What a data frame has before the data: its length, its kind and its transfer. */
private const val FRAME_HEAD_BYTES = 9

/**
 * Run scripts and calls on the same single-threaded scope. Call [connect] before the first turn.
 */
class FakeMachine(
    private val scope: CoroutineScope,
    entities: List<JsonObject> = listOf(project(), session("s")),
    timelines: Map<String, List<JsonObject>> = emptyMap(),
    var agents: JsonObject = defaultAgents(),
) : MachineLink {
    companion object {
        fun project(
            id: String = "p",
            name: String = "Demo",
            path: String = "/demo",
            trust: String? = "ask",
            secrets: List<String> = emptyList(),
            sharedKey: String? = null,
            address: String? = null,
            apart: Boolean = false,
            withoutFolder: Boolean = false,
            archived: Boolean = false,
            folderMissing: Boolean? = null,
        ) = buildJsonObject {
            put("id", id)
            put("seq", 1)
            put("kind", "project")
            putJsonObject("data") {
                put("name", name)
                put("path", path)
                if (trust != null) put("trust", trust)
                if (sharedKey != null) put("sharedKey", sharedKey)
                if (address != null) put("address", address)
                if (apart) put("apart", true)
                if (withoutFolder) put("withoutFolder", true)
                if (archived) put("archived", true)
                if (folderMissing != null) put("folderMissing", folderMissing)
                if (secrets.isNotEmpty())
                    putJsonArray("env") {
                        for (name in secrets) addJsonObject {
                            put("name", name)
                            put("secret", true)
                        }
                    }
            }
        }

        fun session(
            id: String,
            project: String = "p",
            agent: String = "fake",
            mode: String = "ask",
        ) = buildJsonObject {
            put("id", id)
            put("seq", 2)
            put("kind", "session")
            putJsonObject("data") {
                put("project", project)
                put("agent", agent)
                put("title", "")
                put("mode", mode)
                put("created", 1)
                put("lastActivity", 1)
                put("state", "idle")
                put("request", JsonNull)
            }
        }

        /** The machine's settings as a current server sends them, with [values] on top. */
        fun settings(vararg values: Pair<String, JsonElement>) = buildJsonObject {
            put("id", "machine")
            put("seq", 3)
            put("kind", "settings")
            put(
                "data",
                JsonObject(
                    buildJsonObject {
                        put("defaultPermissionMode", "ask")
                        put("defaultProjectTrust", "ask")
                        put("newSessionAgent", JsonNull)
                        put("worktreeFolder", JsonNull)
                        put("branchPrefix", "whaleshark/")
                        put("branchNaming", "prefix")
                        put("branchInstructions", "")
                        put("gitTextStyle", "repository")
                        put("gitTextRules", "")
                        put("pullRequestTemplate", true)
                        put("dropAgentCredit", false)
                        put("continueAfterLimit", false)
                        put("archiveAfterMerge", "off")
                        put("snoozeUntilLimit", false)
                        put("promptSuggestions", true)
                        put("keepAwake", true)
                        put("keepRecord", true)
                        put("worktreeSweep", false)
                        put("worktreeIdleDays", 30)
                    } + values
                ),
            )
        }

        private fun defaultAgents() = buildJsonObject {
            putJsonArray("agents") {
                addJsonObject {
                    put("id", "fake")
                    put("name", "Fake agent")
                    put("state", "ready")
                    put("version", JsonNull)
                    put("message", JsonNull)
                    putJsonArray("permissionModes") {
                        for (mode in PermissionMode.entries) addJsonObject {
                            put("mode", mode.wire)
                            put("enforcedBy", "agent")
                        }
                    }
                }
            }
        }
    }

    var titleKeySet = false
    var titleModels = listOf("swift", "swift-mini", "swift-large")

    private val mutableState = MutableStateFlow<MachineState>(MachineState.Idle)
    var throughHub = false
    override val state = mutableState.asStateFlow()
    private val changes = MutableSharedFlow<Event>()
    override val events = changes.asSharedFlow()
    private val printed = MutableSharedFlow<TerminalOutput>()
    override val terminalOutput = printed.asSharedFlow()
    override val directory = DirectoryStore(scope)
    private val entries =
        entities.associateByTo(linkedMapOf()) { EntityKey(it.string("kind"), it.string("id")) }
    private val manualUnread = mutableSetOf<String>()
    private val unreadAt = mutableMapOf<String, Long>()
    private val running =
        entries.keys
            .filter { it.kind == "session" && active(data(it.id)) }
            .mapTo(mutableSetOf()) { it.id }
    private val history =
        timelines.mapValuesTo(mutableMapOf()) { (_, items) ->
            items.associateByTo(linkedMapOf()) { it.string("id") }
        }
    private var directorySeq = entities.maxOfOrNull { it.number("seq") } ?: 0L
    private var nextConnection = 0L
    private var generation = 1
    val epoch
        get() = "epoch-$generation"

    private var peer: ClientConnection? = null
    private val delivered = mutableListOf<Event>()
    private val received = mutableListOf<TerminalOutput>()
    private val subscriptions = mutableSetOf<String>()
    private val failures = mutableMapOf<String, ReplyError>()
    private val holds = mutableMapOf<String, ArrayDeque<CompletableDeferred<Unit>>>()
    private val stalls = mutableMapOf<String, CompletableDeferred<Unit>>()
    private val scripts = ArrayDeque<Turn>()
    var inspectSecret: (JsonElement) -> Unit = {}

    private fun record(message: Request): Request {
        if (message.method == "titleApi.check" || message.method == "titleApi.setKey") {
            val params = message.params.jsonObject
            val key = params["key"] ?: return message
            if (key == JsonNull) return message
            inspectSecret(key)
            return message.copy(params = params.updated { put("key", "[redacted]") })
        }
        if (message.method == "mcp.setSecret" || message.method == "mcp.signInFinish") {
            val key = if (message.method == "mcp.setSecret") "value" else "code"
            val value = message.params.jsonObject.getValue(key)
            if (value == JsonNull) return message
            inspectSecret(value)
            return message.copy(
                params = message.params.jsonObject.updated { put(key, "[redacted]") }
            )
        }
        if (message.method != "sessions.answer") return message
        val params = message.params.jsonObject
        val answer = params.getValue("answer").jsonObject
        if (answer["kind"] != JsonPrimitive("secret")) return message
        val value = answer.getValue("value")
        inspectSecret(value)
        val safe = answer.updated { if (value != JsonNull) put("value", "[redacted]") }
        return message.copy(params = params.updated { put("answer", safe) })
    }

    val calls = mutableListOf<Request>()
    private val retiredNames = mutableMapOf<String, String>()
    var features = emptyList<String>()

    /** The id of the project that was added last. */
    var added: String? = null
        private set

    override val record = AppRecord()
    val dictation = FakeDictation()
    var setupRuns = emptyList<JsonObject>()
    var setupStart: JsonObject? = null
    var setupProviders = emptyList<JsonObject>()
    var skills = buildJsonObject { put("skills", JsonArray(emptyList())) }
    var skillTexts = emptyMap<String, String>()
    var commands = buildJsonObject {
        put("commands", JsonArray(emptyList()))
        put("known", false)
    }
    val files = ScriptedFiles()
    val terminals = ScriptedTerminals(this)
    val devices = ScriptedDevices(this)
    val builds = ScriptedBuilds(this)
    val proofs = ScriptedProofs(this)
    val usage = ScriptedUsage()
    val schedules = ScriptedSchedules()
    val missions = ScriptedMissions()
    val moves = ScriptedMoves(missions)
    val forge by lazy { ScriptedForge() }
    /** How many favourite models the server keeps. */
    var favoriteLimit = 50

    /** Gives the server the `favorites` feature with these starred models. */
    fun favorites(vararg models: JsonObject) {
        features = features + "favorites"
        entries[EntityKey("favorites", "machine")] = buildJsonObject {
            put("id", "machine")
            put("seq", 1)
            put("kind", "favorites")
            put("data", buildJsonObject { put("models", JsonArray(models.toList())) })
        }
    }

    /** Gives the server the automations of this app, with [added] in its directory. */
    fun automations(vararg added: JsonObject) {
        features = features + SCHEDULES
        for (entity in added) entries[EntityKey("schedule", entity.string("id"))] = entity
    }

    /** Gives the server the feature `missions`, with [added] in its directory. */
    fun missions(vararg added: JsonObject) {
        features = features + MISSIONS
        for (entity in added) entries[EntityKey("mission", entity.string("id"))] = entity
    }

    var foundChats = JsonArray(emptyList())
    val sideChats = ScriptedSideChats()

    /** Gives the server the `side-chats` feature, and every agent the ability to have one. */
    fun haveSideChats() {
        features = features + SIDE_CHATS + REPLACE_SIDE_CHAT + SIDE_CHAT_KEYS
        capabilities("sideChat")
    }

    private suspend fun tell(chat: JsonObject) {
        if (chat.string("id") in subscriptions) emit(Event("sideChats.changed", chat))
        if (SIDE_CHAT_LIST in features && chat.string("session") in subscriptions)
            emit(
                Event(
                    "sideChats.listChanged",
                    buildJsonObject { put("session", chat.string("session")) },
                )
            )
    }

    suspend fun deleteAside(chat: String) = tell(sideChats.mark(chat, "deleted", true))

    suspend fun restoreAside(chat: String) = tell(sideChats.restore(chat))

    suspend fun replaceAside(session: String, text: String) {
        val before = checkNotNull(sideChats.of(session)).string("id")
        val id = sideChats.open(session, true).string("id")
        tell(checkNotNull(sideChats[before]))
        append(id, "user") { put("text", text) }
        sideChats.mark(id, "empty", false)
        tell(sideChats.mark(id, "working", true))
    }

    /** Answers the open question of a side chat. */
    suspend fun answerAside(chat: String, text: String) {
        append(chat, "agent") {
            put("author", "Fake agent")
            put("model", JsonNull)
            put("text", text)
            put("streaming", false)
        }
        tell(sideChats.mark(chat, "working", false))
    }

    private val sideQuestions = mutableSetOf<String>()

    private suspend fun aside(call: Request, params: JsonObject): JsonObject {
        fun chat(value: JsonObject) = buildJsonObject { put("chat", value) }
        if (call.method == "sideChats.received")
            return buildJsonObject {
                put("accepted", params.string("key") in sideQuestions)
            }
        if (call.method == "sideChats.list")
            return sideChats.list(params.string("session"), "archived" in params)
        if (call.method == "sideChats.open") {
            val opened =
                if ("chat" in params) checkNotNull(sideChats[params.string("chat")])
                else sideChats.open(params.string("session"), "fresh" in params, "create" in params)
            if ("check" !in params) return chat(opened)
            return chat(
                JsonObject(
                    opened + ("accepted" to JsonPrimitive(params.string("check") in sideQuestions))
                )
            )
        }
        val id = params.string("chat")
        when (call.method) {
            "sideChats.restore" -> {
                val restored =
                    if (SIDE_CHAT_LIST in features) sideChats.mark(id, "deleted", false)
                    else sideChats.restore(id)
                return chat(restored.also { tell(it) })
            }
            "sideChats.delete" -> deleteAside(id)
            "sideChats.stop" -> tell(sideChats.mark(id, "working", false))
            "sideChats.send" -> {
                val text = params.string("text")
                if (id !in sideChats.titles) sideChats.titles[id] = text
                if ("key" in params) sideQuestions.add(params.string("key"))
                append(id, "user") {
                    put("text", text)
                    params["quotes"]?.let { put("quotes", it) }
                }
                sideChats.mark(id, "empty", false)
                tell(sideChats.mark(id, "working", true))
            }
        }
        return JsonObject(emptyMap())
    }

    private var mcp: ScriptedMcp? = null

    /** Gives the server MCP servers. Without them it is one that is too old for them. */
    fun mcpServers(servers: ScriptedMcp) {
        mcp = servers
        entries[EntityKey("mcp", "machine")] = servers.entity()
    }

    val savedSettings = ScriptedSavedSettings()

    private val more = mutableMapOf<String, (JsonObject) -> JsonObject>()

    /** What the server says about the worktree of a session before it is deleted. */
    var deletedWorktree: JsonObject? = null
    /** What the server says is still there of a worktree after its session was deleted. */
    var keptWorktree: JsonObject? = null

    /** Also answers [method], as a part of the server that no session needs. */
    fun answers(method: String, answer: (params: JsonObject) -> JsonObject) {
        more[method] = answer
    }

    private val before = mutableMapOf<String, suspend (params: JsonObject) -> ReplyError?>()

    /** Answers [method] with nothing or an error, after what [send] sent before that. */
    fun sends(method: String, send: suspend (params: JsonObject) -> ReplyError?) {
        before[method] = send
        answers(method) { JsonObject(emptyMap()) }
    }

    /** Gives the server the `saved-settings` feature. */
    fun keepsSettings() {
        features = features + SavedSettings.FEATURE
    }

    /** What the person's other computers have, for a setting that goes back to it. */
    var sharedValues = JsonObject(emptyMap())

    /** Each project's icon as its version, type and padded base64 bytes. Others have none. */
    val icons = ConcurrentHashMap<String, Triple<String, String, String>>()

    /** Gives the server the `project-icons` feature. */
    fun projectIcons() {
        features = features + "project-icons"
    }

    /**
     * The images of a server with the `image-read` feature, by their id, address or path. That of a
     * proof goes by its item and the name of the picture, such as `p1:before`.
     */
    val images = ConcurrentHashMap<String, ByteArray>()

    /** Gives the server the `image-read` feature, with pages of [imagePage] bytes. */
    fun imageRead(page: Int = 256 * 1024) {
        features = features + "image-read"
        imagePage = page
    }

    private var imagePage = 0

    /** What is linked to each session, for a server with the `session-links` feature. */
    val links = mutableMapOf<String, ScriptedLinks>()

    /** Gives the server the `session-links` feature, with [linked] for [session]. */
    fun sessionLinks(linked: ScriptedLinks = ScriptedLinks(), session: String = "s") {
        if (SESSION_LINKS !in features) features = features + SESSION_LINKS
        links[session] = linked
        val key = EntityKey("session", session)
        entries[key]?.let { entry ->
            entries[key] = entry.updated {
                put(
                    "data",
                    entry.getValue("data").jsonObject.updated { with(linked) { summary() } },
                )
            }
        }
    }

    /** Tells the app that what is linked to [session] changed. */
    suspend fun linksChanged(session: String = "s") =
        update(session) { with(links.getValue(session)) { summary() } }

    /** What each project offers to start a worktree from. Others are not in a repository. */
    val bases = ConcurrentHashMap<String, JsonObject>()

    /** The folder that each session with a worktree works in. */
    val worktreeFolders = ConcurrentHashMap<String, String>()

    var foundFiles = buildJsonObject {
        put("paths", JsonArray(emptyList()))
        put("complete", true)
    }
    val locatedFiles = mutableMapOf<String, String>()
    val models = mutableMapOf<String, JsonObject>()
    private val queues = mutableMapOf<String, List<JsonObject>>()
    private val unqueued = mutableMapOf<String, Pair<JsonObject, List<JsonObject>>>()

    /** The keys of the messages it has. */
    private val taken = mutableSetOf<String>()

    fun waiting(id: String) = queues[id].orEmpty()

    val folders = mutableMapOf<String?, JsonObject>()
    var publishProjects = true

    /** Why the folders that it makes have no first commit. */
    var noCommit: JsonObject? = null
    var cancelledListings = 0
        private set

    private val pendingFiles = mutableMapOf<String, JsonObject>()

    suspend fun setQueue(id: String, rows: List<JsonObject>) {
        queues[id] = rows
        val version = data(id)["queue"]?.jsonObject?.number("version") ?: 0
        update(id) {
            putJsonObject("queue") {
                put("count", rows.size)
                put("version", version + 1)
            }
        }
    }

    suspend fun quickReply(session: String, message: String, text: String, complete: Boolean) =
        emit(
            Event(
                "quickReplies.changed",
                buildJsonObject {
                    put("session", session)
                    put("message", message)
                    put("text", text)
                    put("complete", complete)
                },
            )
        )

    suspend fun takeSteer(id: String, entry: String) {
        val rows = queues.getValue(id)
        val steer = rows.single { it.string("id") == entry && it.string("kind") == "steer" }
        setQueue(id, rows - steer)
        append(id, "user", entry) {
            put("text", steer.string("text"))
            put("continuesTurn", true)
            steer["attachments"]?.let { put("attachments", it) }
        }
    }

    fun capabilities(vararg names: String) {
        agents = agents.updated {
            put(
                "agents",
                JsonArray(
                    agents.getValue("agents").jsonArray.map { agent ->
                        agent.jsonObject.updated {
                            putJsonObject("capabilities") { for (name in names) put(name, true) }
                        }
                    }
                ),
            )
        }
    }

    fun script(vararg turns: Turn) {
        scripts.addAll(turns)
    }

    fun failNext(method: String, code: String, message: String) {
        failures[method] = ReplyError(code, message)
    }

    fun hold(method: String) =
        CompletableDeferred<Unit>().also { holds.getOrPut(method) { ArrayDeque() }.add(it) }

    /**
     * The next [method] stays untaken until this completes, and for good if the connection ends.
     */
    fun stall(method: String) = CompletableDeferred<Unit>().also { stalls[method] = it }

    suspend fun connect() {
        check(peer == null)
        lateinit var client: ClientConnection
        client =
            ClientConnection(
                { bytes ->
                    if (!bytes.contentEquals(PREAMBLE)) {
                        val message =
                            (parseMessage(bytes.copyOfRange(5, bytes.size)) as ParsedMessage.Known)
                                .message
                        if (message is Request) {
                            val recorded = record(message)
                            calls.add(recorded)
                            val gate = holds[message.method]?.removeFirstOrNull()
                            val error = failures.remove(message.method)
                            val stall = stalls.remove(message.method)
                            scope.launch {
                                stall?.await()
                                if (peer !== client) return@launch
                                val problem =
                                    error
                                        ?: before[message.method]?.invoke(
                                            recorded.params.jsonObject
                                        )
                                val reply =
                                    if (problem != null) Reply.Failure(recorded.id, problem)
                                    else respond(recorded)
                                if (gate == null) client.receive(encodeMessage(reply))
                                else
                                    scope.launch {
                                        gate.await()
                                        client.receive(encodeMessage(reply))
                                    }
                            }
                        }
                    }
                },
                "1",
                phoneFeatures(),
            )
        client.addEventMessageListener { delivered += it }
        client.addOutputListener { received += it }
        peer = client
        directory.follow(client)
        client.open()
        val app = AppInfo("Fake", "$generation")
        client.receive(PREAMBLE + encodeMessage(Hello(1, features, app)))
        directory.subscribe()
        mutableState.value =
            MachineState.Connected(
                app,
                (client.state.value as ConnectionState.Open).features,
                emptyList(),
                nextConnection++,
                throughHub = throughHub,
                missionLooks = MISSION_LOOKS in features,
                missionLibrary = MISSION_LIBRARY in features,
                missionRestart = MISSION_RESTART in features,
            )
    }

    fun drop() = disconnect(MachineState.Idle)

    fun disconnect(state: MachineState) {
        devices.attached.clear()
        mutableState.value = state
        peer?.streamClosed()
        peer = null
        subscriptions.clear()
    }

    suspend fun restart() {
        drop()
        generation++
        standing.clear()
        running.toList().forEach { end(it, "interrupted") }
        connect()
    }

    private val uploads = UploadQueue(state)
    private var transfer = 0
    var uploadMediaType: String? = null
    var uploadName: String? = null
    var uploadSize: Long? = null

    /** The files that the app uploaded. */
    val uploaded = mutableListOf<ByteArray>()

    override suspend fun upload(connection: MachineState.Connected, upload: Upload) =
        uploads.run(connection) {
            upload.progress(0)
            val number = ++transfer
            val request = uploadAttachment(upload.name, upload.size, number, asFile = upload.asFile)
            var file = ByteArray(0)
            upload.withSource { source ->
                upload.stream(source, number) { frame, _ -> file += frame.drop(FRAME_HEAD_BYTES) }
            }
            uploaded += file
            missions.uploaded["upload-$number"] = file
            callOn(connection, request.method.name, request.params)
        }

    /** What the app sent as data, with its transfer. */
    val sentData = mutableListOf<Pair<Long, ByteArray>>()

    override fun sendData(connection: MachineState.Connected, transfer: Long, data: ByteArray) {
        sentData += transfer to data
    }

    /** The sessions and ports that a page connected to. */
    val openedPorts = mutableListOf<Triple<String, Int, Int?>>()

    override suspend fun openPort(
        connection: MachineState.Connected,
        session: String,
        port: Int,
        family: Int?,
    ): PortStream {
        openedPorts += Triple(session, port, family)
        return object : PortStream {
            override suspend fun read(): ByteArray? = null

            override suspend fun write(bytes: ByteArray) = Unit

            override suspend fun end() = Unit

            override fun close() = Unit
        }
    }

    override suspend fun call(method: String, params: JsonObject) =
        try {
            (peer ?: throw NotConnectedException()).call(method, params)
        } catch (e: kotlinx.coroutines.CancellationException) {
            if (method == "folders.list") cancelledListings++
            throw e
        }

    val standing = mutableListOf<JsonObject>()

    suspend fun notifySession(notice: JsonObject) {
        standing.removeAll {
            it["session"] == notice["session"] && it["schedule"] == notice["schedule"]
        }
        standing.add(notice)
        if (standing.size > 100) standing.removeAt(0)
        emit(
            Event(
                "notifications.sent",
                buildJsonObject {
                    put("epoch", epoch)
                    put("notification", notice)
                },
            )
        )
    }

    var holdDirectory = false
    private val delayed = ArrayDeque<Event>()

    suspend fun flushDirectory() {
        holdDirectory = false
        while (delayed.isNotEmpty()) emit(delayed.removeFirst())
    }

    suspend fun emit(event: Event) {
        if (holdDirectory && event.name == "directory.changed") {
            delayed.add(event)
            return
        }
        val client = peer ?: return
        delivered.clear()
        client.receive(encodeMessage(event))
        if (client.state.value !is ConnectionState.Open) drop()
        else {
            delivered.toList().forEach { changes.emit(it) }
            passOn()
        }
    }

    private suspend fun passOn() {
        val output = received.toList()
        received.clear()
        output.forEach { printed.emit(it) }
    }

    /** Sends [text] in a data frame of [transfer], as a terminal prints it. */
    suspend fun print(transfer: Long, text: String) = deliver(transfer, text.encodeToByteArray())

    suspend fun deliver(transfer: Long, data: ByteArray) {
        val client = peer ?: return
        val body = ByteBuffer.allocate(4 + data.size).putInt(transfer.toInt()).put(data)
        client.receive(encodeFrame(DATA_KIND, body.array()))
        passOn()
    }

    private fun items(session: String) = history.getOrPut(session) { linkedMapOf() }

    private fun seq(session: String) =
        maxOf(items(session).values.maxOfOrNull { it.number("rev") } ?: 0L, cuts[session] ?: 0L)

    /** The point from which a subscription begins anew, since items went away or came back. */
    private val cuts = mutableMapOf<String, Long>()
    private val left = mutableMapOf<String, List<JsonObject>>()

    /** What a call of the `going-back` feature names instead of going back, once. */
    var lostFiles: JsonObject? = null

    /** Gives the server the `going-back` feature, and every message of the person [offers]. */
    fun goesBack(offers: JsonObject, runningItem: String? = null) {
        features = features + GOING_BACK
        answers("sessions.points") { params ->
            buildJsonObject {
                putJsonArray("points") {
                    val messages =
                        items(params.string("session")).values.filter {
                            it.string("kind") == "user"
                        }
                    for (item in messages.takeLast(ProtocolLimits.MAX_SESSION_POINTS)) {
                        val id = item.string("id")
                        if (id != runningItem) add(offers.updated { put("item", id) })
                    }
                }
            }
        }
    }

    /** Takes [item] and all after it out of the conversation. */
    private suspend fun cut(id: String, item: String): Boolean {
        val from = items(id)[item]?.number("seq") ?: return false
        val gone = items(id).values.filter { it.number("seq") >= from }
        left[id] = gone + left[id].orEmpty()
        rewrite(id) { for (row in gone) items(id).remove(row.string("id")) }
        return true
    }

    private suspend fun rewrite(id: String, change: () -> Unit) {
        val next = seq(id) + 2
        change()
        cuts[id] = next
        publish(id)
    }

    private suspend fun goBack(call: Request, id: String, params: JsonObject): JsonObject? {
        lostFiles?.let {
            lostFiles = null
            return buildJsonObject { put("lost", it) }
        }
        if (call.method == "sessions.goBack") {
            if (!cut(id, params.string("item"))) return null
            update(id) { putJsonObject("wentBack") { put("files", true) } }
        } else {
            val back = left.remove(id) ?: return null
            rewrite(id) { for (row in back) items(id)[row.string("id")] = row }
            update(id) { put("wentBack", JsonNull) }
        }
        return JsonObject(emptyMap())
    }

    private fun held(data: JsonObject) = data["hold"]?.let { it != JsonNull } == true

    private fun active(data: JsonObject) =
        data.string("state") == "needs-you" || data.string("state") == "working" && !held(data)

    private fun data(session: String) =
        entries.getValue(EntityKey("session", session)).getValue("data").jsonObject

    private fun itemBytes(item: JsonObject) = item.toString().encodeToByteArray().size + 1

    var nextPageRead: String? = null
    /** The title and the text of each version that is kept, by its number. */
    private val versions = mutableMapOf<Pair<String, String>, Map<Long, Pair<String, String>>>()
    private val newest = mutableMapOf<Pair<String, String>, Long>()

    /** Names no versions, as a server that keeps only the newest. */
    var keepsVersions = true

    suspend fun showPage(session: String, id: String, title: String, html: String?) {
        val old = items(session).values.find { it["page"] == JsonPrimitive(id) }
        val next = seq(session) + 1
        val key = session to id
        if (html == null) versions.remove(key)
        else {
            val number = (newest[key] ?: 0) + 1
            newest[key] = number
            val kept = versions[key].orEmpty() + (number to (title to html))
            versions[key] = kept.filterKeys { it > number - ProtocolLimits.MAX_PAGE_VERSIONS }
        }
        publish(
            session,
            buildJsonObject {
                put("kind", "page")
                put("page", id)
                put("id", old?.string("id") ?: "item-$next")
                put("seq", old?.number("seq") ?: next)
                put("time", old?.number("time") ?: next)
                put("rev", next)
                put("title", title)
                put("size", html?.encodeToByteArray()?.size ?: old?.number("size")?.toInt() ?: 0)
                put("removed", html == null)
                putVersions(key)
            },
        )
    }

    private fun JsonObjectBuilder.putVersions(page: Pair<String, String>) {
        if (!keepsVersions) return
        put("version", newest[page] ?: 1)
        put("versions", versions[page]?.size ?: 1)
    }

    private fun records(session: String) =
        items(session)
            .values
            .filter { it.string("kind") == "page" }
            .sortedByDescending { it.number("seq") }
            .map {
                buildJsonObject {
                    put("id", it.string("page"))
                    put("title", it.string("title"))
                    put("size", it.number("size"))
                    put("removed", it.getValue("removed"))
                    put("createdAt", it.number("time"))
                    put("updatedAt", it.number("rev"))
                    putVersions(session to it.string("page"))
                }
            }

    private fun page(items: List<JsonObject>): JsonObject {
        var bytes = 0
        val rows =
            items
                .takeLast(50)
                .asReversed()
                .takeWhile {
                    bytes += itemBytes(it)
                    bytes <= 8 * 1024 * 1024
                }
                .asReversed()
        return buildJsonObject {
            put("items", JsonArray(rows))
            put("older", items.size > rows.size)
        }
    }

    private fun subscription(session: String, cursor: JsonObject?): JsonObject {
        subscriptions.add(session)
        val seq = seq(session)
        val all = items(session).values.sortedBy { it.number("seq") }
        val after = cursor?.number("seq") ?: 0
        val delta = all.filter { it.number("rev") > after }.sortedBy { it.number("rev") }
        val reset =
            cursor?.string("epoch") != epoch ||
                after > seq ||
                after < (cuts[session] ?: 0L) ||
                delta.size > 500 ||
                delta.sumOf { itemBytes(it).toLong() } > 8 * 1024 * 1024
        val result =
            if (reset) page(all)
            else
                buildJsonObject {
                    put("items", JsonArray(delta))
                    put("older", false)
                }
        return result.updated {
            put("epoch", epoch)
            put("seq", seq)
            put("reset", reset)
        }
    }

    var archiveScan = 20_000
    var sessionLimit = 2000

    private fun JsonObject.at() =
        getValue("data")
            .jsonObject["archivedAt"]
            ?.takeUnless { it == JsonNull }
            ?.jsonPrimitive
            ?.long

    private fun current(entity: JsonObject) = entity.updated { put("seq", directorySeq) }

    /** Whether the server has read every conversation for its search. */
    var searchComplete = true

    /** Gives the server the `conversation-search` feature. */
    fun conversationSearch() {
        features = features + CONVERSATION_SEARCH
    }

    private fun places(params: JsonObject): JsonObject {
        val words = params.string("query")
        val project = params["project"]?.jsonPrimitive?.content
        val found =
            history
                .mapNotNull { (session, items) ->
                    if (project != null && data(session).string("project") != project)
                        return@mapNotNull null
                    items.values
                        .filter {
                            it["text"]
                                ?.jsonPrimitive
                                ?.content
                                ?.contains(words, ignoreCase = true) == true
                        }
                        .maxByOrNull { it.number("seq") }
                        ?.let { session to it }
                }
                .take(ProtocolLimits.MAX_FOUND_SESSIONS)
        return buildJsonObject {
            put("epoch", epoch)
            putJsonArray("places") {
                for ((session, item) in found) addJsonObject {
                    val text = item.string("text")
                    val at = text.indexOf(words, ignoreCase = true)
                    val end = at + words.length
                    put("session", session)
                    put("item", item.string("id"))
                    put("seq", item.number("seq"))
                    put("time", item.number("time"))
                    putJsonArray("line") {
                        for (piece in
                            listOf(
                                text.substring(0, at) to false,
                                text.substring(at, end) to true,
                                text.substring(end) to false,
                            )) if (piece.first.isNotEmpty())
                            addJsonObject {
                                put("text", piece.first)
                                put("found", piece.second)
                            }
                    }
                }
            }
            put(
                "sessions",
                JsonArray(found.map { current(entries.getValue(EntityKey("session", it.first))) }),
            )
            put("complete", searchComplete)
        }
    }

    private fun archived(params: JsonObject): JsonObject {
        val before = params["before"]?.jsonObject
        val words =
            params["query"]?.jsonPrimitive?.content.orEmpty().trim().split(Regex("\\s+")).take(10)
        val rows =
            entries.values
                .filter { row ->
                    val at = row.at() ?: return@filter false
                    before == null ||
                        at < before.number("at") ||
                        at == before.number("at") && row.string("id") < before.string("id")
                }
                .sortedWith(
                    compareByDescending<JsonObject> { it.at() }.thenByDescending { it.string("id") }
                )
        val matches = mutableListOf<JsonObject>()
        var scanned = 0
        for (row in rows) {
            if (scanned == archiveScan || matches.size == 50) break
            scanned++
            val session = data(row.string("id"))
            val project =
                entries[EntityKey("project", session.string("project"))]
                    ?.get("data")
                    ?.jsonObject
                    ?.string("name")
                    .orEmpty()
            if (
                words.all {
                    (session.string("title") + " " + project).contains(it, ignoreCase = true)
                }
            )
                matches.add(current(row))
        }
        return buildJsonObject {
            put("epoch", epoch)
            put("sessions", JsonArray(matches))
            if (scanned == rows.size) put("next", JsonNull)
            else
                putJsonObject("next") {
                    val last = rows[scanned - 1]
                    put("at", last.at())
                    put("id", last.string("id"))
                }
        }
    }

    private suspend fun respond(call: Request): Reply {
        val params = call.params.jsonObject
        val id = params["session"]?.jsonPrimitive?.content
        fun refused(code: String) =
            Reply.Failure(call.id, ReplyError(code, "Fake machine refused the call."))
        fun ok(result: JsonObject = JsonObject(emptyMap())) = Reply.Success(call.id, result)
        more[call.method]?.let { answer ->
            return ok(answer(params))
        }
        links[id]?.let { linked ->
            val before = linked.revision
            linked.answer(call.method, params)?.let { answer ->
                if (linked.revision != before) linksChanged(checkNotNull(id))
                return ok(answer)
            }
        }
        mcp?.let {
            if (!call.method.startsWith("mcp.")) return@let
            return try {
                val before = it.entity()
                val result = it.answer(call.method, params)
                if (it.entity() != before) change(it.entity())
                ok(result)
            } catch (e: ScriptedMcp.Refused) {
                Reply.Failure(call.id, ReplyError(e.code, e.message.orEmpty()))
            }
        }
        if (call.method == "sideChats.find") return ok(buildJsonObject { put("chats", foundChats) })
        if (call.method.startsWith("sideChats."))
            return if (SIDE_CHATS in features) ok(aside(call, params))
            else refused("unknown_method")
        if (id != null && call.method == "timeline.subscribe") {
            val chat = sideChats[id]
            if (chat != null) {
                val result = subscription(id, params["cursor"]?.jsonObject)
                if (chat["empty"] == JsonPrimitive(false)) tell(chat)
                return ok(result)
            }
        }
        if (call.method.startsWith("forge.") || call.method.startsWith("pullRequests."))
            return ok(forge.answer(call.method, params))
        if (call.method.startsWith("schedules.")) {
            if (schedules.outdated(call.method, params)) return refused("conflict")
            val (result, changed) =
                schedules.respond(call.method, params) ?: return refused("not_found")
            if (changed != null) change(changed)
            return ok(result)
        }
        if (call.method == "missions.changeThread" && "resolved" in params) {
            val mission = params.getValue("id").jsonPrimitive.content
            val thread = params.getValue("thread").jsonPrimitive.content
            val resolved = params.getValue("resolved").jsonPrimitive.boolean
            if (!missions.changeThread(mission, thread, resolved)) return refused("not_found")
            resolveThread(thread, resolved)
            return ok()
        }
        if (call.method == "missions.addSession" || call.method == "missions.takeOut") {
            if (MISSION_MOVES !in features) return refused("unknown_method")
            val (result, changed) =
                try {
                    moves.respond(call.method, params, entries) ?: return refused("not_found")
                } catch (e: ScriptedLibrary.Refused) {
                    return Reply.Failure(call.id, ReplyError(e.code, e.message.orEmpty()))
                }
            changed.forEach { change(it) }
            return ok(result)
        }
        if (call.method.startsWith("missions.")) {
            val (result, changed) =
                try {
                    missions.respond(call.method, params, MISSION_NAMES in features)
                        ?: return refused("not_found")
                } catch (e: ScriptedLibrary.Refused) {
                    return Reply.Failure(call.id, ReplyError(e.code, e.message.orEmpty()))
                }
            if (changed != null) change(changed)
            return ok(result)
        }
        if (call.method == "media.read")
            missions.media(params)?.let {
                return ok(it)
            }
        when (call.method) {
            "ping" -> return ok()
            "dictation.subscribe" -> return ok(dictation.state)
            "dictation.begin" -> return ok(dictation.begin)
            "dictation.audio",
            "dictation.skipCleanUp",
            "dictation.finish",
            "dictation.cancel",
            "dictation.download",
            "dictation.cancelDownload" -> return ok()
            "notifications.subscribe" ->
                return ok(
                    buildJsonObject {
                        put("epoch", epoch)
                        put("notifications", JsonArray(standing.toList()))
                    }
                )
            "sessions.archived" -> return ok(archived(params))
            "sessions.search" -> return ok(places(params))
            "sessions.unsent" -> return ok()
            "sessions.previewArchive" -> return ok(buildJsonObject { put("count", 0) })
            "sessions.get" -> {
                val ids = params.getValue("sessions").jsonArray
                fun entry(id: JsonElement) = entries[EntityKey("session", id.jsonPrimitive.content)]
                return ok(
                    buildJsonObject {
                        put("epoch", epoch)
                        put("sessions", JsonArray(ids.mapNotNull { entry(it)?.let(::current) }))
                        put("missing", JsonArray(ids.filter { entry(it) == null }))
                    }
                )
            }
            "titleApi.check" ->
                return ok(
                    buildJsonObject {
                        put("models", JsonArray(titleModels.map { JsonPrimitive(it) }))
                    }
                )
            "titleApi.setKey",
            "titleApi.removeKey" -> {
                titleKeySet = call.method == "titleApi.setKey"
                return ok()
            }
            "titleApi.state" -> {
                val settings = entries[EntityKey("settings", "machine")]?.get("data") as? JsonObject
                val api = settings?.get("titleApi") as? JsonObject
                return ok(
                    buildJsonObject {
                        put("keySet", titleKeySet)
                        put(
                            "canWriteTitles",
                            api != null && (titleKeySet || api["kind"] == JsonPrimitive("openai")),
                        )
                    }
                )
            }
            "settings.checkWindowsShells" -> return ok()
            "settings.update" -> {
                val key = EntityKey("settings", "machine")
                val stored = entries[key] ?: return ok()
                val data = stored.getValue("data").jsonObject
                if ("titleApi" in params) {
                    val before = data["titleApi"] as? JsonObject
                    val after = params["titleApi"] as? JsonObject
                    if (
                        after == null ||
                            before?.get("kind") != after["kind"] ||
                            before?.get("address") != after["address"]
                    )
                        titleKeySet = false
                }
                val chosen = params - "scope" - "changed"
                val changed = params["changed"] as? JsonObject
                val own = data["onlyHere"]?.jsonArray?.toSet()
                val names = chosen.keys.map(::JsonPrimitive).toSet()
                val onlyHere =
                    when (params["scope"]) {
                        JsonPrimitive("here") -> own.orEmpty() + names
                        JsonPrimitive("everywhere") -> own.orEmpty() - names
                        else -> own
                    }
                change(
                    stored.updated {
                        put(
                            "data",
                            data.updated {
                                chosen.forEach { (name, value) ->
                                    put(name, merged(name, data[name], value, changed?.get(name)))
                                }
                                if (onlyHere != null) put("onlyHere", JsonArray(onlyHere.toList()))
                            },
                        )
                    }
                )
                return ok()
            }
            "settings.follow" -> {
                val key = EntityKey("settings", "machine")
                val stored = entries[key] ?: return refused("unknown_method")
                val names = params.getValue("names").jsonArray.toSet()
                change(
                    stored.updated {
                        put(
                            "data",
                            stored.getValue("data").jsonObject.updated {
                                for (name in names.map { it.jsonPrimitive.content }) {
                                    sharedValues[name]?.let { put(name, it) }
                                }
                                val own = stored.getValue("data").jsonObject["onlyHere"]
                                put(
                                    "onlyHere",
                                    JsonArray(own?.jsonArray.orEmpty().filter { it !in names }),
                                )
                            },
                        )
                    }
                )
                return ok()
            }
            "savedSettings.subscribe" -> return ok(savedSettings.all())
            "savedSettings.put" -> return ok(savedSettings.put(params))
            "directory.subscribe" ->
                return ok(
                    buildJsonObject {
                        put("epoch", epoch)
                        put("seq", directorySeq)
                        put("reset", true)
                        put(
                            "entities",
                            JsonArray(
                                entries.values.filter {
                                    it.string("kind") != "session" ||
                                        data(it.string("id"))["archivedAt"].let { at ->
                                            at == null || at == JsonNull
                                        }
                                }
                            ),
                        )
                    }
                )
            "attachments.upload" -> {
                val key = "upload-${params.number("transfer")}"
                val file = buildJsonObject {
                    put("id", key)
                    put("kind", if (uploadMediaType == null) "file" else "image")
                    put("name", uploadName ?: params.string("name"))
                    put("size", uploadSize ?: params.number("size"))
                    put("mediaType", uploadMediaType)
                }
                pendingFiles[key] = file
                return ok(buildJsonObject { put("attachment", file) })
            }
            "folders.list" ->
                return folders[params["path"]?.jsonPrimitive?.content]?.let { ok(it) }
                    ?: refused("not_found")
            "projects.add",
            "projects.create",
            "projects.rename",
            "projects.setArchived",
            "projects.setApart",
            "projects.setTrust" -> {
                val entity =
                    if (call.method == "projects.create" && "session" in params) {
                        val id = data(params.string("session")).string("project")
                        val name = params.string("name")
                        val parent = params["parent"]?.jsonPrimitive?.content ?: "/home/projects"
                        project(id, name, "${parent.trimEnd('/')}/$name")
                    } else if (call.method == "projects.add" || call.method == "projects.create") {
                        val path =
                            params["path"]?.jsonPrimitive?.content
                                ?: "/home/projects/${params.string("name")}"
                        project(
                            "added-${directorySeq+1}".also { added = it },
                            path.substringAfterLast('/').ifEmpty { "/" },
                            path,
                        )
                    } else {
                        val key =
                            EntityKey(
                                "project",
                                params.string(if ("id" in params) "id" else "project"),
                            )
                        val old = entries[key] ?: return refused("not_found")
                        val field =
                            when (call.method) {
                                "projects.rename" -> "name"
                                "projects.setArchived" -> "archived"
                                "projects.setApart" -> "apart"
                                else -> "trust"
                            }
                        old.updated {
                            val data = old.getValue("data").jsonObject
                            val value = params.getValue(field)
                            put(
                                "data",
                                JsonObject(
                                    if (value == JsonPrimitive(false)) data - field
                                    else data + (field to value)
                                ),
                            )
                        }
                    }
                if (publishProjects) change(entity)
                if (call.method in setOf("projects.setTrust", "projects.setApart")) return ok()
                return ok(
                    buildJsonObject {
                        put(
                            "project",
                            entity.getValue("data").jsonObject.updated {
                                put("id", entity.string("id"))
                            },
                        )
                        noCommit
                            ?.takeIf { call.method == "projects.create" }
                            ?.let { put("noCommit", it) }
                    }
                )
            }
            "projects.setChoices" -> {
                val old =
                    entries[EntityKey("project", params.string("project"))]
                        ?: return refused("not_found")
                val chosen = (params - "project" - "agentOverride").toMutableMap()
                params["agentOverride"]?.jsonObject?.let { change ->
                    val before = old.getValue("data").jsonObject["agentOverrides"]?.jsonObject
                    val agent = change.string("agent")
                    val enabled = change.getValue("enabled")
                    val others = before.orEmpty() - agent
                    val next = if (enabled == JsonNull) others else others + (agent to enabled)
                    chosen["agentOverrides"] = if (next.isEmpty()) JsonNull else JsonObject(next)
                }
                change(
                    old.updated {
                        val replaced =
                            if ("icon" in chosen) chosen.keys + "folderMark" else chosen.keys
                        val data = old.getValue("data").jsonObject - replaced
                        put("data", JsonObject(data + chosen.filterValues { it != JsonNull }))
                    }
                )
                return ok()
            }
            "projects.removal" -> {
                val id = params.string("id")
                val project = entries[EntityKey("project", id)] ?: return refused("not_found")
                val sessions = sessionsIn(id)
                return ok(
                    buildJsonObject {
                        put("sessions", sessions.size)
                        put("running", sessions.count { active(it.getValue("data").jsonObject) })
                        put("terminals", removalTerminals)
                        put("automations", 0)
                        put(
                            "variables",
                            project.getValue("data").jsonObject["env"]?.jsonArray?.size ?: 0,
                        )
                        put("worktrees", 0)
                        kept()
                    }
                )
            }
            "projects.remove" -> {
                val key = EntityKey("project", params.string("id"))
                if (key in entries) {
                    for (session in sessionsIn(key.id)) deleteSession(session.string("id"))
                    change(
                        buildJsonObject {
                            put("kind", "project")
                            put("id", key.id)
                            putJsonObject("data") { put("removed", true) }
                        }
                    )
                    entries.remove(key)
                }
                return ok(buildJsonObject { kept() })
            }
            "projects.retiredSecrets" ->
                return ok(
                    buildJsonObject {
                        putJsonArray("entries") {
                            for ((id, name) in retiredNames) addJsonObject {
                                put("id", id)
                                put("name", name)
                            }
                        }
                    }
                )
            "projects.restoreSecret",
            "projects.setSecret" -> {
                val old =
                    entries[EntityKey("project", params.string("project"))]
                        ?: return refused("not_found")
                val data = old.getValue("data").jsonObject
                val restore = params["id"]?.jsonPrimitive?.content
                val name =
                    if (restore == null) params.string("name")
                    else retiredNames.remove(restore) ?: return refused("not_found")
                val removing = params["value"] == JsonNull
                if (removing) retiredNames[java.util.UUID.randomUUID().toString()] = name
                val kept =
                    data["env"]?.jsonArray.orEmpty().filter {
                        it.jsonObject.string("name") != name
                    }
                val listed = buildJsonObject {
                    put("name", name)
                    put("secret", true)
                }
                change(
                    old.updated {
                        put(
                            "data",
                            data.updated {
                                put("env", JsonArray(if (removing) kept else kept + listed))
                            },
                        )
                    }
                )
                return ok()
            }
            "agents.setupRuns" -> return ok(buildJsonObject { put("runs", JsonArray(setupRuns)) })
            "agents.setupProviders" ->
                return ok(buildJsonObject { put("providers", JsonArray(setupProviders)) })
            "agents.setupStart" ->
                return setupStart?.let { run -> ok(buildJsonObject { put("run", run) }) }
                    ?: refused("unsupported")
            "agents.setupInput",
            "agents.setupStop" -> return ok()
            "agents.list" ->
                return ok(
                    named(
                        agents,
                        entries[EntityKey("settings", "machine")]
                            ?.get("data")
                            ?.jsonObject
                            ?.get("agentDetails") as? JsonObject,
                    )
                )
            "files.list",
            "files.read",
            "files.search" -> {
                val target = params.getValue("target").jsonObject.string("session")
                if (EntityKey("session", target) !in entries) return refused("not_found")
                return when (call.method) {
                    "files.list" -> ok(files.list(params))
                    "files.read" -> ok(files.read(params))
                    else -> ok(files.search(params))
                }
            }
            "usage.report" ->
                return if (usage.supported) ok(usage.report(params)) else refused("unknown_method")
            "usage.spendReset" ->
                return ok(
                    usage.limits
                        .getValue("agents")
                        .jsonArray
                        .first {
                            it.jsonObject.string("agent") == params.string("agent")
                        }
                        .jsonObject
                )
            "usage.limits" ->
                return if (usage.supported) ok(usage.limits) else refused("unknown_method")
            "usage.sources" ->
                return if (USAGE_CHOICE in features) ok(usage.sources())
                else refused("unknown_method")
            "git.status",
            "git.diff" -> {
                val target = params.getValue("target").jsonObject.string("session")
                if (EntityKey("session", target) !in entries) return refused("not_found")
                if (call.method == "git.status")
                    return ok(
                        files.status
                            ?: buildJsonObject {
                                put("folder", "/work/app")
                                put("repository", JsonNull)
                            }
                    )
                val key = "${params.string("side")}:${params.string("path")}"
                return ok(files.diffs[key] ?: return refused("not_found"))
            }
            "git.turnChanges" -> return ok(files.turns(params))
            "git.turnDiff" -> return ok(files.turnDiff(params))
            "git.commits" -> return ok(files.commits(params))
            "git.baseFiles" -> return ok(files.branchChanges())
            "git.stage",
            "git.unstage",
            "git.commit",
            "git.fetch",
            "git.pull",
            "git.push",
            "git.switchBranch",
            "git.createBranch",
            "git.putOnGitHub",
            "git.startBranch" -> return ok(files.write(call.method))
            "git.writeMessage" ->
                return ok(
                    buildJsonObject {
                        put("message", files.commitText)
                        files.commitBody?.let { put("body", it) }
                        put("generated", files.commitText.isNotEmpty())
                    }
                )
            "skills.list" -> return ok(skills)
            "skills.read" -> {
                val text = skillTexts[params.string("name")] ?: return refused("not_found")
                return ok(buildJsonObject { put("text", text) })
            }
            "files.find" -> {
                val (kind, value) = params.getValue("target").jsonObject.entries.single()
                if (EntityKey(kind, value.jsonPrimitive.content) !in entries)
                    return refused("not_found")
                return ok(foundFiles)
            }
            "files.locate" ->
                return ok(
                    buildJsonObject {
                        putJsonArray("paths") {
                            for (name in params.getValue("names").jsonArray) add(
                                JsonPrimitive(locatedFiles[name.jsonPrimitive.content])
                            )
                        }
                    }
                )
            "favorites.add",
            "favorites.remove" -> {
                val key = EntityKey("favorites", "machine")
                val listed =
                    entries[key]?.getValue("data")?.jsonObject?.get("models")?.jsonArray
                        ?: return refused("unknown_method")
                val same = { row: JsonElement ->
                    row.jsonObject["agent"] == params["agent"] &&
                        row.jsonObject["model"] == params["model"]
                }
                val next =
                    if (call.method == "favorites.remove") listed.filterNot(same)
                    else if (listed.any(same)) listed
                    else if (listed.size >= favoriteLimit) return refused("limit_reached")
                    else listed + params
                if (next != listed)
                    change(
                        entries.getValue(key).updated {
                            put("data", buildJsonObject { put("models", JsonArray(next)) })
                        }
                    )
                return ok()
            }
            "worktrees.bases" -> {
                val project = params.string("project")
                if (EntityKey("project", project) !in entries) return refused("not_found")
                return bases[project]?.let { ok(it) } ?: refused("not_a_repository")
            }
            "sessions.worktree" -> {
                val folder =
                    worktreeFolders[params.string("session")] ?: return refused("not_found")
                return ok(buildJsonObject { put("sessionFolder", folder) })
            }
            "images.read" -> {
                val source = params.getValue("source").jsonObject
                val name =
                    source["attachment"]
                        ?: source["address"]
                        ?: source["path"]
                        ?: source.getValue("item")
                val key = name.jsonPrimitive.content
                val end =
                    (source["end"] ?: source["picture"])
                        ?.jsonPrimitive
                        ?.content
                        ?.let { ":$it" }
                        .orEmpty()
                val image = images[key + end] ?: return refused("not_found")
                val offset =
                    params["after"]?.jsonObject?.getValue("offset")?.jsonPrimitive?.int ?: 0
                val next = minOf(image.size, offset + imagePage)
                return ok(
                    buildJsonObject {
                        put("mediaType", if (key.endsWith(".svg")) "image/svg+xml" else "image/png")
                        put("version", "v${image.contentHashCode()}")
                        put("size", image.size)
                        put(
                            "data",
                            Base64.getEncoder().encodeToString(image.copyOfRange(offset, next)),
                        )
                        if (next == image.size) put("next", JsonNull) else put("next", next)
                    }
                )
            }
            "projects.icon" -> {
                val icon = icons[params.string("project")]
                return ok(
                    buildJsonObject {
                        if (icon == null) put("icon", JsonNull)
                        else
                            putJsonObject("icon") {
                                put("version", icon.first)
                                put("type", icon.second)
                                if (params["version"]?.jsonPrimitive?.content != icon.first)
                                    put("data", icon.third)
                            }
                    }
                )
            }
            "agents.models" ->
                return models[params.string("agent")]?.let { ok(it) } ?: refused("unsupported")
            "sessions.start" -> {
                val wanted = params.string("project")
                val project =
                    if (wanted == NO_FOLDER && NO_FOLDER in features) {
                        val key = "private-${directorySeq + 1}"
                        val folder = project(key, "Without a folder", "/data/$key")
                        change(
                            folder.updated {
                                put(
                                    "data",
                                    folder.getValue("data").jsonObject.updated {
                                        put("withoutFolder", true)
                                    },
                                )
                            }
                        )
                        key
                    } else wanted
                if (EntityKey("project", project) !in entries) return refused("not_found")
                val agent = params.string("agent")
                if (
                    agents.getValue("agents").jsonArray.none { it.jsonObject.string("id") == agent }
                )
                    return refused("unknown_agent")
                val new =
                    session(
                        "s-${directorySeq+1}",
                        project,
                        agent,
                        params["mode"]?.jsonPrimitive?.content ?: "ask",
                    )
                val started = new.updated {
                    put(
                        "data",
                        new.getValue("data").jsonObject.updated {
                            params["model"]?.let { put("model", it) }
                            params["thinkingLevel"]?.let { put("thinkingLevel", it) }
                            params["fast"]?.let { put("fast", it) }
                        },
                    )
                }
                change(started)
                return ok(buildJsonObject { put("session", JsonObject(started - "seq" - "kind")) })
            }
            "timeline.unsubscribe" -> {
                subscriptions.remove(id)
                return ok()
            }
        }
        if (
            id == null ||
                EntityKey("session", id) !in entries &&
                    !(call.method == "timeline.fetch" && sideChats[id] != null)
        )
            return refused("not_found")
        when (call.method) {
            "sessions.goBack",
            "sessions.undoGoBack" ->
                return goBack(call, id, params)?.let(::ok) ?: refused("not_found")
            "sessions.copy" -> {
                val copy = "copy-${directorySeq + 1}"
                val source = entries.getValue(EntityKey("session", id))
                change(source.updated { put("id", copy) })
                return ok(buildJsonObject { put("session", copy) })
            }
            "sessions.privateFiles" ->
                return ok(
                    buildJsonObject {
                        deletedWorktree?.let {
                            put("worktree", it)
                            return@buildJsonObject
                        }
                        put(
                            "folder",
                            buildJsonObject {
                                put("path", "/private/work")
                                put("bytes", 123)
                                put("shared", false)
                            },
                        )
                    }
                )
            "sessions.delete" -> {
                deleteSession(id)
                countArchives(id)
                return ok(
                    buildJsonObject {
                        keptWorktree?.let { put("keptWorktree", it) }
                        if (
                            "delete-session-files" in features &&
                                "deleteFiles" !in params &&
                                deletedWorktree == null
                        )
                            put("keptPath", "/private/work")
                    }
                )
            }
            "sessions.archive" -> {
                val value = params.getValue("archived").jsonPrimitive.boolean
                if (value == isArchived(id)) return ok()
                if (value && (active(data(id)) || held(data(id)))) return refused("session_busy")
                if (!value && full()) return refused("too_many_sessions")
                archive(id, value)
            }
            "sessions.rename" -> {
                if (params["title"] != data(id)["title"]) {
                    update(id) { put("title", params.getValue("title")) }
                    nameThread(id, params.getValue("title"))
                }
            }
            "sessions.keep" ->
                update(id) { put("kept", params.getValue("kept").jsonPrimitive.boolean) }
            "sessions.setAutoArchive" ->
                update(id) { put("neverAutoArchive", params.getValue("neverAutoArchive")) }
            "sessions.pin",
            "sessions.snooze" -> {
                if (data(id)["archivedAt"]?.let { it != JsonNull } == true)
                    return refused("session_archived")
                if (call.method == "sessions.snooze")
                    update(id) { put("snoozedUntil", params.getValue("until")) }
                else
                    update(id) {
                        put(
                            "pinnedAt",
                            if (params.getValue("pinned").jsonPrimitive.boolean)
                                params["restore"]?.jsonPrimitive?.long ?: (directorySeq + 1)
                            else null,
                        )
                    }
            }
            "sessions.goOn" ->
                update(id) {
                    putJsonObject("limitWait") {
                        put(
                            "resetsAt",
                            data(id)["limitWait"]?.jsonObject?.get("resetsAt") ?: JsonNull,
                        )
                        put(
                            "action",
                            if (params.getValue("on").jsonPrimitive.boolean) "continue" else "none",
                        )
                    }
                }
            "sessions.markUnread" -> {
                manualUnread.add(id)
                update(id) { put("unread", true) }
            }
            "sessions.markRead" -> {
                val through = params["seq"]?.jsonPrimitive?.long
                if (
                    through == null || (id !in manualUnread && through >= (unreadAt[id] ?: seq(id)))
                ) {
                    manualUnread.remove(id)
                    unreadAt.remove(id)
                    if (data(id)["unread"] == JsonPrimitive(true))
                        update(id) { put("unread", false) }
                }
            }
            "sessions.commands" -> return ok(commands)
            "pages.list" -> return ok(buildJsonObject { put("pages", JsonArray(records(id))) })
            "pages.read" -> {
                val key = nextPageRead ?: params.string("page")
                nextPageRead = null
                val record =
                    records(id).find { it.string("id") == key } ?: return refused("not_found")
                if (record.getValue("removed").jsonPrimitive.boolean) return refused("page_removed")
                val kept = versions.getValue(id to key)
                val version = params["version"]?.jsonPrimitive?.long ?: kept.keys.last()
                val (title, html) = kept[version] ?: return refused("not_found")
                return ok(
                    buildJsonObject {
                        put("page", JsonObject(record + ("title" to JsonPrimitive(title))))
                        put("html", html)
                    }
                )
            }
            "pages.restore" -> {
                val key = params.string("page")
                val (title, html) =
                    versions[id to key]?.get(params.number("version"))
                        ?: return refused("not_found")
                showPage(id, key, title, html)
                return ok(
                    buildJsonObject {
                        put("page", records(id).single { it.string("id") == key })
                    }
                )
            }
            "timeline.find" -> {
                val before = params["before"]?.jsonPrimitive?.long
                val query = params.string("query")
                val rows = items(id).values.filter { before == null || it.number("seq") < before }
                val part = SessionMethods.fetch.result(page(rows.sortedBy { it.number("seq") }))
                return ok(
                    buildJsonObject {
                        if (part.older) put("before", part.items.first().seq)
                        putJsonArray("matches") {
                            for (item in part.items) {
                                val visual = item.content as? ItemContent.Page
                                val count =
                                    if (visual == null)
                                        timelineWords(item).sumOf { occurrences(it, query).count() }
                                    else {
                                        val html =
                                            versions[id to visual.page]
                                                ?.values
                                                ?.lastOrNull()
                                                ?.second
                                                .orEmpty()
                                        if (
                                            !visual.removed &&
                                                (visual.title.contains(query, true) ||
                                                    html
                                                        .replace(Regex("<[^>]*>"), "")
                                                        .contains(query, true))
                                        )
                                            1
                                        else 0
                                    }
                                if (count > 0)
                                    addJsonObject {
                                        put("item", item.id)
                                        put("seq", item.seq)
                                        put("rev", item.rev)
                                        put("count", count)
                                    }
                            }
                        }
                    }
                )
            }
            "timeline.fetch" -> {
                val before = params["before"]?.jsonPrimitive?.long
                return ok(
                    page(
                        items(id)
                            .values
                            .filter { before == null || it.number("seq") < before }
                            .sortedBy { it.number("seq") }
                    )
                )
            }
            "timeline.subscribe" -> return ok(subscription(id, params["cursor"]?.jsonObject))
            "sessions.setModel" ->
                update(id) {
                    put("model", params.getValue("model"))
                    put("thinkingLevel", params.getValue("thinkingLevel"))
                    params["fast"]?.let { put("fast", it) }
                    params["ultracode"]?.let { put("ultracode", it) }
                }
            "sessions.restartAgent" -> if (id in running) return refused("session_busy")
            "sessions.switchAgent" -> {
                if (id in running) return refused("session_busy")
                update(id) {
                    put("agent", params.string("agent"))
                    put("model", JsonNull)
                    put("thinkingLevel", JsonNull)
                }
            }
            "sessions.compact" -> {
                if (!running.add(id)) return refused("session_busy")
                state(id, "working")
            }
            "sessions.setMode" -> update(id) { put("mode", params.string("mode")) }
            "sessions.stop" -> if (id in running) end(id, "stopped")
            "sessions.stopSubagent" -> {
                val item =
                    items(id)[params.string("item")]?.takeIf {
                        it.string("kind") == "subagent"
                    } ?: return refused("not_found")
                if (item.string("status") != "running") return refused("invalid_params")
                revise(id, item) { put("status", "stopped") }
            }
            "sessions.queue" ->
                return ok(
                    buildJsonObject {
                        put("entries", JsonArray(queues[id].orEmpty()))
                    }
                )
            "sessions.unqueue" -> {
                val rows = queues[id].orEmpty()
                val row = rows.find { it["id"] == params["entry"] } ?: return refused("not_found")
                if (row.string("kind") != "follow-up") return refused("already_sent")
                row["attachments"]?.jsonArray?.forEach {
                    pendingFiles[it.jsonObject.string("id")] = it.jsonObject
                }
                unqueued[row.string("id")] = row to rows.drop(rows.indexOf(row) + 1)
                setQueue(id, rows - row)
            }
            "sessions.moveQueued" -> {
                val rows = queues[id].orEmpty()
                val row = rows.find { it["id"] == params["entry"] } ?: return refused("not_found")
                val others = rows - row
                val at =
                    if (params["before"] == JsonNull) others.size
                    else others.indexOfFirst { it["id"] == params["before"] }
                if (at == -1) return refused("not_found")
                setQueue(id, others.take(at) + row + others.drop(at))
            }
            "sessions.restoreQueued" -> {
                val (row, after) =
                    unqueued.remove(params.string("entry")) ?: return refused("not_found")
                val rows = queues[id].orEmpty()
                val later = after.map { it["id"] }
                val at = rows.indexOfFirst { it["id"] in later }.takeIf { it >= 0 } ?: rows.size
                setQueue(id, rows.take(at) + row + rows.drop(at))
            }
            "sessions.sendQueued" -> {
                val rows = queues[id].orEmpty()
                val row = rows.find { it["id"] == params["entry"] } ?: return refused("not_found")
                if (id in running) {
                    val steer = row.updated { put("kind", "steer") }
                    setQueue(id, rows.map { if (it === row) steer else it })
                } else {
                    running.add(id)
                    setQueue(id, rows - row)
                    append(id, "user") { put("text", row.string("text")) }
                    update(id) { put("state", "working") }
                }
            }
            "sessions.editQueued" -> {
                val rows = queues[id].orEmpty()
                val row = rows.find { it["id"] == params["entry"] } ?: return refused("not_found")
                if (row.string("kind") != "follow-up") return refused("already_sent")
                val own =
                    row["attachments"]?.jsonArray.orEmpty().associate {
                        it.jsonObject.string("id") to it.jsonObject
                    }
                val files =
                    params["attachments"]?.jsonArray.orEmpty().map {
                        val file = it.jsonPrimitive.content
                        own[file] ?: pendingFiles[file] ?: return refused("not_found")
                    }
                val changed =
                    JsonObject(
                        row - "attachments" +
                            buildJsonObject {
                                put("text", params.getValue("text"))
                                if (files.isNotEmpty()) put("attachments", JsonArray(files))
                            }
                    )
                setQueue(id, rows.map { if (it === row) changed else it })
            }
            "sessions.sendWithSecrets",
            "sessions.send" -> {
                val key = params["key"]?.jsonPrimitive?.content?.takeIf { MESSAGE_KEYS in features }
                if (key != null && key in taken) return ok()
                val restore = isArchived(id)
                if (restore && full()) return refused("too_many_sessions")
                val ids =
                    params["attachments"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }
                val sentFiles =
                    if (params["again"] != JsonPrimitive(true)) emptyMap()
                    else
                        items(id)
                            .values
                            .flatMap { it["attachments"]?.jsonArray.orEmpty() }
                            .associate { it.jsonObject.string("id") to it.jsonObject }
                val files = ids.map {
                    pendingFiles[it] ?: sentFiles[it] ?: return refused("not_found")
                }
                fun JsonObjectBuilder.message() {
                    put("text", params.string("text"))
                    if (files.isNotEmpty()) put("attachments", JsonArray(files))
                }
                params["replaces"]?.let {
                    if (!cut(id, it.jsonPrimitive.content)) return refused("not_found")
                    running.remove(id)
                }
                if (!running.add(id)) {
                    val delivery = params["delivery"]?.jsonPrimitive?.content
                    if (delivery != "queue" && delivery != "steer") return refused("session_busy")
                    if (
                        delivery == "steer" &&
                            agents.getValue("agents").jsonArray.none {
                                it.jsonObject["id"] == data(id)["agent"] &&
                                    it.jsonObject["capabilities"]?.jsonObject?.get("steer") ==
                                        JsonPrimitive(true)
                            }
                    )
                        return refused("unsupported")
                    val row = buildJsonObject {
                        put("kind", if (delivery == "steer") "steer" else "follow-up")
                        put("id", key ?: "entry-${directorySeq+1}")
                        put("at", directorySeq)
                        message()
                    }
                    ids.forEach { pendingFiles.remove(it) }
                    key?.let(taken::add)
                    if (
                        data(id)["unread"] == JsonPrimitive(true) ||
                            data(id)["snoozedUntil"]?.let { it != JsonNull } == true
                    )
                        update(id) { sent(id) }
                    setQueue(id, queues[id].orEmpty() + row)
                    return ok()
                }
                ids.forEach { pendingFiles.remove(it) }
                key?.let(taken::add)
                left.remove(id)
                append(id, "user", key) { message() }
                update(id) {
                    sent(id)
                    put("wentBack", JsonNull)
                    if (restore) put("archivedAt", JsonNull)
                    put("state", "working")
                    put("request", JsonNull)
                    put(
                        "lastActivity",
                        maxOf(data(id).number("lastActivity") + 1, directorySeq + 1),
                    )
                }
                if (restore) countArchives()
                scripts.removeFirstOrNull()?.let { play(id, it) }
            }
            "sessions.answer" -> {
                val row =
                    items(id).values.find { it["request"] == params["request"] }
                        ?: return refused("not_found")
                if (row.string("outcome") != "open") return refused("request_closed")
                val answer = params.getValue("answer").jsonObject
                if (answer["kind"] != row.getValue("details").jsonObject["kind"])
                    return refused("invalid_params")
                answer(id, row, answer)
            }
            else -> return refused("unknown_method")
        }
        return ok()
    }

    suspend fun change(entity: JsonObject) {
        val previous = directorySeq++
        val next = entity.updated { put("seq", directorySeq) }
        entries[EntityKey(entity.string("kind"), entity.string("id"))] = next
        emit(
            Event(
                "directory.changed",
                buildJsonObject {
                    put("epoch", epoch)
                    put("previous", previous)
                    put("seq", directorySeq)
                    put("entities", JsonArray(listOf(next)))
                },
            )
        )
    }

    /** Resolves the listed thread [id] as the server does, or opens it again. */
    suspend fun resolveThread(id: String, resolved: Boolean) {
        val thread = entries[EntityKey("mission-thread", id)] ?: return
        val own =
            thread
                .getValue("data")
                .jsonObject["session"]
                ?.jsonPrimitive
                ?.takeIf { it != JsonNull }
                ?.content
        val works = own != null && data(own).string("state") == "working"
        change(
            thread.updated {
                put(
                    "data",
                    thread.getValue("data").jsonObject.updated {
                        put(
                            "state",
                            if (resolved) "resolved" else if (works) "working" else "idle",
                        )
                        put("resolvedAt", if (resolved) directorySeq + 1 else null)
                        put("resolvedBy", if (resolved) "user" else null)
                    },
                )
            }
        )
    }

    /** Gives the listed thread of the session [own] its new name too. */
    private suspend fun nameThread(own: String, title: JsonElement) {
        if (MISSION_THREAD_NAMES !in features) return
        val thread =
            entries.values.find {
                it.string("kind") == "mission-thread" &&
                    it.getValue("data").jsonObject["session"] == JsonPrimitive(own)
            } ?: return
        change(
            thread.updated {
                put("data", thread.getValue("data").jsonObject.updated { put("title", title) })
            }
        )
    }

    private suspend fun update(id: String, block: JsonObjectBuilder.() -> Unit) {
        change(
            entries.getValue(EntityKey("session", id)).updated {
                put("data", data(id).updated(block))
            }
        )
    }

    private fun JsonObjectBuilder.sent(id: String) {
        manualUnread.remove(id)
        unreadAt.remove(id)
        put("unread", false)
        put("snoozedUntil", JsonNull)
    }

    private fun full() =
        entries.values.count { it.string("kind") == "session" && it.at() == null } >= sessionLimit

    private fun isArchived(id: String) = entries.getValue(EntityKey("session", id)).at() != null

    private suspend fun countArchives(deleted: String? = null) {
        change(
            buildJsonObject {
                put("kind", "machine")
                put("id", "m")
                putJsonObject("data") {
                    put("name", "Fake")
                    if (deleted != null) put("deletedSession", deleted)
                    put("archivedSessions", entries.values.count { it.at() != null })
                }
            }
        )
    }

    /** The open terminals `projects.removal` counts. */
    var removalTerminals = 0

    /** The worktrees `projects.removal` and `projects.remove` keep, as folder and branch. */
    var keptWorktrees = emptyList<Pair<String, String>>()

    private fun deleteSession(id: String) {
        entries.remove(EntityKey("session", id))
        history.remove(id)
    }

    private fun sessionsIn(project: String) =
        entries.values.filter {
            it.string("kind") == "session" &&
                it.getValue("data").jsonObject.string("project") == project
        }

    private fun JsonObjectBuilder.kept() =
        putJsonObject("kept") {
            put("count", keptWorktrees.size)
            putJsonArray("listed") {
                for ((folder, branch) in keptWorktrees) addJsonObject {
                    put("folder", folder)
                    put("branch", branch)
                }
            }
        }

    suspend fun removeProject(id: String) {
        entries.remove(EntityKey("project", id))
        directory.subscribe(null)
    }

    suspend fun removeSession(id: String) {
        entries.remove(EntityKey("session", id))
        directory.subscribe(null)
    }

    private val pins = mutableMapOf<String, JsonElement>()

    suspend fun archive(id: String, value: Boolean = true) {
        if (value) data(id)["pinnedAt"]?.let { pins[id] = it }
        val pin = pins.takeIf { !value }?.remove(id) ?: JsonNull
        update(id) {
            put("archivedAt", if (value) directorySeq + 1 else null)
            put("pinnedAt", pin)
            put("snoozedUntil", JsonNull)
        }
        countArchives()
    }

    private suspend fun state(id: String, state: String, request: JsonElement = JsonNull) =
        update(id) {
            val finished = state != "working" && state != "needs-you"
            if (finished || state == "needs-you" && data(id).string("state") != state) {
                unreadAt[id] = seq(id)
                put("unread", true)
            }
            if (finished) running.remove(id)
            put("state", if (finished && held(data(id))) "working" else state)
            put("request", request)
        }

    suspend fun publish(id: String, vararg rows: JsonObject) {
        val previous = seq(id)
        for (row in rows) items(id)[row.string("id")] = row
        if (id in subscriptions)
            emit(
                Event(
                    "timeline.changed",
                    buildJsonObject {
                        put("session", id)
                        put("epoch", epoch)
                        put("previous", if (rows.isEmpty()) seq(id) - 1 else previous)
                        put("seq", seq(id))
                        put("items", JsonArray(rows.toList()))
                    },
                )
            )
    }

    private suspend fun append(
        id: String,
        kind: String,
        key: String? = null,
        block: JsonObjectBuilder.() -> Unit,
    ): JsonObject {
        val seq = seq(id) + 1
        val row = buildJsonObject {
            put("id", key ?: "item-$seq")
            put("time", seq)
            put("seq", seq)
            put("rev", seq)
            put("kind", kind)
            block()
        }
        publish(id, row)
        return row
    }

    private suspend fun revise(id: String, row: JsonObject, block: JsonObjectBuilder.() -> Unit) {
        publish(
            id,
            row.updated {
                put("rev", seq(id) + 1)
                block()
            },
        )
    }

    /** The agent writes [text] in a turn that goes on. */
    suspend fun write(id: String, text: String) {
        append(id, "agent") {
            put("author", "Fake agent")
            put("model", JsonNull)
            put("text", text)
            put("streaming", false)
        }
    }

    suspend fun play(id: String, turn: Turn) {
        running.add(id)
        when (turn) {
            Turn.REPLY -> {
                val row =
                    append(id, "agent") {
                        put("author", "Fake agent")
                        put("model", JsonNull)
                        put("text", "Hello")
                        put("streaming", true)
                    }
                revise(id, row) {
                    put("text", "Hello world")
                    put("streaming", false)
                }
                state(id, "done")
            }
            Turn.TOOL -> {
                val row =
                    append(id, "tool") {
                        put("status", "running")
                        put("duration", JsonNull)
                        putJsonObject("tool") {
                            put("kind", "read")
                            put("path", "README.md")
                            put("lines", JsonNull)
                        }
                    }
                revise(id, row) {
                    put("status", "done")
                    put("duration", 12)
                }
                state(id, "done")
            }
            Turn.FAILURE -> end(id, "failed")
            else -> ask(id, turn.name.lowercase())
        }
    }

    suspend fun askMcpKey(id: String) {
        running.add(id)
        ask(id, "secret", true)
    }

    private suspend fun ask(id: String, kind: String, mcp: Boolean = false) {
        val request = "r-${seq(id)+1}"
        append(id, "request") {
            put("request", request)
            put("outcome", "open")
            putJsonObject("details") {
                put("kind", kind)
                when (kind) {
                    "approval" -> {
                        put("title", "Run tests")
                        put("reason", JsonNull)
                        putJsonObject("subject") {
                            put("kind", "command")
                            put("command", "pnpm test")
                        }
                        putJsonArray("choices") {
                            for (label in listOf("Allow", "Deny")) addJsonObject {
                                put("id", label.lowercase())
                                put("label", label)
                                put("allows", label == "Allow")
                            }
                        }
                    }
                    "question" ->
                        putJsonArray("questions") {
                            addJsonObject {
                                put("text", "Which file?")
                                put("header", JsonNull)
                                put("multiple", false)
                                put("written", true)
                                putJsonArray("options") {}
                            }
                        }
                    "secret" -> {
                        put("label", if (mcp) "Key for notes" else "Registry token")
                        put(
                            "reason",
                            if (mcp) "The notes-reader program receives NOTES_KEY for this folder."
                            else "Read a package",
                        )
                        if (mcp)
                            putJsonObject("mcp") {
                                put("name", "notes")
                                put("scope", "project")
                                put("variable", "NOTES_KEY")
                            }
                    }
                    "trust" -> {
                        put("folder", "/demo")
                        put("why", JsonNull)
                    }
                }
            }
        }
        refreshRequests(id)
    }

    private fun openRequests(id: String) =
        items(id).values.filter {
            it["outcome"] == JsonPrimitive("open") && it.string("kind") == "request"
        }

    private suspend fun refreshRequests(id: String) {
        val first = openRequests(id).minByOrNull { it.number("seq") }
        if (first == null) state(id, "working")
        else
            state(
                id,
                "needs-you",
                buildJsonObject {
                    put("id", first.string("request"))
                    put("kind", first.getValue("details").jsonObject.string("kind"))
                    put("seq", first.number("seq"))
                    put("at", first.number("time"))
                },
            )
    }

    private suspend fun answer(id: String, row: JsonObject, answer: JsonObject) {
        val answered = setOf("label", "allows")
        val dismissed = answer["answers"] == JsonNull || answer["value"] == JsonNull
        revise(id, row) {
            put("outcome", if (dismissed) "dismissed" else "answered")
            when (answer.string("kind")) {
                "approval" -> {
                    val details = row.getValue("details").jsonObject
                    val choices =
                        details.getValue("choices").jsonArray +
                            listOfNotNull(details["folderChoice"])
                    val choice = choices.single {
                        it.jsonObject["id"] == answer["choice"]
                    }
                    put("choice", JsonObject(choice.jsonObject.filterKeys { it in answered }))
                    answer["instead"]?.let { put("instead", it) }
                }
                "question" -> if (!dismissed) put("answers", answer.getValue("answers"))
                "trust" -> put("trusted", answer.getValue("trusted"))
            }
        }
        if (answer.string("kind") == "trust") {
            val project = entries.getValue(EntityKey("project", data(id).string("project")))
            val trust =
                if (answer.getValue("trusted").jsonPrimitive.boolean) "trusted" else "untrusted"
            val related =
                entries.keys.filter {
                    it.kind == "session" && data(it.id)["project"] == data(id)["project"]
                }
            for (session in related) {
                val pending =
                    openRequests(session.id).filter {
                        it.getValue("details").jsonObject.string("kind") == "trust"
                    }
                for (other in pending) revise(session.id, other) {
                    put("outcome", "answered")
                    put("trusted", answer.getValue("trusted"))
                }
                if (pending.isNotEmpty() && session.id != id) refreshRequests(session.id)
            }
            change(
                project.updated {
                    put("data", project.getValue("data").jsonObject.updated { put("trust", trust) })
                }
            )
        }
        refreshRequests(id)
    }

    private suspend fun end(id: String, outcome: String) {
        openRequests(id).forEach { row -> revise(id, row) { put("outcome", "cancelled") } }
        append(id, "turn-end") {
            put("outcome", outcome)
            if (outcome == "failed") put("error", "The scripted turn failed.")
        }
        state(id, if (outcome == "failed") "error" else "stopped")
    }
}
