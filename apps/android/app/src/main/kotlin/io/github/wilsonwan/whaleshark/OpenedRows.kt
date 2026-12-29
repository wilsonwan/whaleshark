package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.EntityData

/**
 * What the person opened in the chat of a project and in the conversations of its threads, for as
 * long as they stay in this project. The two layouts of the app do not share their saved state.
 */
internal class OpenedRows(private val machine: MachineSessions) {
    private val all = mutableMapOf<String, List<String>>()

    fun of(session: String) = all[session].orEmpty()

    fun keep(session: String, keys: List<String>) {
        if (keys.isEmpty()) all -= session else all[session] = keys
    }

    private fun project(session: String) =
        (machine.link.directory.snapshot.value.session(session)?.data as? EntityData.Session)
            ?.mission
            ?.id

    fun observe() {
        if (all.isEmpty()) return
        val selected = machine.selected.value
        val project = selected?.let(::project)
        all.keys.removeAll { it != selected && (project == null || project(it) != project) }
    }
}
