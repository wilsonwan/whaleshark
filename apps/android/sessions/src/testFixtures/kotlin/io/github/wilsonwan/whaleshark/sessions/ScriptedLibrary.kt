package io.github.wilsonwan.whaleshark.sessions

import java.util.Base64
import kotlinx.serialization.json.*

/** The files of one mission of a fake server. */
class ScriptedLibrary {
    class Refused(val code: String, message: String) : Exception(message)

    private class Item(
        val id: String,
        val folder: Boolean,
        val path: String,
        val data: ByteArray,
        val mediaType: String?,
        val origin: String,
        val thread: Pair<String, String>?,
        val session: String?,
        val createdAt: Long,
        var pinned: Boolean = false,
        var removedAt: Long? = null,
        var replacedBy: String? = null,
        /** The folder that it was hidden with. */
        var hiddenWith: String? = null,
    ) {
        val shown
            get() = removedAt == null && hiddenWith == null

        fun json() = buildJsonObject {
            put("id", id)
            put("kind", if (folder) "folder" else "file")
            put("path", path)
            put("size", data.size)
            put("version", if (folder) null else "v-$id")
            put("mediaType", mediaType)
            put("firstLine", "")
            put("pinned", pinned)
            put("origin", origin)
            if (thread == null) put("thread", JsonNull)
            else
                putJsonObject("thread") {
                    put("id", thread.first)
                    put("title", thread.second)
                }
            put("session", session)
            put("createdAt", createdAt)
            put("removedAt", removedAt)
            put("replacedBy", replacedBy)
        }
    }

    companion object {
        private val types =
            mapOf(
                "txt" to "text/plain",
                "md" to "text/markdown",
                "csv" to "text/csv",
                "tsv" to "text/plain",
                "html" to "text/html",
                "svg" to "image/svg+xml",
                "png" to "image/png",
                "jpg" to "image/jpeg",
                "pdf" to "application/pdf",
            )
    }

    private val items = mutableListOf<Item>()
    private var made = 0
    private var clock = System.currentTimeMillis() - 5000

    /** 0 while nothing was ever added. */
    var changedAt = 0L
        private set

    var files = 500
    var folders = 200
    var bytes = 1L shl 30
    var fileBytes = 20L shl 20

    /** How many removed ones a page has. */
    var page = 100

    private val shown
        get() = items.filter { it.shown }

    val paths
        get() = shown.map { it.path }.sorted()

    private fun changed() {
        changedAt = ++clock
    }

    private fun add(item: Item): String {
        items += item
        changed()
        return item.id
    }

    private fun next() = ScriptedMissions.id("file-${++made}")

    /** Adds a file as it is without a call. The [thread] is the id of a part and its title. */
    fun file(
        path: String,
        data: ByteArray = path.encodeToByteArray(),
        origin: String = "person",
        thread: Pair<String, String>? = null,
        session: String? = null,
        createdAt: Long = ++clock,
        pinned: Boolean = false,
        mediaType: String? = types[path.substringAfterLast('.').lowercase()],
    ): String {
        makeFolders(path)
        val of = thread?.let { (id, title) -> ScriptedMissions.id(id) to title }
        return add(
            Item(next(), false, path, data, mediaType, origin, of, session, createdAt, pinned)
        )
    }

    fun folder(path: String, pinned: Boolean = false, createdAt: Long = ++clock): String {
        makeFolders(path)
        return add(
            Item(
                next(),
                true,
                path,
                ByteArray(0),
                null,
                "person",
                null,
                null,
                createdAt,
                pinned,
            )
        )
    }

    private fun makeFolders(path: String) {
        val names = path.split('/')
        for (count in 1 until names.size) {
            val folder = names.take(count).joinToString("/")
            if (shown.none { it.path == folder }) folder(folder)
        }
    }

    internal fun state() = buildJsonObject {
        put("files", shown.count { !it.folder })
        put("changedAt", changedAt)
    }

    private fun find(id: String) =
        items.find { it.id == id } ?: throw Refused("not_found", "This file is not known.")

