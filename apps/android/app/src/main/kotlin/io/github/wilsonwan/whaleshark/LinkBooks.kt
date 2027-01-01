package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.*
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.launch

private const val MAX_BOOKS = 8

private fun Links.without(keys: Set<LinkKey>) =
    if (keys.isEmpty()) this
    else copy(pulls = pulls.filter { it.key !in keys }, issues = issues.filter { it.key !in keys })

/** A link to show on the Forge page, from the conversation of [session]. */
internal data class LinkVisit(
    val session: String,
    val kind: LinkedKind,
    val number: Int,
    val answer: ConversationPull? = null,
)

/** The [LinkBook]s of one connection. A book reads its session's links while it is shown. */
@Stable
internal class LinkBooks(private val machine: MachineSessions) {
    private val books = linkedMapOf<String, LinkBook>()

    /** Whether the server keeps several links for a session, as it last said. */
    var supported by mutableStateOf(false)
        private set

    /** The Linked sheet that is open. It is hidden while something covers the conversation. */
    var sheet by mutableStateOf<LinkedView?>(null)
        private set

    /** A link that someone chose, until the Forge page has it. */
    var chosen by mutableStateOf<LinkVisit?>(null)

    /** The address of a link that this app has no page for, until it is opened or left. */
    var browsing by mutableStateOf<String?>(null)

    var resolving by mutableStateOf<LinkVisit?>(null)
        private set

    fun follow(session: String, url: String): Boolean {
        val answer = conversationPull(url)
        resolving = answer?.let { LinkVisit(session, LinkedKind.PULL, it.number, it) }
        return answer != null
    }

    fun cancelLookup() {
        resolving = null
    }

    suspend fun resolve(visit: LinkVisit) {
        val answer = visit.answer ?: return
        val connection = machine.connection
        val result = connection?.let {
            machine.actions.pullRequest(it, visit.session) {
                machine.connection === it && resolving === visit
            }
        }
        if (resolving !== visit) return
        resolving = null
        if (machine.connection !== connection) return
        val repository = if (result is SessionResult.Success) result.value.repository else null
        if (repository != null && answer.repository.matches(repository)) chosen = visit
        else browsing = answer.url
    }

    /** Whether the Forge page shows a link of a session, so that going back returns there. */
    var visiting by mutableStateOf(false)

    /** Shows [link] of [session]. The Forge page only reads the session's own repository. */
    fun visit(session: String, link: SessionLink) {
        cancelLookup()
        if (book(session).own?.let(link.repository::matches) == true)
            chosen = LinkVisit(session, link.key.kind, link.number)
        else browsing = githubLink(link.url)
    }

    fun open(session: String) {
        cancelLookup()
        if (sheet?.session != session) sheet = LinkedView(session)
    }

    /**
     * Shows everything linked to [row], or the one pull request where the server keeps only that.
     */
    fun openAll(row: SessionRow) {
        cancelLookup()
        if (supported) open(row.id)
        else
            row.session.pullRequest?.let {
                chosen = LinkVisit(row.id, LinkedKind.PULL, it.number.toInt())
            }
    }

    fun close() {
        cancelLookup()
        sheet = null
        chosen = null
        browsing = null
        visiting = false
    }

    fun book(session: String): LinkBook {
        val book = books.remove(session) ?: LinkBook(machine, session)
        books[session] = book
        books.values
            .filter { !it.shown && it !== book }
            .take(maxOf(0, books.size - MAX_BOOKS))
            .forEach { books.remove(it.session) }
        return book
    }

    fun observe() {
        machine.connection?.let { supported = SESSION_LINKS in it.features }
        books.values.forEach { it.observe() }
    }
}

/**
 * What is linked to [session]. It reads the links again after each change of the session while it
 * is shown, and keeps the last ones when a read fails.
 */
@Stable
internal class LinkBook(private val machine: MachineSessions, val session: String) {
    private var read by mutableStateOf<Links?>(null)
    private val removing = mutableStateMapOf<LinkKey, Unit>()
    private val watching = mutableStateMapOf<LinkKey, Unit>()
    private val unreadable = mutableStateMapOf<LinkKey, LinkProblem>()

    private var home by mutableStateOf<ForgeRepository?>(null)
    private var homeFrom: Connected? = null

