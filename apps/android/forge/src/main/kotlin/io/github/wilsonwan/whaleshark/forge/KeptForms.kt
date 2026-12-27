package io.github.wilsonwan.whaleshark.forge

import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import java.util.HexFormat
import kotlinx.serialization.json.*

private val hex = HexFormat.of()

internal const val HIDDEN_IN_FORM =
    "A key in this text was not kept. Add it again before you send it."

private fun ForgeForm.hidden(): Set<String> {
    fun changed(text: String, before: String?) = text != before && hideKeys(text) != text
    val now = buildSet {
        if (changed(title, original?.title)) add("title")
        if (changed(body, original?.body)) add("body")
        lines.forEachIndexed { i, pending ->
            if (changed(pending.line.body, null)) add("pending-$i")
        }
    }
    return now + refusals.filterValues { it == HIDDEN_IN_FORM }.keys
}

/**
 * A form without the link and the epoch of its place, which are new at every start of the app.
 * Every key in its texts is masked.
 */
internal fun ForgeForm.kept(machine: String) = buildJsonObject {
    put("machine", machine)
    put("path", place.projectPath)
    with(place.destination) {
        put("project", project)
        put("login", login)
        put("forge", repository.forge)
        put("owner", repository.owner)
        put("name", repository.name)
    }
    put("tab", place.tab.name)
    put("item", place.item)
    put("action", action.name)
    put("thread", key.thread)
    original?.let {
        putJsonObject("original") {
            put("updatedAt", it.updatedAt)
            put("title", hideKeys(it.title))
            put("body", it.body?.let(::hideKeys))
            put("cut", it.cut)
        }
    }
    originalField?.let { field ->
        putJsonObject("originalField") {
            putJsonArray("values") { field.values.forEach(::add) }
            put("partialAt", field.partialAt)
        }
    }
    put("title", hideKeys(title))
    put("body", hideKeys(body))
    put("reason", reason)
    put("related", related)
    putJsonArray("labels") { labels.forEach(::add) }
    putJsonArray("assignees") { assignees.forEach(::add) }
    put("milestone", milestone)
    put("complete", complete)
    put("replacementChosen", replacementChosen)
    put("conflict", conflict)
    put("commit", commit)
    anchor?.let { put("anchor", it.kept()) }
    put("method", method)
    put("event", event)
    putJsonArray("lines") {
        for ((commit, line) in lines) addJsonObject {
            put("commit", commit)
            put("anchor", line.anchor.kept())
            put("body", hideKeys(line.body))
        }
    }
    put("sent", sent)
    putJsonArray("hidden") { hidden().forEach(::add) }
    putJsonArray("protectedWrites") {
        for (write in protectedWrites) add(hex.formatHex(write.toByteArray()))
    }
}

internal val JsonObject.machine
    get() = (get("machine") as? JsonPrimitive)?.contentOrNull

/** Null for a row of another shape, which another version of the app may have written. */
internal fun JsonObject.form(link: MachineLink, epoch: String) =
    try {
        read(link, epoch)
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: NoSuchElementException) {
        null
    }

private fun JsonObject.read(link: MachineLink, epoch: String) =
    ForgeForm(
        FormKey(
            Place(
                link,
                epoch,
                needed("path"),
                ForgeDestination(
                    needed("project"),
                    ForgeRepository(needed("forge"), needed("owner"), needed("name")),
                    needed("login"),
                ),
                ForgeTab.valueOf(needed("tab")),
                text("item"),
            ),
            ForgeOperation.valueOf(needed("action")),
            text("thread"),
        ),
        get("original")?.jsonObject?.let {
            Original(
                it.needed("updatedAt").toLong(),
                it.needed("title"),
                it.text("body"),
                it.flag("cut"),
            )
        },
        needed("title"),
        needed("body"),
        needed("reason"),
        needed("related"),
        words("labels"),
        words("assignees"),
        needed("milestone"),
        flag("complete"),
        flag("replacementChosen"),
        flag("conflict"),
        originalField =
            get("originalField")?.jsonObject?.let {
                IssueField(it.words("values").toSet(), it.text("partialAt")?.toLong())
            },
        refusals = words("hidden").associateWith { HIDDEN_IN_FORM },
        commit = text("commit"),
        anchor = get("anchor")?.jsonObject?.anchor(),
        method = needed("method"),
        event = needed("event"),
        lines =
            getValue("lines").jsonArray.map {
                with(it.jsonObject) {
                    PendingLine(
                        needed("commit"),
                        ReviewLine(getValue("anchor").jsonObject.anchor(), needed("body")),
                    )
                }
            },
        sent = flag("sent"),
        protectedWrites = words("protectedWrites").map { hex.parseHex(it).toList() }.toSet(),
    )

private fun Anchor.kept() = buildJsonObject {
    put("path", path)
    put("side", side)
    put("line", line)
    put("startLine", startLine)
}

private fun JsonObject.anchor() =
    Anchor(needed("path"), needed("side"), needed("line").toInt(), text("startLine")?.toInt())

private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.contentOrNull

private fun JsonObject.needed(name: String) = requireNotNull(text(name))

private fun JsonObject.flag(name: String) = needed(name).toBooleanStrict()

private fun JsonObject.words(name: String) =
    getValue(name).jsonArray.map { it.jsonPrimitive.content }
