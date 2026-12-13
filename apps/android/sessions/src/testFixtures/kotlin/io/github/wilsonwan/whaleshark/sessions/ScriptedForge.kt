package io.github.wilsonwan.whaleshark.sessions

import io.github.wilsonwan.whaleshark.protocol.FORGE_FOOTER
import kotlinx.serialization.json.*

private val methods by lazy {
    val stream =
        checkNotNull(ScriptedForge::class.java.getResourceAsStream("/protocol-examples.json"))
    Json.parseToJsonElement(stream.bufferedReader().use { it.readText() })
        .jsonObject
        .getValue("methods")
        .jsonObject
}

class ScriptedForge {
    private val scripts = mutableMapOf<String, ArrayDeque<JsonObject>>()

    fun enqueue(method: String, vararg answers: JsonObject) {
        scripts.getOrPut(method) { ArrayDeque() }.addAll(answers)
    }

    fun example(method: String, index: Int = 0) =
        methods.getValue("forge.$method").jsonObject.getValue("result").jsonArray[index].jsonObject

    var logSize: Int? = null
    var rangeLimit = 2000
    var linked = listOf("s")
    var commentCount = 201
    var hostile = "A \u202Etitle"

    private val issues = mutableMapOf<Int, JsonObject>()
    private val runs = mutableMapOf<String, JsonObject>()
    private var next = 100

    private fun JsonObject.patch(block: JsonObjectBuilder.() -> Unit) =
        JsonObject(this + buildJsonObject(block))

    private fun write(method: String, p: JsonObject): JsonObject {
        fun text(key: String) = p.getValue(key).jsonPrimitive.content
        if (method == "rerunRun" || method == "cancelRun") {
            val id = text("run")
            val run =
                example("run").getValue("run").jsonObject.patch {
                    put("id", id)
                    put("canCancel", method == "rerunRun")
                    put("canRerun", false)
                    put("status", if (method == "rerunRun") "queued" else "completed")
                    put("result", if (method == "cancelRun") "cancelled" else null)
                }
            runs[id] = run
            return buildJsonObject { put("run", run) }
        }
        val number = if (method == "createIssue") next++ else text("number").toInt()
        val fields = buildJsonObject { put("number", number) }
        val old = answer("forge.issue", fields).getValue("issue").jsonObject
        fun names(key: String) =
            p.getValue(key).jsonArray.map {
                buildJsonObject {
                    if (key == "labels") {
                        put("name", it)
                        put("color", JsonNull)
                        put("description", JsonNull)
                    } else put("login", it)
                }
            }
        fun related(id: JsonElement) = buildJsonObject {
            put("number", id)
            put("title", "Related issue")
            put("state", "open")
        }
        val comment =
            (p["comment"] ?: p["body"]?.takeIf { method == "addComment" })?.let {
                example("addComment").getValue("comment").jsonObject.patch {
                    var body = it.jsonPrimitive.content
                    while (true) {
                        val trimmed = body.trimEnd { c -> c.isWhitespace() || c == '\uFEFF' }
                        val before = trimmed.removeSuffix(FORGE_FOOTER)
                        if (before == trimmed || before.lastOrNull() !in listOf('\r', '\n')) break
                        body = before.trimEnd('\r', '\n')
                    }
                    put("body", body + "\n\n" + FORGE_FOOTER)
                }
            }
        val updated = old.patch {
            put("updatedAt", old.getValue("updatedAt").jsonPrimitive.long + 1)
            if (method == "createIssue") {
                put(
                    "parent",
                    p["parent"]?.takeUnless { it == JsonNull }?.let(::related) ?: JsonNull,
                )
                put("comments", 0)
                put(
                    "commentPage",
                    buildJsonObject {
                        put("items", JsonArray(emptyList()))
                        put("next", JsonNull)
                    },
                )
            }
            if ("state" in p) {
                put("state", p.getValue("state"))
                put("stateReason", p["reason"] ?: JsonPrimitive("reopened"))
            }
            if ("title" in p) put("title", p.getValue("title"))
            if ("body" in p && method != "addComment") {
                put("body", p.getValue("body"))
                put("cut", false)
            }
            if (comment != null) {
                val page = old.getValue("commentPage").jsonObject
                put("comments", old.getValue("comments").jsonPrimitive.long + 1)
                put(
                    "commentPage",
                    page.patch {
                        put(
                            "items",
                            JsonArray(listOf(comment) + page.getValue("items").jsonArray.take(49)),
                        )
                    },
                )
            }
            for (key in listOf("labels", "assignees")) if (key in p) {
                put(key, JsonArray(names(key).take(20)))
                put("${key}More", names(key).size > 20)
            }
            if ("milestone" in p) {
                val id = p.getValue("milestone")
                put(
                    "milestone",
                    if (id == JsonNull) JsonNull else related(id).patch { put("dueOn", JsonNull) },
                )
            }
            if ("child" in p) {
                val id = p.getValue("child")
                val children =
                    old.getValue("subIssueItems").jsonArray.filter {
                        it.jsonObject["number"] != id
                    } + if (method == "addSubIssue") listOf(related(id)) else emptyList()
                put("subIssueItems", JsonArray(children.take(50)))
                put(
                    "subIssues",
                    buildJsonObject {
                        put("completed", 0)
                        put("total", children.size)
                    },
                )
            }
        }
        issues[number] = updated
        return buildJsonObject {
            when (method) {
                "setLabels" -> put("labels", JsonArray(names("labels")))
                "setAssignees" -> put("assignees", updated.getValue("assignees"))
                "setMilestone" -> put("milestone", updated.getValue("milestone"))
                "addComment" -> put("comment", checkNotNull(comment))
                "addSubIssue",
                "removeSubIssue" -> put("subIssues", updated.getValue("subIssues"))
                else ->
                    put(
                        "issue",
                        JsonObject(
                            updated.filterKeys {
                                it in example("createIssue").getValue("issue").jsonObject
                            }
                        ),
                    )
            }
        }
    }