    private var showing = 0
    private var source: Connected? = null
    private var seq: Long? = null

    /** Changes with everything that makes an answer still on its way out of date. */
    private var version = 0
    private var writing = 0
    private var stale = false
    private var reading = false
    private var checking = false
    private var again = false

    private var removal: Deferred<Boolean>? = null

    val shown
        get() = showing > 0

    /** Null until the first answer. A link being unlinked is left out. */
    val links: Links? by derivedStateOf { read?.without(removing.keys) }

    /** Why the links could not be read. The ones read before stay in [links]. */
    var failure by mutableStateOf<String?>(null)
        private set

    /** The repository the session itself works in, as far as it is known. */
    val own
        get() = home ?: links?.pulls?.find { it.main }?.repository?.onForge

    /** Whether the links are being checked because the person asked for it. */
    var refreshing by mutableStateOf(false)
        private set

    /** Why a change to a link failed. */
    var notice by mutableStateOf<String?>(null)
        private set

    /** The link that was unlinked last, while it can be linked again. */
    var undoable by mutableStateOf<SessionLink?>(null)
        private set

    var adding by mutableStateOf(false)
        private set

    var addFailure by mutableStateOf<String?>(null)
        private set

    fun problem(key: LinkKey) = unreadable[key]

    val signedOut
        get() =
            unreadable.values.any { it.code == "forge_signed_out" } ||
                links?.pulls.orEmpty().any { it.watch?.summary.waitsForSignIn }

    fun busy(key: LinkKey) = key in watching || key in removing

    fun pull(repository: ForgeRepository, number: Int) =
        links?.pulls?.find { it.number == number && it.repository.matches(repository) }

    /** Keeps the links up to date until the returned call. */
    fun show(): () -> Unit {
        showing++
        observe()
        return { showing-- }
    }

    fun observe() {
        val connection = machine.connection ?: return
        if (!shown || SESSION_LINKS !in connection.features) return
        val now = machine.link.directory.snapshot.value.session(session)?.seq ?: return
        if (connection === source && now == seq) return
        source = connection
        seq = now
        readAgain()
    }

    private fun findHome() {
        val connection = machine.connection ?: return
        if (homeFrom === connection) return
        homeFrom = connection
        machine.scope.launch {
            val result =
                machine.actions.pullRequest(connection, session) {
                    machine.connection === connection
                }
            if (result is SessionResult.Success) result.value.repository?.let { home = it }
        }
    }

    fun readAgain() {
        stale = true
        if (reading || writing > 0) return
        val connection = machine.connection ?: return
        reading = true
        machine.scope.launch {
            try {
                while (stale && writing == 0 && machine.connection === connection) {
                    stale = false
                    val started = version
                    val result = machine.actions.links(connection, listLinks(session))
                    if (machine.connection !== connection) stale = true
                    else
                        when (result) {
                            is SessionResult.Success -> accept(result.value, started)
                            is SessionResult.Failure -> failure = result.message
                        }
                }
            } finally {
                reading = false
            }
            if (stale && writing == 0 && machine.connection.let { it != null && it !== connection })
                readAgain()
        }
    }

    private fun accept(links: Links, started: Int) {
        if (started != version) {
            stale = true
            return
        }
        version++
        read = links
        failure = null
        val kept = (links.pulls + links.issues).mapTo(mutableSetOf()) { it.key }
        if (kept.isNotEmpty()) findHome()
        unreadable.keys.filter { it !in kept }.forEach(unreadable::remove)
    }

    /** Asks the server to check the links with the forge, with [force] also those just checked. */
    fun refresh(force: Boolean) {
        val connection = machine.connection
        if (connection == null || SESSION_LINKS !in connection.features) return
        if (force) refreshing = true
        if (checking) {
            again = again || force
            return
        }
        checking = true
        machine.scope.launch {
            try {
                check(connection, force)
                while (again && machine.connection === connection) {
                    again = false
                    check(connection, true)
                }
            } finally {
                again = false
                checking = false
                refreshing = false
            }
        }
    }

