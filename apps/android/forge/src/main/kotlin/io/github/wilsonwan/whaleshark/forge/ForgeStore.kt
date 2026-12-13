package io.github.wilsonwan.whaleshark.forge

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.connection.cutMessage
import io.github.wilsonwan.whaleshark.connection.serverText
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.*
import io.github.wilsonwan.whaleshark.sessions.SessionResult.Failure
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

data class BrowserList(
    val filter: ForgeFilter = ForgeFilter(),
    val page: ForgePage? = null,
    val scrollRevision: Long = 0,
)

enum class Part {
    ACCOUNT,
    LIST,
    DETAIL,
    COMMENTS,
    EXPAND,
    CHOICES,
    START,
}

val ForgePage.incomplete
    get() = next != null || capped || unreadable > 0 || total > items.size

data class Browser(
    val tab: ForgeTab,
    val login: String? = null,
    val repository: ForgeRepository? = null,
    val lists: Map<ForgeTab, BrowserList> = emptyMap(),
    val item: String? = null,
    val detail: ForgeDetail? = null,
    val staleSummary: ForgeRow? = null,
    val expanded: ForgeComment? = null,
    val overflow: Boolean = false,
    val choices: ForgeChoices? = null,
    val busy: Set<Part> = emptySet(),
    val errors: Map<Part, Failure> = emptyMap(),
    val retired: Boolean = false,
    val version: Long = 0,
) {
    val list
        get() = lists[tab] ?: BrowserList()

    val row
        get() = list.page?.items?.find { it.key == item } ?: staleSummary

    val moreComments
        get() = detail?.commentPage?.let { it.next != null && it.items.size < 200 } == true
}