    fun answer(name: String, params: JsonObject): JsonObject {
        val method = name.removePrefix("forge.")
        scripts[method]?.removeFirstOrNull()?.let {
            return it
        }
        if (io.github.wilsonwan.whaleshark.protocol.ForgeWrites.methods.any { it.name == name })
            return write(method, params)
        val sample = example(method)
        if (method == "run")
            runs[params.getValue("run").jsonPrimitive.content]?.let {
                return sample.patch { put("run", it) }
            }
        if (method == "issue")
            issues[params.getValue("number").jsonPrimitive.int]?.let {
                return sample.patch { put("issue", it) }
            }
        fun note(index: Int, cut: Boolean) =
            JsonObject(
                example("comment").getValue("comment").jsonObject +
                    buildJsonObject {
                        put("id", "note_$index")
                        put("cut", cut)
                        if (index % 3 != 0) put("fromApp", index % 3 == 1)
                        put("body", "Comment $index $hostile")
                    }
            )
        fun page(offset: Int) = buildJsonObject {
            val end = minOf(offset + 50, commentCount)
            put("items", JsonArray((offset until end).map { note(it, it % 4 == 0) }))
            put("next", end.takeIf { it < commentCount }?.toString())
        }
        return when (method) {
            "pullRequest",
            "run" -> {
                val item = sample.getValue(method).jsonObject
                val changes = buildJsonObject {
                    if (method == "run") put("id", params.getValue("run"))
                    else {
                        put("sessions", JsonArray(linked.map(::JsonPrimitive)))
                        put("number", params.getValue("number"))
                        put("commentPage", page(0))
                    }
                }
                JsonObject(sample + (method to JsonObject(item + changes)))
            }
            "log" -> {
                val size = logSize ?: return sample
                val from = params.getValue("from").jsonPrimitive.long
                val count = minOf(rangeLimit, params.getValue("count").jsonPrimitive.int)
                val start =
                    if (from < 0) maxOf(1L, size + 1L + maxOf(from, -count.toLong())) else from
                val end = minOf(size.toLong(), start + count - 1)
                buildJsonObject {
                    put("total", size)
                    put("complete", false)
                    put("dropped", 12)
                    put("more", end < size)
                    putJsonArray("lines") {
                        for (n in start..end) addJsonObject {
                            put("line", n)
                            put("time", JsonNull)
                            put("text", "Output $n")
                            put("cut", n % 10 == 0L)
                        }
                    }
                }
            }
            "issue" ->
                buildJsonObject {
                    put("repository", sample.getValue("repository"))
                    put(
                        "issue",
                        JsonObject(
                            sample.getValue("issue").jsonObject +
                                buildJsonObject {
                                    put("number", params.getValue("number"))
                                    put("cut", true)
                                    put("comments", commentCount)
                                    put(
                                        "body",
                                        "$hostile <script>hello</script> ![alt](https://example.invalid/image)",
                                    )
                                    put("url", "https://example.invalid/issue")
                                    put("commentPage", page(0))
                                }
                        ),
                    )
                }
            "comments" -> page(params["cursor"]?.jsonPrimitive?.content?.toIntOrNull() ?: 0)
            "comment" ->
                buildJsonObject {
                    val id = params.getValue("id").jsonPrimitive.content
                    if (!id.startsWith("note_"))
                        put("comment", JsonObject(note(0, false) + ("id" to JsonPrimitive(id))))
                    else
                        put(
                            "comment",
                            note(
                                params
                                    .getValue("id")
                                    .jsonPrimitive
                                    .content
                                    .removePrefix("note_")
                                    .toInt(),
                                false,
                            ),
                        )
                }
            "issues",
            "pullRequests",
            "runs" -> {
                val states =
                    when (method) {
                        "issues" -> listOf("open", "closed")
                        "pullRequests" -> listOf("open", "closed", "draft", "merged")
                        else -> listOf("queued", "waiting", "running", "completed")
                    }
                val row = sample.getValue("items").jsonArray.first().jsonObject
                val rows = states.mapIndexed { index, state ->
                    JsonObject(
                        row +
                            buildJsonObject {
                                put("number", row.getValue("number").jsonPrimitive.long + index)
                                if (index > 0) put("title", hostile)
                                if (method == "runs") {
                                    put("status", state)
                                    put("id", if (index == 0) "1001" else "run/$index")
                                } else put("state", state)
                                if (method == "pullRequests")
                                    put("sessions", JsonArray(linked.map(::JsonPrimitive)))
                            }
                    )
                }
                if (method == "issues" && issues.isNotEmpty()) {
                    val all = (issues.values + rows).distinctBy { it["number"] }.take(50)
                    return sample.patch {
                        put("items", JsonArray(all))
                        put("total", all.size)
                    }
                }
                JsonObject(
                    sample + mapOf("items" to JsonArray(rows), "total" to JsonPrimitive(rows.size))
                )
            }
            else -> sample
        }
    }
}
