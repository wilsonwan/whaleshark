package io.github.wilsonwan.whaleshark.sessions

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

    var linked = listOf("s")
    var commentCount = 201
    var hostile = "A \u202Etitle"

    fun answer(name: String, params: JsonObject): JsonObject {
        val method = name.removePrefix("forge.")
        scripts[method]?.removeFirstOrNull()?.let {
            return it
        }
        val sample = example(method)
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
                JsonObject(
                    sample + mapOf("items" to JsonArray(rows), "total" to JsonPrimitive(rows.size))
                )
            }
            else -> sample
        }
    }
}