    /** Hides what stands at the [path], for the file [by] where one takes its place. */
    fun hide(path: String, by: String? = null) {
        val item = shown.single { it.path == path }
        item.removedAt = ++clock
        item.replacedBy = by
        if (item.folder)
            for (inside in shown) if (inside.path.startsWith("$path/")) inside.hiddenWith = item.id
        changed()
    }

    private fun entry(id: String) = buildJsonObject { put("entry", find(id).json()) }

    internal fun answer(
        method: String,
        params: JsonObject,
        attachment: (String) -> ByteArray,
    ): JsonObject {
        fun word(name: String) = params.getValue(name).jsonPrimitive.content
        fun flag(name: String) = params[name]?.jsonPrimitive?.boolean == true
        return when (method) {
            "missions.library" ->
                buildJsonObject {
                    put("entries", JsonArray(shown.map { it.json() }))
                    put("bytes", shown.sumOf { it.data.size })
                    putJsonObject("limits") {
                        put("files", files)
                        put("folders", folders)
                        put("bytes", bytes)
                        put("fileBytes", fileBytes)
                    }
                }
            "missions.libraryRemoved" -> removed(params["before"]?.jsonPrimitive?.long)
            "missions.libraryAdd" -> {
                val path = word("path")
                val data = attachment(word("attachment"))
                val before = shown.find { it.path == path }
                if (before != null && !flag("replace"))
                    throw Refused("conflict", "There is a file with this name.")
                before?.let { hide(path, by = ScriptedMissions.id("file-${made + 1}")) }
                entry(file(path, data))
            }
            "missions.libraryFolder" -> entry(folder(word("path")))
            "missions.libraryPin" -> {
                find(word("entry")).pinned = flag("pinned")
                changed()
                entry(word("entry"))
            }
            "missions.libraryRemove" -> {
                val item = find(word("entry"))
                if (flag("removed")) hide(item.path)
                entry(if (flag("removed")) item.id else bringBack(item, flag("replace")).id)
            }
            else -> throw Refused("unknown_method", method)
        }
    }

    /** Gives what stands there then. A folder joins the one that has its path. */
    private fun bringBack(item: Item, replace: Boolean): Item {
        val back = listOf(item) + items.filter { it.hiddenWith == item.id }
        val there = shown.associateBy { it.path }
        for (each in back) there[each.path]?.let {
            if (each.folder != it.folder || !each.folder && !replace)
                throw Refused("conflict", "There is a file with this name.")
        }
        for (each in back) {
            if (there[each.path]?.folder == true) items -= each
            else if (each.path in there) hide(each.path, by = each.id)
            each.removedAt = null
            each.replacedBy = null
            each.hiddenWith = null
        }
        changed()
        return there[item.path]?.takeIf { it.folder } ?: item
    }

    private fun removed(before: Long?): JsonObject {
        val all = items.filter { it.removedAt != null }.sortedByDescending { it.removedAt }
        val left = all.filter { before == null || it.removedAt!! < before }
        val part = left.take(page)
        return buildJsonObject {
            putJsonArray("entries") {
                for (item in part) add(
                    JsonObject(
                        item.json() +
                            ("files" to
                                JsonPrimitive(
                                    items.count { !it.folder && it.hiddenWith == item.id }
                                ))
                    )
                )
            }
            put("next", part.lastOrNull()?.removedAt.takeIf { part.size < left.size })
        }
    }

    internal fun media(params: JsonObject): JsonObject {
        val source = params.getValue("source").jsonObject
        val item = find(source.getValue("file").jsonPrimitive.content)
        val at = params.getValue("offset").jsonPrimitive.int
        val length = params.getValue("length").jsonPrimitive.int
        val part = item.data.copyOfRange(at, minOf(at + length, item.data.size))
        return buildJsonObject {
            put("version", "v-${item.id}")
            put("size", item.data.size)
            put("data", Base64.getEncoder().encodeToString(part))
        }
    }
}
