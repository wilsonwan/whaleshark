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
