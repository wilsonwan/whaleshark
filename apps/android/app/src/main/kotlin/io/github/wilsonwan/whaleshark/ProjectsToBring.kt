package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.protocol.BringWay
import io.github.wilsonwan.whaleshark.protocol.Clone
import io.github.wilsonwan.whaleshark.protocol.addressKey
import io.github.wilsonwan.whaleshark.protocol.bringWay
import io.github.wilsonwan.whaleshark.protocol.folderKey
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

internal data class BringFailure(val message: String, val code: String? = null)

/** A project of other computers that the person wants on one more, until it is there. */
internal data class Bringing(
    val machine: String,
    /** The `sharedKey` of the project. */
    val key: String,
    val name: String,
    val way: BringWay,
    /** Why it did not come. It then waits for the person. */
    val failure: BringFailure? = null,
    val clone: String? = null,
) {
    fun isBroughtBy(clone: Clone) = addressKey(clone.url) == key
}

/** What a project is known by on every computer, for one that can come to another. */
internal val BringWay.key
    get() =
        when (this) {
            is BringWay.Address -> addressKey(url)
            is BringWay.Folder -> folderKey(name)
        }

private const val WAITS = "waits "
private const val CLONES = "clones "
private const val ALSO_ON = "also-on "

/**
 * The projects that computers are still to get, and which computers got the last one that was
 * added. Both stay on this phone.
 */
@Stable
internal class ProjectsToBring(
    scope: CoroutineScope? = null,
    context: Context? = null,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val store = OrderedPreferences("projects-to-bring", scope, context, io)
    private val waiting = MutableStateFlow(emptyList<Bringing>())
    val all = waiting.asStateFlow()

    private var alsoOn by mutableStateOf(emptyMap<String, Boolean>())

    fun on(machine: String) = all.value.filter { it.machine == machine }

    suspend fun load() {
        val (kept, ticks) = store.read { file -> file.waiting() to file.ticks() } ?: return
        val early = waiting.value
        waiting.value = kept.filter { old -> early.none { it.isFor(old) } } + early
        alsoOn = ticks + alsoOn
    }

    /** Begins at once on a computer that is connected, and on any other as soon as it is back. */
    fun bring(machines: List<String>, name: String, way: BringWay) {
        val key = way.key ?: return
        for (machine in machines) put(Bringing(machine, key, name, way))
    }

    fun cloning(entry: Bringing, id: String) = change(entry) { it.copy(clone = id) }

    fun again(entry: Bringing) = change(entry) { it.copy(failure = null) }

    fun failed(entry: Bringing, failure: BringFailure) =
        change(entry) { it.copy(failure = failure, clone = null) }

    private fun change(entry: Bringing, next: (Bringing) -> Bringing) {
        all.value.find { it.isFor(entry) }?.let { put(next(it)) }
    }

    private fun put(entry: Bringing) {
        val entries = all.value.toMutableList()
        val index = entries.indexOfFirst { it.isFor(entry) }
        if (index < 0) entries.add(entry) else entries[index] = entry
        waiting.value = entries
        store.save { putString(entry.place, entry.json()) }
    }

    fun stop(entry: Bringing) {
        waiting.value = all.value.filterNot { it.isFor(entry) }
        store.save { remove(entry.place) }
    }

    /** The project that a clone on [machine] works for. */
    fun broughtBy(machine: String, clone: Clone) = on(machine).find { it.isBroughtBy(clone) }

    /** Whether [machine] gets the next project too: when connected, until the person chooses. */
    fun isAlsoOn(machine: String, connected: Boolean) = alsoOn[machine] ?: connected

    fun alsoOn(machine: String, on: Boolean) {
        alsoOn = alsoOn + (machine to on)
        store.save { putBoolean(ALSO_ON + machine, on) }
    }

    suspend fun pendingClones(machine: String) =
        store.read { it.getStringSet(CLONES + machine, null) }.orEmpty()

    fun keepClones(machine: String, ids: Set<String>) {
        store.save {
            if (ids.isEmpty()) remove(CLONES + machine) else putStringSet(CLONES + machine, ids)
        }
    }

    fun forget(machine: String) {
        on(machine).forEach(::stop)
        alsoOn = alsoOn - machine
        store.save {
            remove(ALSO_ON + machine)
            remove(CLONES + machine)
        }
    }
}

private fun Bringing.isFor(other: Bringing) = machine == other.machine && key == other.key

private val Bringing.place
    get() = "$WAITS$machine $key"

private fun SharedPreferences.ticks() =
    all.filterKeys { it.startsWith(ALSO_ON) }
        .mapNotNull { (key, on) -> (on as? Boolean)?.let { key.removePrefix(ALSO_ON) to it } }
        .toMap()

private fun SharedPreferences.waiting() =
    all.filterKeys { it.startsWith(WAITS) }
        .toSortedMap()
        .mapNotNull { (_, text) -> (text as? String)?.let(::readBringing) }

private fun Bringing.json() = buildJsonObject {
    put("machine", machine)
    put("name", name)
    when (way) {
        is BringWay.Address -> put("address", way.url)
        is BringWay.Folder -> put("folder", way.name)
    }
    clone?.let { put("clone", it) }
    failure?.let {
        put("message", it.message)
        put("code", it.code)
    }
}
    .toString()

private fun readBringing(text: String): Bringing? =
    try {
        val stored = Json.parseToJsonElement(text).jsonObject
        val way = bringWay(stored.text("folder")?.let(::folderKey), stored.text("address"))
        val key = way?.key
        val machine = stored.text("machine")
        val name = stored.text("name")
        if (key == null || machine == null || name == null) null
        else
            Bringing(
                machine,
                key,
                name,
                way,
                stored.text("message")?.let { BringFailure(it, stored.text("code")) },
                stored.text("clone"),
            )
    } catch (_: IllegalArgumentException) {
        null
    }
