package io.github.wilsonwan.whaleshark.saved

import io.github.wilsonwan.whaleshark.protocol.Computers
import io.github.wilsonwan.whaleshark.protocol.ListedComputer
import io.github.wilsonwan.whaleshark.protocol.removed
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive

private const val MAX_HIDDEN = 256

/**
 * The person's computers, as every device of the person has them. Each is one of the settings, so
 * it travels as they do. A computer that was forgotten is null there.
 */
class ComputerList internal constructor(private val kept: Kept, private val isOn: () -> Boolean) {
    /** What this app says of itself when the person changes something in it. */
    val app
        get() = kept.device

    private val shown = MutableStateFlow(emptyList<ListedComputer>())

    /** The computers a person sees, by name. Empty while this device shares nothing. */
    val entries: StateFlow<List<ListedComputer>> = shown.asStateFlow()

    init {
        kept.onChange { name ->
            if (name == Computers.HIDDEN || Computers.ofSetting(name) != null) look()
        }
    }

    private fun hidden() = Computers.readHidden(kept[Computers.HIDDEN]?.value)

    private fun read(id: String) =
        ListedComputer.readOrNull(kept[Computers.settingName(id)]?.value)?.takeIf { it.id == id }

    internal fun look() {
        val away = hidden().toSet()
        shown.value =
            if (!isOn()) emptyList()
            else
                kept.names
                    .mapNotNull(Computers::ofSetting)
                    .filter { it !in away }
                    .mapNotNull(::read)
                    .sortedWith(
                        compareBy<ListedComputer, String>(String.CASE_INSENSITIVE_ORDER) { it.name }
                            .thenBy { it.id }
                    )
    }

    /**
     * Keeps what a computer says about itself. One that was forgotten stays so, unless the person
     * connected to it [anew].
     */
    fun saw(computer: ListedComputer, anew: Boolean = false) {
        if (!isOn()) return
        val name = Computers.settingName(computer.id)
        val forgotten = kept[name]?.value?.removed == true
        if (forgotten && !anew || read(computer.id) == computer) return
        kept.change(name, computer.json())
    }

    fun forget(id: String) = kept.change(Computers.settingName(id), JsonNull)

    private fun hide(ids: List<String>) =
        kept.change(Computers.HIDDEN, JsonArray(ids.takeLast(MAX_HIDDEN).map(::JsonPrimitive)))

    /** Takes a computer away on this device only. */
    fun hide(id: String) = hide(hidden() - id + id)

    fun show(id: String) {
        if (id in hidden()) hide(hidden() - id)
    }
}