class ForgeStore(
    private val link: MachineLink,
    private val actions: SessionActions,
    parent: CoroutineScope,
    val project: String,
    tab: ForgeTab = ForgeTab.PULLS,
    restored: String? = null,
) : AutoCloseable {
    private val scope = parent + SupervisorJob(parent.coroutineContext.job)
    private val directory
        get() = link.directory.snapshot.value

    private val key = EntityKey("project", project)
    private val entity = directory.entities[key]
    private val epoch = directory.cursor?.epoch
    private val target = FileTarget.Project(project)
    private val connection
        get() = link.state.value as? Connected

    private val mutable =
        MutableStateFlow(
            Browser(
                tab,
                item =
                    restored?.takeIf {
                        if (tab == ForgeTab.RUNS)
                            it.codePointCount(0, it.length) in 1..40 && it.none(Char::isISOControl)
                        else it.toIntOrNull()?.let { n -> n > 0 && n.toString() == it } == true
                    },
            )
        )
    val state = mutable.asStateFlow()
    private var view: Browser
        get() = mutable.value
        set(value) {
            mutable.value = value
        }

    private var search: Job? = null
    private val jobs = mutableMapOf<Part, Job>()
    private val retries = mutableMapOf<Part, () -> Unit>()
    private var source = connection
    private var login: String? = null
    private var revision = 0L

    init {
        if (!current()) close()
        else {
            scope.launch {
                combine(link.directory.snapshot, link.state, ::Pair).collect {
                    if (!current()) close()
                    else if (connection !== source) {
                        source = connection
                        invalidate()
                        view = view.copy(login = null)
                    }
                }
            }
            if (connection != null) account(false) { reload(false) }
        }
    }

    fun current(): Boolean {
        val snapshot = directory
        return scope.isActive &&
            epoch != null &&
            snapshot.cursor?.epoch == epoch &&
            entity != null &&
            snapshot.entities[key] == entity &&
            '\u0000' !in project
    }

    private fun invalidate(keepListError: Boolean = false) {
        search?.cancel()
        search = null
        jobs.values.forEach { it.cancel() }
        jobs.clear()
        val errors = if (keepListError) view.errors.filterKeys { it == Part.LIST } else emptyMap()
        retries.keys.retainAll(errors.keys)
        view = view.copy(busy = emptySet(), errors = errors, version = ++revision)
    }

    override fun close() {
        scope.cancel()
        jobs.clear()
        retries.clear()
        view = Browser(view.tab, retired = true)
    }

    private fun <T> read(part: Part, call: SessionCall<T>, again: () -> Unit, accept: (T) -> Unit) {
        val captured = connection ?: return
        val version = view.version
        if (!current() || source !== captured) return
        jobs.remove(part)?.cancel()
        retries.remove(part)
        view = view.copy(busy = view.busy + part, errors = view.errors - part)
        val pending =
            scope.launch(start = CoroutineStart.LAZY) {
                fun eligible() =
                    isActive &&
                        current() &&
                        captured === connection &&
                        version == state.value.version
                val result = actions.forge(captured, call, ::eligible)
                if (!eligible()) return@launch
                jobs.remove(part)
                view = view.copy(busy = view.busy - part)
                if (!eligible()) return@launch
                when (result) {
                    is SessionResult.Success -> accept(result.value)
                    is Failure -> {
                        if (result.code == "invalid_params" && "cursor" in call.params) {
                            if (part == Part.LIST) page()
                            else {
                                invalidate(keepListError = true)
                                issue(checkNotNull(view.detail).number, true)
                            }
                            return@launch
                        }
                        retries[part] = again
                        view = view.copy(errors = view.errors + (part to result))
                    }
                }
            }
        jobs[part] = pending
        pending.start()
    }

    private fun account(refresh: Boolean, then: () -> Unit) {
        read(Part.ACCOUNT, forgeAccount(true.takeIf { refresh }), { account(true, then) }) { account
            ->
            val next = account.login
            if (next == null) {
                retries[Part.ACCOUNT] = { account(true, then) }
                val message =
                    cutMessage(serverText(checkNotNull(account.message))).replace('\n', ' ')
                view =
                    view.copy(
                        login = null,
                        errors = view.errors + (Part.ACCOUNT to Failure(message)),
                    )
            } else {
                val changed = login != null && login != next
                login = next
                if (changed) {
                    invalidate()
                    view = Browser(view.tab, login = next, version = revision)
                    page(refresh = true)
                } else {
                    view = view.copy(login = next)
                    then()
                }
            }
        }
    }

    fun retry(part: Part) {
        val failure = view.errors[part] ?: return
        val repeat = retries[part] ?: return
        if (part != Part.ACCOUNT && failure.code in setOf("forge_unavailable", "forge_signed_out"))
            account(true, repeat)
        else repeat()
    }

    fun refresh() {
        if (connection == null) return
        invalidate()
        account(true) { reload(true) }
    }

    private fun reload(refresh: Boolean) {
        if (refresh || view.list.page == null) page(refresh = refresh)
        if (view.tab == ForgeTab.ISSUES) view.item?.toIntOrNull()?.let { issue(it, refresh) }
        if (refresh && view.choices != null) choices(true)
    }

    fun select(tab: ForgeTab) {
        if (view.tab == tab && view.item == null || connection == null) return
        invalidate()
        view =
            view.copy(
                tab = tab,
                item = null,
                detail = null,
                expanded = null,
                overflow = false,
                staleSummary = null,
            )
        show()
    }

    private fun show() {
        if (view.login == null) account(false) { reload(false) } else reload(false)
    }

    fun filter(value: ForgeFilter, typing: Boolean = false) {
        if (
            connection == null ||
                view.login == null ||
                runCatching { value.json(view.tab) }.isFailure
        )
            return
        if (value == view.list.filter && (typing || search == null)) return
        invalidate()
        val list = BrowserList(value, scrollRevision = revision)
        view =
            view.copy(
                lists = view.lists + (view.tab to list),
                item = null,
                detail = null,
                expanded = null,
                overflow = false,
                staleSummary = null,
            )
        if (typing)
            search = scope.launch {
                delay(400)
                search = null
                page()
            }
        else page()
    }

    fun search(text: String, immediate: Boolean = false) {
        if (view.tab != ForgeTab.RUNS) filter(view.list.filter.copy(query = text), !immediate)
    }

    fun choices(refresh: Boolean = false) {
        if (view.tab == ForgeTab.RUNS || view.login == null || Part.CHOICES in view.busy) return
        if (refresh || view.choices == null)
            read(
                Part.CHOICES,
                forgeChoices(target, true.takeIf { refresh }),
                { choices(refresh) },
            ) {
                view = view.copy(choices = it)
            }
    }

    private fun repository(next: ForgeRepository): Boolean {
        val changed = view.repository != null && next != view.repository
        if (changed) {
            invalidate()
            view =
                Browser(
                    view.tab,
                    login = view.login,
                    repository = next,
                    version = revision,
                    lists =
                        mapOf(view.tab to view.list.copy(page = null, scrollRevision = revision)),
                )
        } else view = view.copy(repository = next)
        return changed
    }

    fun more() {
        if (Part.LIST in view.busy || view.login == null) return
        view.list.page?.next?.let { page(it) }
    }

    private fun page(cursor: String? = null, refresh: Boolean = false) {
        val list = view.list
        val previous = list.page.takeIf { cursor != null }
        val call = forgeList(target, view.tab, list.filter, cursor, 30, true.takeIf { refresh })
        read(Part.LIST, call, { page(cursor, refresh) }) { result ->
            if (repository(result.repository) && cursor != null) {
                page()
                return@read
            }
            val skipped = (previous?.unreadable ?: 0) + result.unreadable
            val remaining =
                maxOf(previous?.items?.size ?: 0, (1000 - skipped).coerceAtLeast(0).toInt())
            val items = ((previous?.items ?: emptyList()) + result.items).take(remaining)
            val page =
                result.copy(
                    items = items,
                    unreadable = skipped,
                    capped = result.capped || previous?.capped == true,
                    next = result.next.takeIf { items.size + skipped < 1000 },
                )
            val stale =
                if (
                    view.tab != ForgeTab.ISSUES &&
                        page.incomplete &&
                        view.item != null &&
                        items.none { it.key == view.item }
                )
                    view.row
                else null
            view =
                view.copy(
                    lists = view.lists + (view.tab to list.copy(page = page)),
                    staleSummary = stale,
                )
        }
    }

    fun open(id: String) {
        if (view.login == null || connection == null) return
        if (view.tab == ForgeTab.ISSUES) {
            if ((id.toIntOrNull() ?: 0) <= 0) return
        } else if (view.list.page?.items?.none { it.key == id } != false) return
        invalidate(keepListError = true)
        view =
            view.copy(
                item = id,
                detail = null,
                expanded = null,
                overflow = false,
                staleSummary = null,
            )
        if (view.tab == ForgeTab.ISSUES) issue(id.toInt(), false)
    }

    fun back(): Boolean {
        if (view.item == null) return false
        invalidate(keepListError = true)
        view =
            view.copy(
                item = null,
                detail = null,
                expanded = null,
                overflow = false,
                staleSummary = null,
            )
        if (view.list.page == null && Part.LIST !in view.errors) show()
        return true
    }

    private fun issue(number: Int, refresh: Boolean) {
        val superseded = setOf(Part.COMMENTS, Part.EXPAND, Part.START)
        for (part in superseded) {
            jobs.remove(part)?.cancel()
            retries.remove(part)
        }
        view = view.copy(busy = view.busy - superseded, errors = view.errors - superseded)
        read(
            Part.DETAIL,
            forgeIssue(target, number, true.takeIf { refresh }),
            { issue(number, refresh) },
        ) { result ->
            if (repository(result.repository)) {
                page()
                return@read
            }
            if (result.issue.number == number)
                view =
                    view.copy(
                        detail = result.issue,
                        expanded = null,
                        overflow = false,
                        staleSummary = null,
                    )
            else {
                retries[Part.DETAIL] = { issue(number, true) }
                view =
                    view.copy(
                        errors = view.errors + (Part.DETAIL to Failure("The issue number changed."))
                    )
            }
        }
    }

    fun comments() {
        val detail = view.detail ?: return
        val first = detail.commentPage
        if (!view.moreComments || Part.COMMENTS in view.busy || Part.DETAIL in view.busy) return
        read(Part.COMMENTS, forgeComments(target, detail.number, first.next), ::comments) { result
            ->
            val items = first.items + result.items
            val combined = ForgeComments(items.take(200), result.next)
            view =
                view.copy(detail = detail.copy(commentPage = combined), overflow = items.size > 200)
        }
    }

    fun expand(id: String) {
        if (
            Part.DETAIL in view.busy ||
                view.detail?.commentPage?.items?.none { it.id == id && it.cut } != false
        )
            return
        read(Part.EXPAND, forgeComment(target, id), { expand(id) }) { result ->
            if (result.comment.id == id) view = view.copy(expanded = result.comment)
            else {
                retries[Part.EXPAND] = { expand(id) }
                view =
                    view.copy(
                        errors = view.errors + (Part.EXPAND to Failure("The comment changed."))
                    )
            }
        }
    }

    fun prepare(ready: (String) -> Unit) {
        val number = view.detail?.number ?: return
        if (Part.DETAIL in view.busy || Part.START in view.busy || view.login == null) return
        read(Part.START, forgeStartText(target, number, "issue"), { prepare(ready) }) {
            ready(it.text)
        }
    }
}
