package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.SideChat
import io.github.wilsonwan.whaleshark.protocol.SideChatSummary
import io.github.wilsonwan.whaleshark.protocol.readSideChatListEvent
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch

internal class SideChatBook(private val machine: MachineSessions, private val session: String) {
    private val calls = machine.actions.sideChats
    private val states = mutableMapOf<String, SideChatState>()
    private val place = "${machine.machineId}\n$session"
    private var last: String? = null
    private var blanks by mutableStateOf(emptySet<String>())
    private val loaded =
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            machine.lastSideChats
                ?.read {
                    it.getString(place, null) to
                        it.getStringSet("$place\ndrafts", null)?.toSet().orEmpty()
                }
                ?.let { (previous, saved) ->
                    last = previous
                    blanks = saved
                }
        }

    private val unfinished: List<String>
        get() = blanks.filter { id ->
            val side = state(id)
            (side.sending || !side.draft.empty) && chats.none { it.id == id }
        }

    val drafts: List<String>
        get() = unfinished.filter { !state(it).draft.empty }

    private var opening = 0
    private var refreshes = 0

    var selection by mutableStateOf<Excerpt?>(null)
    var current by mutableStateOf<SideChatState?>(null)
        private set

    var chats by mutableStateOf(emptyList<SideChatSummary>())
        private set

    var archives by mutableStateOf(emptyList<SideChatSummary>())
        private set

    var listing by mutableStateOf(false)
        private set

    var archived by mutableStateOf(false)
        private set

    var failure by mutableStateOf<String?>(null)
        private set

    private var throughList = false

    val title: String
        get() =
            when {
                listing && archived -> "Archived side chats"
                listing -> "Side chats"
                else -> chats.find { it.id == current?.chat?.id }?.title ?: "Side chat"
            }

    fun state(id: String) = states.getOrPut(id) { SideChatState(machine, session, id) }

    fun follow(connection: Connected) =
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            refresh(connection)
            machine.link.events.collect { event ->
                if (readSideChatListEvent(event) == session) refresh(connection)
            }
        }

    private fun refresh(connection: Connected) {
        val generation = ++refreshes
        machine.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            val result = calls.list(connection, session)
            if (generation != refreshes || machine.connection !== connection) return@launch
            when (result) {
                is SessionResult.Failure -> failure = result.displayMessage()
                is SessionResult.Success -> {
                    chats = result.value
                    val remaining = blanks - chats.map { it.id }.toSet()
                    if (remaining != blanks) saveBlanks(remaining)
                    failure = null
                }
            }
            if (!archived) return@launch
            val older = calls.list(connection, session, archived = true)
            if (generation != refreshes || machine.connection !== connection) return@launch
            when (older) {
                is SessionResult.Failure -> failure = older.displayMessage()
                is SessionResult.Success -> archives = older.value
            }
        }
    }

    private fun saveBlanks(ids: Set<String>) {
        blanks = ids
        machine.lastSideChats?.save { putStringSet("$place\ndrafts", ids) }
    }

    fun list(older: Boolean = false) {
        opening++
        current?.hide()
        current = null
        listing = true
        archived = older
        throughList = false
        machine.connection?.let(::refresh)
    }

    fun back(): Boolean {
        if (!throughList) return false
        list()
        return true
    }

    fun hide() {
        opening++
        current?.hide()
        current = null
        if (loaded.isCompleted) saveBlanks(unfinished.toSet())
        listing = false
        throughList = false
        archived = false
    }

    fun show(connection: Connected) {
        if (listing) return
        val excerpt = selection
        if (excerpt != null) {
            choose(excerpt = excerpt)
            return
        }
        current?.let {
            it.show(connection)
            return
        }
        val number = ++opening
        machine.scope.launch {
            loaded.join()
            if (number != opening || machine.connection !== connection) return@launch
            val result = calls.list(connection, session)
            if (number != opening || machine.connection !== connection) return@launch
            when (result) {
                is SessionResult.Failure -> failure = result.displayMessage()
                is SessionResult.Success -> {
                    val rows = result.value
                    val id =
                        last?.takeIf { it in unfinished || rows.any { row -> row.id == it } }
                            ?: rows.firstOrNull()?.id
                    choose(id, resume = true)
                }
            }
        }
    }

    fun choose(
        id: String? = null,
        excerpt: Excerpt? = null,
        resume: Boolean = false,
    ) {
        val connection = machine.connection ?: return
        val number = ++opening
        val restore = archived && id != null
        val fromList = listing
        failure = null
        machine.scope.launch {
            loaded.join()
            if (number != opening || machine.connection !== connection) return@launch
            val old = DraftKey(machine.machineId, SIDE_CHAT_PREFIX + session)
            val saved = machine.drafts
            val migrate = resume && (!saved[old].empty || saved.questionId(old) != null)
            val initial: SideChat? =
                if (id != null && !restore && !migrate) null
                else {
                    val result =
                        when {
                            migrate ->
                                calls.open(connection, session, check = saved.questionId(old))
                            id != null -> calls.restore(connection, id)
                            else -> calls.open(connection, session, create = true)
                        }
                    if (number != opening || machine.connection !== connection) return@launch
                    when (result) {
                        is SessionResult.Failure -> {
                            failure = result.displayMessage()
                            return@launch
                        }
                        is SessionResult.Success -> result.value
                    }
                }
            val selected = initial?.id ?: checkNotNull(id)
            val next = state(selected)
            if (migrate) {
                initial?.accepted?.let { saved.finishQuestion(old, it) }
                if (!saved[old].empty && saved.questionId(old) == null)
                    saved.moveText(old, DraftKey(machine.machineId, "${old.session}\n$selected"))
            }
            if (initial?.empty == true) saveBlanks(blanks + selected)
            if (number != opening || machine.connection !== connection) return@launch
            current?.hide()
            current = next
            throughList = fromList
            listing = false
            archived = false
            last = selected
            machine.lastSideChats?.save { putString(place, selected) }
            if (excerpt != null) {
                next.ask(excerpt)
                selection = null
            }
            next.show(connection, initial)
            refresh(connection)
        }
    }
}
