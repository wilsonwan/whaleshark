package io.github.wilsonwan.whaleshark.sessions

import kotlinx.serialization.json.*

/** What a server with the `session-links` feature keeps for one session, in the server's order. */
class ScriptedLinks(
    pulls: List<JsonObject> = emptyList(),
    issues: List<JsonObject> = emptyList(),
    var stacks: List<JsonObject> = emptyList(),
    private val known: List<JsonObject> = emptyList(),
) {
    companion object {
        val repository = repository("shop-web")

        fun repository(name: String) = buildJsonObject {
            put("forge", "github")
            put("host", "github.com")
            put("owner", "acme")
            put("name", name)
        }

        private fun JsonObjectBuilder.link(
            number: Int,
            title: String,
            state: String,
            repository: JsonObject,
            kind: String,
        ) {
            val name = repository.getValue("name").jsonPrimitive.content
            put("repository", repository)
            put("number", number)
            put("url", "https://github.com/acme/$name/$kind/$number")
            put("title", title)
            put("linkedBy", "agent")
            put("linkedAt", 1000)
            put("checkedAt", 2000)
            put("state", state)
        }

        fun pull(
            number: Int,
            title: String = "Pull $number",
            state: String = "open",
            repository: JsonObject = this.repository,
            block: JsonObjectBuilder.() -> Unit = {},
        ) = buildJsonObject {
            link(number, title, state, repository, "pull")
            put("head", "branch-$number")
            put("base", "main")
            put("urgency", if (state == "merged" || state == "closed") "done" else "open")
            checks("none")
            put("conflict", false)
            put("review", JsonNull)
            put("reviewRequested", false)
            put("ready", false)
            put("stack", JsonNull)
            put("watch", JsonNull)
            put("main", false)
            block()
        }

        fun JsonObjectBuilder.checks(summary: String) =
            putJsonObject("checks") {
                put("summary", summary)
                putJsonObject("counts") {
                    put("passed", if (summary == "passed") 1 else 0)
                    put("failed", if (summary == "failed") 1 else 0)
                    put("pending", if (summary == "pending") 1 else 0)
                    put("skipped", 0)
                }
            }

        fun JsonObjectBuilder.layer(id: String, position: Int, size: Int) =
            putJsonObject("stack") {
                put("id", id)
                put("position", position)
                put("size", size)
            }

        fun JsonObjectBuilder.watched() = put("watch", watch)

        val watch = buildJsonObject {
            put("state", "on")
            put("reason", JsonNull)
            put("until", JsonNull)
            put("wakes", 0)
            put("on", true)
            put("by", "person")
            put("since", 1000)
            put("lastWakeAt", JsonNull)
            put("pending", 0)
        }

        fun issue(
            number: Int,
            title: String = "Issue $number",
            state: String = "open",
            repository: JsonObject = this.repository,
        ) = buildJsonObject { link(number, title, state, repository, "issues") }

        fun stack(id: String, size: Int, vararg pulls: Int) = buildJsonObject {
            put("id", id)
            put("repository", repository)
            put("base", "main")
            put("size", size)
            put("pulls", JsonArray(pulls.map(::JsonPrimitive)))
        }

        /**
         * The links of the picture in the design: a failed, a ready and a merged one, two issues.
         */
        fun checkout() =
            ScriptedLinks(
                listOf(
                    pull(216, "Add the new checkout page") {
                        checks("failed")
                        put("urgency", "failed")
                        watched()
                        put("main", true)
                    },
                    pull(215, "Remember the basket between visits") {
                        checks("passed")
                        put("ready", true)
                    },
                    pull(213, "Work out prices in one place", "merged"),
                ),
                listOf(
                    issue(206, "Discount codes vanish at checkout"),
                    issue(203, "Show the delivery cost earlier", "closed"),
                ),
            )
    }

    var pulls = pulls
        private set

    var issues = issues
        private set

    /** Counts the changes made through [answer] and [change]. */
    var revision = 0
        private set

    /** What the next readings of the forge cannot read, as `links.refresh` sends it. */
    var problems = emptyList<JsonObject>()

    fun change(pulls: List<JsonObject> = this.pulls, issues: List<JsonObject> = this.issues) {
        this.pulls = pulls
        this.issues = issues
        revision++
    }

    fun problem(link: JsonObject, kind: String = "pullRequest") = buildJsonObject {
        put("kind", kind)
        put("repository", link.getValue("repository"))
        put("number", link.getValue("number"))
        put("code", "forge_unavailable")
        put("message", "GitHub did not answer.")
    }

    fun JsonObjectBuilder.summary() {
        if (pulls.isEmpty() && issues.isEmpty()) put("links", JsonNull)
        else
            putJsonObject("links") {
                put("pulls", pulls.size)
                put("issues", issues.size)
                put("state", pulls.firstOrNull()?.get("urgency") ?: JsonNull)
            }
    }

    private fun JsonObjectBuilder.links() {
        put("pulls", JsonArray(pulls))
        put("issues", JsonArray(issues))
        put("stacks", JsonArray(stacks))
    }

    private fun JsonObject.same(params: JsonObject) =
        this["number"] == params["number"] &&
            (params["repository"] as? JsonObject)?.all { (key, value) ->
                getValue("repository").jsonObject[key] == value
            } != false

    private fun add(params: JsonObject): JsonObject {
        val url = params["url"]?.jsonPrimitive?.content
        val link =
            known.find { if (url != null) it["url"] == JsonPrimitive(url) else it.same(params) }
                ?: pull(
                    url?.substringAfterLast('/')?.toInt()
                        ?: params.getValue("number").jsonPrimitive.int
                )
        val isPull = "urgency" in link
        if (isPull) change(pulls = pulls.filter { !it.same(link) } + link)
        else change(issues = issues.filter { !it.same(link) } + link)
        return buildJsonObject {
            putJsonObject("added") {
                put("kind", if (isPull) "pullRequest" else "issue")
                put("repository", link.getValue("repository"))
                put("number", link.getValue("number"))
            }
            putJsonObject("links") { links() }
        }
    }

    internal fun answer(method: String, params: JsonObject): JsonObject? =
        when (method) {
            "links.list" -> buildJsonObject { links() }
            "links.refresh" ->
                buildJsonObject {
                    links()
                    put("problems", JsonArray(problems))
                }
            "links.add" -> add(params)
            "links.remove" -> {
                val key = JsonObject(params - "kind")
                if (params["kind"] == JsonPrimitive("issue"))
                    change(issues = issues.filter { !it.same(key) })
                else change(pulls = pulls.filter { !it.same(key) })
                buildJsonObject { putJsonObject("links") { links() } }
            }
            "pullRequests.watch" -> {
                val on = params["on"] == JsonPrimitive(true)
                val value = if (on) watch else JsonNull
                change(
                    pulls =
                        pulls.map {
                            if (it.same(params)) JsonObject(it + ("watch" to value)) else it
                        }
                )
                buildJsonObject { put("watch", value) }
            }
            else -> null
        }
}
