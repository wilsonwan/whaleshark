package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*

internal class ForgeNavigation(private val machine: MachineSessions) {
    var last by mutableStateOf<String?>(null)
        private set

    var store by mutableStateOf<ForgeStore?>(null)
        private set

    private val positions = mutableMapOf<ForgeTab, Pair<Long, LazyListState>>()
    var focus by mutableStateOf<String?>(null)

    /** Whether the store just opened should start a new issue once it can. */
    var creating by mutableStateOf(false)

    fun position(tab: ForgeTab, revision: Long): LazyListState {
        val old = positions[tab]
        if (old?.first == revision) return old.second
        return LazyListState().also { positions[tab] = revision to it }
    }

    fun open(
        project: String,
        tab: ForgeTab = ForgeTab.PULLS,
        item: String? = null,
        answer: ConversationPull? = null,
    ) {
        close()
        if (
            EntityKey("project", project) !in machine.link.directory.snapshot.value.entities ||
                '\u0000' in project
        )
            return
        last = project
        store =
            ForgeStore(
                machine.link,
                machine.actions,
                machine.scope,
                project,
                tab,
                item,
                machine.drafts.forge,
                answer = answer,
            )
    }

    fun back(): Boolean {
        val active = store ?: return false
        focus = active.state.value.item
        if (!active.back()) close()
        return true
    }

    /** Whether [back] would leave the item, with nothing of its own open. */
    val onItem
        get() =
            store?.state?.value?.run {
                item != null &&
                    form == null &&
                    question == null &&
                    !full &&
                    !leaving &&
                    selection.log == null &&
                    selection.path == null &&
                    (selection.runId == null || tab != ForgeTab.PULLS)
            } == true

    fun close() {
        creating = false
        store?.close()
        store = null
        positions.clear()
        focus = null
    }
}

internal class IssueProposal(
    private val machine: MachineSessions,
    private val store: ForgeStore,
    var active: () -> Boolean,
    var opened: () -> Unit,
) {
    private val form = machine.newSession
    private val key = DraftKey(machine.machineId, null)
    private val drafts = machine.drafts
    private val version = store.state.value.version
    private val proposalRevision = store.state.value.proposalRevision
    private val connection = machine.connection
    var warning by mutableStateOf<String?>(null)
        private set

    var replace by mutableStateOf<(() -> Unit)?>(null)
        private set

    fun cancel() {
        replace = null
    }

    /** Fills Start a session with the item, after [lead] when given. Never sends it. */
    fun prepare(lead: String? = null) {
        if (replace != null || Part.START in store.state.value.busy) return
        val original = drafts[key]
        val edit = drafts.editVersion(key)
        fun allowed(): Boolean {
            if (
                !active() ||
                    !store.current() ||
                    version != store.state.value.version ||
                    proposalRevision != store.state.value.proposalRevision ||
                    connection == null ||
                    connection !== machine.connection
            )
                return false
            warning =
                when {
                    machine.link.directory.snapshot.value.project(store.project)?.archived ==
                        true -> ARCHIVED_DRAFT
                    form.pending != null || drafts.protected(key) ->
                        "Finish starting the pending session first."
                    drafts[key].chips.isNotEmpty() ->
                        "Finish or remove attachments in Start a session first."
                    original !== drafts[key] || edit != drafts.editVersion(key) ->
                        "The message in Start a session changed. Try again."
                    else -> null
                }
            return warning == null
        }
        if (!allowed()) return
        store.prepare { quoted, from ->
            val text = if (lead == null) quoted else "$lead\n\n$quoted"
            fun insert() {
                replace = null
                if (!allowed()) return
                if (!form.propose(store.project, text, from)) {
                    warning = "There is no free draft slot. Finish another message first."
                    return
                }
                opened()
            }
            if (allowed()) {
                if (original.empty) insert() else replace = ::insert
            }
        }
    }
}
