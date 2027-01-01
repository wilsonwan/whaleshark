package io.github.wilsonwan.whaleshark.sessions

import kotlinx.serialization.json.*

class ScriptedFiles {
    var list: (JsonObject) -> JsonObject = { listing(it["path"]?.jsonPrimitive?.content.orEmpty()) }
    var read: (JsonObject) -> JsonObject = { params ->
        val offset = params["offset"]?.jsonPrimitive?.long ?: 0L
        val path = params.getValue("path").jsonPrimitive.content
        val version = if (path == "changes" && offset != 0L) "new" else "v"
        when {
            params["known"]?.jsonPrimitive?.content == version -> page(null, kind = "unchanged")
            path == "image.PNG" -> page(null, kind = "binary")
            path == "invalid" -> page(null, kind = "not-utf8")
            path == "long" ->
                page(
                    "x".repeat(1048576),
                    offset,
                    if (offset == 0L) 1048576L else null,
                    size = 2097152,
                )
            offset == 0L -> page("first\r\nse", next = 9)
            else -> page("cond", offset, version = version)
        }
    }
    var search: (JsonObject) -> JsonObject = { matches() }

    /** The status of every session's folder; null when it is not in a repository. */
    var status: JsonObject? = status()

    /** The status that a Git call, such as `git.commit`, leaves behind. */
    val after = mutableMapOf<String, JsonObject>()

    /** The text that `git.writeMessage` answers. */
    var commitText = ""
    var commitBody: String? = null

    /** Whether the session's branch has commits of its own. */
    var ahead = false

    fun upstream(ahead: Int, behind: Int = 0, name: String = "origin/topic") = buildJsonObject {
        put("name", name)
        put("gone", false)
        put("ahead", ahead)
        put("behind", behind)
    }

    fun conflicted(path: String) = buildJsonObject {
        put("kind", "conflicted")
        put("path", path)
        put("conflict", "both-modified")
        put("submodule", false)
    }

    internal fun write(method: String) = buildJsonObject {
        after[method]?.let { status = it }
        put("status", status ?: JsonNull)
        if (method == "git.commit") put("commit", "b".repeat(40))
        if (method == "git.startBranch") put("branch", "add-the-form")
    }

    var turns: (JsonObject) -> JsonObject = { error("Unexpected turn request") }
    var turnDiff: (JsonObject) -> JsonObject = { error("Unexpected turn diff") }
    var commits: (JsonObject) -> JsonObject = { error("Unexpected commit request") }

    internal fun branchChanges() = buildJsonObject {
        put("base", "origin/main")
        putJsonArray("files") {
            if (ahead)
                addJsonObject {
                    put("path", "docs/note")
                    put("change", "modified")
                }
        }
        put("more", false)
    }

    /** Diffs by side and path, such as `unstaged:src/a.ts`. */
    val diffs = mutableMapOf<String, JsonObject>()

    fun status(
        vararg entries: JsonObject,
        folder: String = "/work/app",
        root: String = "/work/app",
        noRemote: Boolean = false,
        branch: String = "main",
        upstream: JsonObject? = null,
        operation: String? = null,
    ) = buildJsonObject {
        put("folder", folder)
        putJsonObject("repository") {
            put("root", root)
            if (noRemote) put("noRemote", true)
            put("branch", branch)
            put("head", "a".repeat(40))
            put("upstream", upstream ?: JsonNull)
            put("operation", operation)
            put("entries", JsonArray(entries.toList()))
            putJsonObject("counts") {
                put(
                    "conflicted",
                    entries.count { it["kind"]?.jsonPrimitive?.content == "conflicted" },
                )
                put(
                    "staged",
                    entries.count { it["staged"].let { s -> s != null && s != JsonNull } },
                )
                put(
                    "unstaged",
                    entries.count { it["unstaged"].let { s -> s != null && s != JsonNull } },
                )
                put(
                    "untracked",
                    entries.count { it["kind"]?.jsonPrimitive?.content == "untracked" },
                )
            }
            put("complete", true)
            put("truncated", false)
            put("unlisted", 0)
        }
    }

    fun changed(path: String, staged: String? = null, unstaged: String? = "modified") =
        buildJsonObject {
            put("kind", "changed")
            put("path", path)
            put("staged", staged)
            put("unstaged", unstaged)
            put("submodule", false)
        }

    fun untracked(path: String, leftOut: Boolean = false) = buildJsonObject {
        put("kind", "untracked")
        put("path", path)
        put("submodule", false)
        if (leftOut) put("leftOut", true)
    }

    fun diff(path: String, added: List<String>, removed: List<String> = emptyList()) =
        buildJsonObject {
            putJsonObject("diff") {
                put("change", if (removed.isEmpty() && added.isNotEmpty()) "added" else "modified")
                put("path", path)
                put("binary", false)
                putJsonArray("hunks") {
                    addJsonObject {
                        put("oldStart", 1)
                        put("newStart", 1)
                        putJsonArray("lines") {
                            for (line in removed) addJsonObject {
                                put("kind", "removed")
                                put("text", line)
                            }
                            for (line in added) addJsonObject {
                                put("kind", "added")
                                put("text", line)
                            }
                        }
                    }
                }
                put("linesOmitted", 0)
            }
            put("shown", true)
            put("added", added.size)
            put("removed", removed.size)
        }

    fun listing(path: String, names: List<String>? = null) = buildJsonObject {
        put("path", path)
        val entries = buildJsonArray {
            fun entry(
                name: String,
                kind: String = "file",
                to: String? = null,
                target: String? = null,
            ) = addJsonObject {
                put("name", name)
                put("kind", kind)
                if (kind == "file") put("size", if (name == "long") 2097152 else 13)
                if (name == "ignored") put("ignored", true)
                if (to != null)
                    putJsonObject("link") {
                        put("to", to)
                        put("target", target)
                    }
            }
            when {
                names != null -> names.forEach { entry(it) }
                path == "many" -> repeat(5000) { entry("item-$it") }
                path == "" -> {
                    entry("docs", "folder")
                    entry("many", "folder")
                    entry("alias", "link", "file", "docs/note")
                    entry("broken", "link", "broken")
                    entry("changes")
                    entry("folder", "link", "folder", "docs")
                    entry("ignored")
                    entry("image.PNG")
                    entry("invalid")
                    entry("long")
                    entry("other", "other")
                    entry("outside", "link", "outside")
                    entry("pipe", "link", "other", "other")
                    entry("root", "link", "folder", "")
                    entry("unavailable", "link", "folder")
                }
                else -> {
                    entry("sub", "folder")
                    entry("note")
                }
            }
        }
        put("entries", entries)
        put("total", if (path == "many") 6000 else entries.size)
        put("truncated", path == "many")
        put("complete", true)
        put("ignored", "marked")
        put("unlisted", 0)
    }

    fun page(
        text: String?,
        start: Long = 0,
        next: Long? = null,
        version: String = "v",
        kind: String = "text",
        size: Long = 13,
    ) = buildJsonObject {
        put("version", version)
        put("size", size)
        put("start", start)
        put("next", next)
        putJsonObject("content") {
            put("kind", kind)
            if (text != null) put("text", text)
        }
    }

    fun matches(path: String = "docs/note", line: Long = 2) = buildJsonObject {
        putJsonArray("files") {
            addJsonObject {
                put("path", path)
                put("more", 3)
                putJsonArray("lines") {
                    addJsonObject {
                        put("line", line)
                        put("text", "second")
                        put("column", 0)
                        put("length", 3)
                        put("cut", "none")
                    }
                }
            }
        }
        put("skipped", 1)
        put("complete", false)
    }
}
