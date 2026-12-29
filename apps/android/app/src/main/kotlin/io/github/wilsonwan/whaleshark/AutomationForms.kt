package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import io.github.wilsonwan.whaleshark.protocol.Base
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.hideKeys
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

/** The form of an automation of a connection. A null [id] is the form of a new one. */
internal data class AutomationKey(val machine: String, val id: String?)

private const val MOST_FORMS = 20

/**
 * What the person typed in the forms of automations and has not saved. There is one form of a new
 * automation at a time. [files] keeps them on the phone.
 */
internal class AutomationForms(private val files: AutomationFormFile? = null) {
    private var entries by mutableStateOf<Map<AutomationKey, AutomationDraft>>(emptyMap())

    val fresh
        get() = entries.keys.find { it.id == null }

    operator fun get(key: AutomationKey) = entries[key]

    operator fun set(key: AutomationKey, draft: AutomationDraft) {
        val others = entries.filterKeys { it != key && (key.id != null || it.id != null) }
        entries =
            others.entries.drop((others.size - MOST_FORMS + 1).coerceAtLeast(0)).associate {
                it.toPair()
            } + (key to draft)
    }

    fun drop(key: AutomationKey) {
        entries -= key
    }

    /** Leaves the form. It stays when the person changed something. */
    fun leave(key: AutomationKey) {
        if (entries[key]?.typed == false) drop(key)
    }

    /** Goes on with the new automation on another connection, where its place is chosen again. */
    fun move(key: AutomationKey, machine: String) {
        val draft = entries[key] ?: return
        val target = draft.target
        this[AutomationKey(machine, null)] =
            draft.copy(
                target =
                    target?.let {
                        TargetDraft(
                            it.continues,
                            worktree = it.worktree,
                            fresh = it.fresh,
                            joins = it.joins,
                        )
                    },
                typed = true,
            )
    }

    fun removeMachine(id: String) {
        entries = entries.filterKeys { it.machine != id }
    }

    fun removed(machine: String, exists: (String) -> Boolean) = entries.filter { (key, draft) ->
        key.machine == machine && key.id != null && draft.typed && !exists(key.id)
    }

    /** Drops untouched forms when their automation is gone. */
    fun retain(machine: String, exists: (String) -> Boolean) {
        val kept = entries.filter { (key, draft) ->
            draft.typed || key.machine != machine || key.id == null || exists(key.id)
        }
        if (kept.size != entries.size) entries = kept
    }

    suspend fun load() {
        val kept = withContext(Dispatchers.IO) { files?.read() }.orEmpty()
        val known = if (fresh == null) kept else kept.filterKeys { it.id != null }
        entries = known + entries
    }

    val background = DraftSaving()

    /** Saves each change from here on, shortly after it was made. Call it after [load]. */
    suspend fun keep() {
        val files = files ?: return
        background.keep(snapshotFlow { entries }) {
            val next = entries
            withContext(Dispatchers.IO) { files.write(next) }
        }
    }
}

/** The unsaved forms on this phone, in one file. Every key in a text is masked. */
internal class AutomationFormFile(folder: () -> File) {
    private val file by lazy { folder().resolve("automation-forms.json") }

    /** Nothing when the file cannot be read. */
    fun read(): Map<AutomationKey, AutomationDraft> =
        try {
            Json.parseToJsonElement(file.readText()).jsonArray.associate { decode(it.jsonObject) }
        } catch (_: IOException) {
            emptyMap()
        } catch (_: IllegalArgumentException) {
            emptyMap()
        } catch (_: NoSuchElementException) {
            emptyMap()
        }

    fun write(forms: Map<AutomationKey, AutomationDraft>) {
        if (forms.isEmpty()) {
            Files.deleteIfExists(file.toPath())
            return
        }
        val text = JsonArray(forms.map { (key, draft) -> encode(key, draft) }).toString()
        val temporary = Files.createTempFile(file.parentFile!!.toPath(), "forms", ".tmp")
        try {
            Files.write(temporary, text.toByteArray())
            Files.move(
                temporary,
                file.toPath(),
                StandardCopyOption.ATOMIC_MOVE,
                StandardCopyOption.REPLACE_EXISTING,
            )
        } finally {
            Files.deleteIfExists(temporary)
        }
    }