    private suspend fun check(connection: Connected, force: Boolean) {
        val started = version
        val result = machine.actions.links(connection, refreshLinks(session, force))
        if (machine.connection !== connection) return
        when (result) {
            is SessionResult.Success -> {
                unreadable.clear()
                result.value.problems.forEach { problem ->
                    problem.key?.let { unreadable[it] = problem }
                }
                accept(result.value.links, started)
                if (stale) readAgain()
            }
            is SessionResult.Failure -> failure = result.message
        }
    }

    fun settleNotes() {
        notice = null
        undoable = null
        addFailure = null
    }

    fun dismissNotice() {
        notice = null
    }

    fun dismissUndo() {
        undoable = null
    }

    fun dismissAddFailure() {
        addFailure = null
    }

    private suspend fun <T> change(
        links: (T) -> Links?,
        call: suspend SessionActions.Writes.() -> SessionResult<T>,
    ): SessionResult<T> {
        val connection = machine.connection
        version++
        writing++
        val result =
            try {
                connection?.let { machine.actions.write(it, call) }
                    ?: SessionResult.Failure("Not connected to ${machine.name}.")
            } finally {
                writing--
                version++
            }
        val answer = (result as? SessionResult.Success)?.let { links(it.value) }
        if (answer != null && writing == 0 && machine.connection === connection)
            accept(answer, version)
        else stale = true
        return result
    }

    private fun settle() {
        if (stale) readAgain()
    }

    fun unlink(link: SessionLink) {
        if (busy(link.key)) return
        removing[link.key] = Unit
        notice = null
        undoable = link
        val job =
            machine.scope.async(start = CoroutineStart.LAZY) {
                val result = change({ it }) { changeLinks(removeLink(session, link.key)) }
                when (result) {
                    is SessionResult.Success -> read = read?.without(setOf(link.key))
                    is SessionResult.Failure -> {
                        if (undoable?.key == link.key) undoable = null
                        notice = "Could not unlink #${link.number}. ${result.message}"
                    }
                }
                removing.remove(link.key)
                settle()
                result is SessionResult.Success
            }
        removal = job
        job.start()
    }

    /** Links [undoable] again, and watches it again if it was watched. */
    fun undo() {
        val link = undoable ?: return
        val unlinked = removal
        undoable = null
        machine.scope.launch {
            if (unlinked?.await() == false) return@launch
            val target = LinkTarget.Number(link.number, link.repository)
            val result = change({ it.links }) { changeLinks(addLink(session, target)) }
            if (result is SessionResult.Failure)
                notice = "Could not link #${link.number} again. ${result.message}"
            settle()
            if (result is SessionResult.Success && link is PullLink && link.watch?.on == true)
                watch(link, true)
        }
    }

    /** Links the number or address in [text], and calls [added] once the server has it. */
    fun add(text: String, added: (LinkKey?) -> Unit) {
        if (adding) return
        val target = linkTarget(text)
        if (target == null) {
            addFailure = "Enter a number, or the address of a pull request or an issue."
            return
        }
        addFailure = null
        adding = true
        machine.scope.launch {
            try {
                when (val result = change({ it.links }) { changeLinks(addLink(session, target)) }) {
                    is SessionResult.Success -> added(result.value.added)
                    is SessionResult.Failure -> addFailure = result.message
                }
            } finally {
                adding = false
            }
            settle()
        }
    }

    fun watch(link: PullLink, on: Boolean) {
        if (busy(link.key)) return
        watching[link.key] = Unit
        notice = null
        machine.scope.launch {
            try {
                val result =
                    change<WatchResult>({ null }) {
                        watch(session, link.repository.onForge, link.number.toLong(), on)
                    }
                when (result) {
                    is SessionResult.Success -> read = read?.let { all ->
                            all.copy(
                                pulls =
                                    all.pulls.map {
                                        if (it.key == link.key) it.copy(watch = result.value.watch)
                                        else it
                                    }
                            )
                        }
                    is SessionResult.Failure ->
                        notice =
                            "Could not change whether you watch #${link.number}. ${result.watchMessage()}"
                }
            } finally {
                watching.remove(link.key)
            }
            settle()
        }
    }
}

/** The links of [session], kept up to date while they are shown. */
@Composable
internal fun rememberLinkBook(machine: MachineSessions, session: String): LinkBook {
    val book = remember(machine, session) { machine.links.book(session) }
    DisposableEffect(book) {
        val hide = book.show()
        onDispose { hide() }
    }
    return book
}
