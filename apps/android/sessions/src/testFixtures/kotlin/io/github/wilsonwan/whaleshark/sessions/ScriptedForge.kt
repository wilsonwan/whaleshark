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
    fun mergeablePull(
        head: String = "a".repeat(40),
        change: JsonObjectBuilder.() -> Unit = {},
    ): JsonObject {
        val result = example("pullRequest")
        val pull =
            result.getValue("pullRequest").jsonObject.patch {
                put("state", "open")
                put("headCommit", head)
                put("mergeable", "clean")
                put("review", "approved")
                putJsonObject("commentPage") {
                    putJsonArray("items") {}
                    put("next", "0")
                }
                putJsonArray("requestedReviewers") {}
                putJsonObject("checks") {
                    put("summary", "passed")
                    putJsonObject("counts") {
                        put("passed", 1)
                        put("pending", 0)
                        put("failed", 0)
                        put("skipped", 0)
                    }
                    putJsonArray("items") {
                        addJsonObject {
                            put("name", "build")
                            put("state", "passed")
                            put("url", JsonNull)
                        }
                    }
                    put("truncated", false)
                }
                change()
            }
        return result.patch { put("pullRequest", pull) }
    }

    private val scripts = mutableMapOf<String, ArrayDeque<JsonObject>>()

    fun enqueue(method: String, vararg answers: JsonObject) {
        scripts.getOrPut(method) { ArrayDeque() }.addAll(answers)
    }

    fun example(method: String, index: Int = 0) =
        methods
            .getValue(if (method.startsWith("pullRequests.")) method else "forge.$method")
            .jsonObject
            .getValue("result")
            .jsonArray[index]
            .jsonObject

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

    private val pulls = mutableMapOf<Int, JsonObject>()
    var reviewBody: String? = null

    private fun pullWrite(method: String, n: Int, p: JsonObject): JsonObject {
        val old = pulls.getValue(n)
        fun posted(text: String): String {
            var body = text.trimEnd()
            while (body.endsWith("\n$FORGE_FOOTER") || body.endsWith("\r$FORGE_FOOTER")) body =
                body.removeSuffix(FORGE_FOOTER).trimEnd()
            return if (body.isEmpty()) FORGE_FOOTER else "$body\n\n$FORGE_FOOTER"
        }
        fun note(fields: JsonObject) =
            example("addComment").getValue("comment").jsonObject.patch {
                put("body", posted(fields.getValue("body").jsonPrimitive.content))
            }
        val threads = old.getValue("threads").jsonArray.map { it.jsonObject }.toMutableList()
        val result =
            when (method) {
                "review" ->
                    example(
                        method,
                        listOf("approve", "request-changes", "comment")
                            .indexOf(p.getValue("event").jsonPrimitive.content),
                    )
                "merge",
                "updateBranch" -> example(method)
                "setAutoMerge" ->
                    buildJsonObject {
                        putJsonObject("autoMerge") {
                            put("enabled", p.getValue("enabled"))
                            put("method", p["method"] ?: JsonNull)
                        }
                    }
                "resolveThread" ->
                    buildJsonObject {
                        putJsonObject("thread") {
                            put("id", p.getValue("thread"))
                            put("resolved", p.getValue("resolved"))
                        }
                    }
                "reply",
                "lineComment",
                "addComment" -> buildJsonObject { put("comment", note(p)) }
                else -> null
            }
        val lines =
            when (method) {
                "lineComment" -> listOf(p)
                "review" -> p.getValue("comments").jsonArray.map { it.jsonObject }
                else -> emptyList()
            }
        for (line in lines) threads.add(
            buildJsonObject {
                put("id", "line_${threads.size}")
                for (key in listOf("path", "side", "line", "startLine")) put(
                    key,
                    line[key] ?: JsonNull,
                )
                for (key in listOf("resolved", "outdated", "commentsMore")) put(key, false)
                put("canReply", true)
                put("canResolve", true)
                putJsonArray("comments") { add(note(line)) }
            }
        )
        val updated = old.patch {
            put("updatedAt", old.getValue("updatedAt").jsonPrimitive.long + 1)
            when (method) {
                "setDraft" ->
                    put("state", if (p.getValue("draft").jsonPrimitive.boolean) "draft" else "open")
                "merge" -> put("state", "merged")
                "setAutoMerge" -> put("autoMerge", p.getValue("enabled"))
                "setPullRequestState" -> put("state", p.getValue("state"))
                "editPullRequest" ->
                    for (key in listOf("title", "body")) p[key]?.let { put(key, it) }
                "review" -> {
                    reviewBody = posted(p.getValue("body").jsonPrimitive.content)
                    val review =
                        checkNotNull(result).getValue("review").jsonObject.patch {
                            put("author", JsonNull)
                        }
                    put(
                        "reviews",
                        JsonArray(listOf(review) + old.getValue("reviews").jsonArray.take(49)),
                    )
                }
                "addComment" -> {
                    val page = old.getValue("commentPage").jsonObject
                    put(
                        "commentPage",
                        page.patch {
                            put(
                                "items",
                                JsonArray(
                                    listOf(note(p)) + page.getValue("items").jsonArray.take(49)
                                ),
                            )
                        },
                    )
                    put("comments", old.getValue("comments").jsonPrimitive.long + 1)
                }
            }
            put(
                "threads",
                JsonArray(
                    threads.takeLast(100).map { t ->
                        if (t["id"] != p["thread"]) t
                        else
                            t.patch {
                                if (method == "reply")
                                    put(
                                        "comments",
                                        JsonArray(
                                            (t.getValue("comments").jsonArray + note(p)).takeLast(
                                                10
                                            )
                                        ),
                                    )
                                else put("resolved", p.getValue("resolved"))
                            }
                    }
                ),
            )
        }
        pulls[n] = updated
        return result ?: buildJsonObject { put("pullRequest", updated) }
    }

    private fun write(method: String, p: JsonObject): JsonObject {
        fun text(key: String) = p.getValue(key).jsonPrimitive.content
        if (method in setOf("rerunRun", "cancelRun", "approveRun")) {
            val id = text("run")
            val run =
                example("run").getValue("run").jsonObject.patch {
                    put("id", id)
                    put("canCancel", method != "cancelRun")
                    put("canRerun", false)
                    put("status", if (method != "cancelRun") "queued" else "completed")
                    put("result", if (method == "cancelRun") "cancelled" else null)
                }
            runs[id] = run
            return buildJsonObject { put("run", run) }
        }
        val number = if (method == "createIssue") next++ else text("number").toInt()
        if (
            number in pulls &&
                (method == "addComment" ||
                    io.github.wilsonwan.whaleshark.protocol.PullWrites.methods.any {
                        it.name == "forge.$method"
                    })
        )
            return pullWrite(method, number, p)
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
        val review =
            (params["filter"] as? JsonObject)?.get("review")?.let { it as? JsonPrimitive }?.content
        val scripted =
            if (method == "pullRequests" && review == "requested-from-me")
                scripts["requested-from-me"]?.removeFirstOrNull()
            else scripts[method]?.removeFirstOrNull()
        scripted?.let {
            if (method == "pullRequest")
                it["pullRequest"]?.jsonObject?.let { pull ->
                    if (pull["number"] == params["number"])
                        pulls[params.getValue("number").jsonPrimitive.int] = pull
                }
            return it
        }
        if (io.github.wilsonwan.whaleshark.protocol.ForgeWrites.methods.any { it.name == name })
            return write(method, params)
        if (method == "pullRequests.watch")
            return example(method, if (params["on"] == JsonPrimitive(true)) 0 else 1)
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
                if (method == "pullRequest")
                    pulls[params.getValue("number").jsonPrimitive.int]?.let {
                        return sample.patch { put(method, it) }
                    }
                val item = sample.getValue(method).jsonObject
                val changes = buildJsonObject {
                    if (method == "run") put("id", params.getValue("run"))
                    else {
                        put("sessions", JsonArray(linked.map(::JsonPrimitive)))
                        put("number", params.getValue("number"))
                        put("commentPage", page(0))
                    }
                }
                val updated = JsonObject(item + changes)
                if (method == "pullRequest")
                    pulls[params.getValue("number").jsonPrimitive.int] = updated
                JsonObject(sample + (method to updated))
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