    private fun encode(key: AutomationKey, draft: AutomationDraft) = buildJsonObject {
        var hidden = draft.hidden
        fun JsonObjectBuilder.typed(name: String, text: String?) {
            val safe = text?.let(::hideKeys)
            if (safe != text) hidden = true
            put(name, safe)
        }
        put("machine", key.machine)
        put("id", key.id)
        typed("name", draft.name)
        typed("prompt", draft.prompt)
        typed("script", draft.script)
        put("enabled", draft.enabled)
        put("base", draft.base)
        put("typed", draft.typed)
        draft.zoneChosen?.let { put("zoneChosen", it) }
        draft.time?.let { time ->
            putJsonObject("time") {
                put("kind", time.kind.name)
                put("zone", time.zone)
                put("at", time.at)
                put("minutes", time.minutes)
                putJsonArray("times") { time.times.forEach(::add) }
                putJsonArray("days") { time.days.forEach(::add) }
            }
        }
        putJsonArray("byHand") { draft.byHand.forEach { add(it.name) } }
        fun writeTarget(name: String, target: TargetDraft) {
            putJsonObject(name) {
                put("continues", target.continues)
                put("session", target.session)
                put("project", target.project)
                put("agent", target.agent)
                put("model", target.choice.model)
                put("level", target.choice.level)
                put("fast", target.choice.fast)
                put("ultracode", target.choice.ultracode)
                put("mode", target.mode?.name)
                put("worktree", target.worktree)
                target.base?.let { put("base", encode(it)) }
                typed("hint", target.hint)
                put("fresh", target.fresh)
                put("joins", target.joins)
            }
        }
        draft.target?.let { writeTarget("target", it) }
        draft.targetBefore?.let { writeTarget("targetBefore", it) }
        put("hidden", hidden)
    }

    private fun encode(base: Base) = buildJsonObject {
        when (base) {
            Base.Current -> Unit
            is Base.Local -> put("branch", base.branch)
            is Base.Remote -> {
                put("branch", base.branch)
                put("remote", base.remote)
                put("fetch", base.fetch)
            }
        }
    }

    private fun JsonObject.text(name: String) = getValue(name).jsonPrimitive.contentOrNull

    private fun JsonObject.needed(name: String) = requireNotNull(text(name))

    private fun JsonObject.flag(name: String) = text(name)?.toBooleanStrict()

    /** False in a form that an older version kept, which does not say it. */
    private fun JsonObject.chosen(name: String) = name in this && flag(name) == true

    private fun JsonObject.words(name: String) =
        getValue(name).jsonArray.map { it.jsonPrimitive.content }

    private fun decodeBase(row: JsonObject): Base =
        when {
            "remote" in row ->
                Base.Remote(row.needed("remote"), row.needed("branch"), row.flag("fetch") != false)
            "branch" in row -> Base.Local(row.needed("branch"))
            else -> Base.Current
        }

    /** Forms that an older version kept do not say it. */
    private fun decodeByHand(row: JsonObject, time: TimeDraft?) =
        when {
            "byHand" in row -> row.words("byHand").map(TimePart::valueOf).toSet()
            time != null -> TimePart.entries.toSet()
            else -> emptySet()
        }

    private fun decode(row: JsonObject): Pair<AutomationKey, AutomationDraft> {
        val time =
            row["time"]?.jsonObject?.let {
                TimeDraft(
                    TimeKind.valueOf(it.needed("kind")),
                    it.needed("zone"),
                    it.text("at")?.toLong(),
                    it.needed("minutes").trim().toIntOrNull() ?: TimeDraft.USUAL_MINUTES,
                    it.words("times"),
                    it.words("days"),
                )
            }
        fun readTarget(name: String) =
            row[name]?.jsonObject?.let {
                TargetDraft(
                    it.flag("continues") == true,
                    it.text("session"),
                    it.text("project"),
                    it.text("agent"),
                    ModelChoice(
                        it.text("model"),
                        it.text("level"),
                        it.flag("fast") == true,
                        it.flag("ultracode") == true,
                    ),
                    it.text("mode")?.let(PermissionMode::valueOf),
                    it.flag("worktree"),
                    it["base"]?.jsonObject?.let(::decodeBase),
                    it.needed("hint"),
                    it.chosen("fresh"),
                    it.chosen("joins"),
                )
            }
        return AutomationKey(row.needed("machine"), row.text("id")) to
            AutomationDraft(
                row.text("name"),
                row.text("prompt"),
                time,
                decodeByHand(row, time),
                readTarget("target"),
                row.text("script"),
                row.flag("enabled"),
                row.text("base"),
                row.flag("typed") == true,
                row.flag("hidden") == true,
                readTarget("targetBefore"),
                if ("zoneChosen" in row) row.flag("zoneChosen") else null,
            )
    }
}
