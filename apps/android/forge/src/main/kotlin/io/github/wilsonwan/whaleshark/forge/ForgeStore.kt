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
    FILES,
    DIFF,
    RUN,
    LOG,
    MATCHES,
    RELATED,
}

val ForgePage.incomplete
    get() = next != null || capped || unreadable > 0 || total > items.size

data class Browser(
    val tab: ForgeTab,
    val login: String? = null,
    val repository: ForgeRepository? = null,
    val lists: Map<ForgeTab, BrowserList> = emptyMap(),
    val item: String? = null,
    val selection: Selection = Selection(),
    val detail: ForgeDetail? = null,
    val staleSummary: ForgeRow? = null,
    val expanded: ForgeComment? = null,
    val overflow: Boolean = false,
    val choices: ForgeChoices? = null,
    val busy: Set<Part> = emptySet(),
    val errors: Map<Part, Failure> = emptyMap(),
    val retired: Boolean = false,
    val version: Long = 0,
    val question: Submission? = null,
    val form: ForgeForm? = null,
    val full: Boolean = false,
    val related: ForgePage? = null,
    val stale: Boolean = false,
    val notice: String? = null,
    /** Whether the server is too old for what [notice] tells about. */
    val tooOld: Boolean = false,
    val visit: Long = 0,
    val pullDirectorySeq: Long = 0,
    val leaving: Boolean = false,
    val anchor: Anchor? = null,
    val inspected: String? = null,
    val restoreThread: String? = null,
    val proposalRevision: Long = 0,
) {
    val list
        get() = lists[tab] ?: BrowserList()

    val row
        get() = list.page?.items?.find { it.key == item } ?: staleSummary

    val commentPage
        get() = detail?.commentPage ?: selection.pull?.commentPage

    val wrongKind
        get() =
            if (selection.redirected || errors[Part.DETAIL]?.code != "not_found") null
            else
                when {
                    tab == ForgeTab.ISSUES &&
                        errors[Part.DETAIL]?.message == "#$item is a pull request." ->
                        ForgeTab.PULLS
                    tab == ForgeTab.PULLS &&
                        errors[Part.DETAIL]?.message == "#$item is an issue." -> ForgeTab.ISSUES
                    else -> null
                }

    val moreComments
        get() = commentPage?.let { it.next != null && it.items.size < 200 } == true
}

class ForgeStore(
    internal val link: MachineLink,
    private val actions: SessionActions,
    parent: CoroutineScope,
    val project: String,
    tab: ForgeTab = ForgeTab.PULLS,
    restored: String? = null,
    val work: ForgeWork = ForgeWork(),
    private val answer: ConversationPull? = null,
) : AutoCloseable {
    private val owner = parent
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
            val q = value.question
            mutable.value =
                if (
                    q != null &&
                        (q.issue !== value.detail ||
                            q.pull !== value.selection.pull ||
                            q.run !== value.selection.run ||
                            q.form.place != place(value))
                )
                    value.copy(question = null)
                else value
        }

    private var selected: Selection
        get() = view.selection
        set(value) {
            view = view.copy(selection = value)
        }

    private var search: Job? = null
    private val changedWhileLoading = mutableSetOf<ForgeRepository>()
    private val jobs = mutableMapOf<Part, Job>()
    private val retries = mutableMapOf<Part, () -> Unit>()
    @Volatile private var source = connection
    private var login: String? = null
    private var revision = 0L

    init {
        if (!current()) close()
        else {
            work.stores += this
            scope.launch {
                combine(link.directory.snapshot, link.state, ::Pair).collect {
                    if (!current()) close()
                    else if (connection !== source) {
                        source = connection
                        invalidate()
                        view =
                            view.copy(
                                login = null,
                                stale = true,
                                lists =
                                    view.lists.mapValues { (tab, list) ->
                                        if (tab == view.tab) list else list.copy(page = null)
                                    },
                                choices = null,
                                related = null,
                            )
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
            project.codePointCount(0, project.length) in 1..200 &&
            snapshot.entities[key] == entity &&
            '\u0000' !in project
    }

    private fun invalidate(keepListError: Boolean = false) {
        departure = null
        view = view.copy(leaving = false, anchor = null)
        search?.cancel()
        search = null
        jobs.values.forEach { it.cancel() }
        jobs.clear()
        changedWhileLoading.clear()
        val errors = if (keepListError) view.errors.filterKeys { it == Part.LIST } else emptyMap()
        retries.keys.retainAll(errors.keys)
        view = view.copy(busy = emptySet(), errors = errors, version = ++revision, question = null)
    }

    override fun close() {
        work.retire(link)
        work.stores -= this
        scope.cancel()
        jobs.clear()
        retries.clear()
        view = Browser(view.tab, retired = true)
    }

    @Volatile private var foreground: (() -> Boolean)? = null

    fun foreground(check: (() -> Boolean)?) {
        foreground = check
        dismissQuestion()
        if (view.leaving) answerLeave(false)
    }

    fun watchGuard(shown: Browser, id: String): () -> Boolean {
        val check = foreground
        return {
            check != null && check === foreground && check() && watchView(shown, id)
        }
    }

    fun watchView(shown: Browser, id: String): Boolean {
        val now = state.value
        return ready(now) &&
            !now.leaving &&
            shown.version == now.version &&
            shown.visit == now.visit &&
            shown.repository == now.repository &&
            shown.selection.pull === now.selection.pull &&
            now.selection.runId == null &&
            now.selection.pull?.summary?.let {
                id in it.sessions && it.state in setOf("open", "draft")
            } == true
    }

    suspend fun lookupLinked(shown: Browser) {
        val pull = shown.selection.pull ?: return
        val source = connection ?: return
        val before = directory
        val ids = pull.summary.sessions.distinct().filter { before.session(it) == null }
        if (ids.isEmpty() || !current() || view.stale) return
        val result = actions.get(source, ids)
        if (
            result !is SessionResult.Success ||
                !current() ||
                connection !== source ||
                view.selection.pull !== pull ||
                view.version != shown.version ||
                view.visit != shown.visit
        )
            return
        val reply = result.value
        if (reply.epoch == epoch && reply.sessions.all { it.id in ids })
            link.directory.mergeSessions(
                reply.epoch,
                before.reset,
                reply.sessions.filter { directory.session(it.id) == null },
            )
    }

    fun place(browser: Browser = view): Place? {
        val destination =
            ForgeDestination(
                project,
                browser.repository ?: return null,
                browser.login ?: return null,
            )
        if (!destination.valid) return null
        val run = browser.selection.run
        return Place(
            link,
            epoch ?: return null,
            (entity?.data as? EntityData.Project)?.path ?: return null,
            destination,
            if (run != null) ForgeTab.RUNS else browser.tab,
            run?.summary?.id ?: browser.item,
        )
    }

    fun ready(browser: Browser = view): Boolean {
        if (
            !current() ||
                browser.stale ||
                source !== connection ||
                connection == null ||
                link in work.cooldown.value
        )
            return false
        val required = if (browser.item == null) Part.LIST else Part.DETAIL
        return listOf(Part.ACCOUNT, required, Part.RUN).none {
            it in browser.busy || it in browser.errors
        } && place(browser) != null
    }

    private fun leaveForm(notice: String? = null) {
        cancel(Part.RELATED)
        view =
            view.copy(
                form = null,
                question = null,
                related = null,
                notice = notice,
                visit = view.visit + 1,
                full = false,
            )
    }

    fun cancelForm(discard: Boolean = false) {
        val form = view.form
        if (form != null && (discard || form.action == ForgeOperation.REVERT)) {
            if (work.pending.value.any { it.conflicts(form.place) }) return
            if (discard) work.discard(form)
        }
        leaveForm()
        view = view.copy(restoreThread = form?.key?.thread)
    }

    fun restoredThread() {
        view = view.copy(restoreThread = null)
    }

    private var departure: (() -> Unit)? = null

    private fun guardLeave(leave: () -> Unit): Boolean {
        val review = work.pendingReview ?: return false
        val there = review.place
        if (
            there.machine !== link ||
                there.destination.project != project ||
                view.tab != ForgeTab.PULLS ||
                there.item != view.item ||
                there.destination.repository != view.repository ||
                there.destination.login != login
        )
            return false
        if (departure == null) {
            val version = view.version
            departure = {
                if (
                    current() &&
                        version == view.version &&
                        work.pendingReview === review &&
                        work.pending.value.none { it.conflicts(there) }
                ) {
                    work.discard(review)
                    leave()
                }
            }
            view = view.copy(leaving = true, question = null)
        }
        return true
    }

    fun leaving(leave: () -> Unit) {
        if (!guardLeave(leave)) leave()
    }

    fun answerLeave(discard: Boolean) {
        val action = departure
        departure = null
        view = view.copy(leaving = false)
        if (discard) action?.invoke()
    }

    fun canChoose(shown: Browser): Boolean {
        val patch = shown.selection.diff ?: return false
        return ready(shown) &&
            !shown.leaving &&
            shown.form == null &&
            shown.question == null &&
            shown.selection.since == null &&
            patch.hidden == null &&
            patch.diff.path == shown.selection.path &&
            Part.DIFF !in shown.busy &&
            Part.DIFF !in shown.errors
    }

    fun choose(shown: Browser, side: String, line: Long, extend: Boolean = false) {
        if (view !== shown || !canChoose(shown)) return
        val anchor = shown.lineAnchor(side, line, extend) ?: return
        view = view.copy(anchor = anchor)
    }

    fun pend(form: ForgeForm) {
        if (
            view.form !== form ||
                work.drafts.value[form.key] !== form ||
                form.action != ForgeOperation.LINE ||
                !ready() ||
                form.place != place() ||
                form.problem(view) != null ||
                work.pending.value.any { it.conflicts(form.place) }
        )
            return
        val key = FormKey(form.place, ForgeOperation.REVIEW)
        work.matchReviews(form.place)
        val review = work.drafts.value[key] ?: ForgeForm(key, commit = form.commit)
        val other = work.pendingReview
        val warning =
            when {
                other != null && other.key != key ->
                    "Return to the pending review in ${other.place.destination.project} · ${other.place.destination.repository.owner}/${other.place.destination.repository.name} #${other.number}."
                review.sent -> "Check the previous review before starting another."
                review.commit != form.commit -> "Compare the pending review with this head first."
                review.lines.size >= 50 -> "A review takes up to 50 comments."
                else -> null
            }
        if (warning != null) {
            view = view.copy(notice = warning, tooOld = false)
            return
        }
        val line =
            PendingLine(checkNotNull(form.commit), ReviewLine(checkNotNull(form.anchor), form.body))
        work.save(review.copy(lines = review.lines + line)) ?: return
        work.discard(form)
        leaveForm("Added to the pending review.")
        view = view.copy(anchor = null)
    }

    fun begin(
        action: ForgeOperation,
        shown: Browser,
        child: Int? = null,
        thread: String? = null,
        reviewer: String? = null,
    ) {
        val here = place() ?: return
        if (
            view !== shown ||
                !ready() ||
                shown.leaving ||
                (if (here.tab == ForgeTab.PULLS)
                    selected.pull?.offers(action, thread) != true ||
                        action == ForgeOperation.LINE && view.anchor == null
                else !view.offers(action)) ||
                work.pending.value.any { it.conflicts(here) } ||
                view.question != null ||
                view.form != null
        )
            return
        val key = FormKey(here, action, thread)
        if (work.reversed(key)) return
        work.matchReviews(here)
        val pull = selected.pull?.takeIf { here.tab == ForgeTab.PULLS }
        val head = pull?.summary?.headCommit
        val issue = view.detail
        val draft =
            work.drafts.value[key]
                ?: if (pull != null)
                    when (action) {
                        ForgeOperation.EDIT ->
                            ForgeForm(
                                key,
                                Original(pull),
                                pull.summary.title,
                                if (pull.cut) "" else pull.body,
                            )
                        ForgeOperation.AGAIN,
                        ForgeOperation.WITHDRAW ->
                            ForgeForm(key, reviewers = listOf(reviewer ?: return))
                        ForgeOperation.REVERT -> {
                            val title = "Revert \"${pull.summary.title}\""
                            ForgeForm(
                                key,
                                title =
                                    title.takeIf(::forgeTitle) ?: "Revert #${pull.summary.number}",
                                body = "Reverts #${pull.summary.number}.",
                            )
                        }
                        ForgeOperation.LINE -> ForgeForm(key, commit = head, anchor = view.anchor)
                        ForgeOperation.MERGE ->
                            ForgeForm(
                                key,
                                commit = head,
                                method =
                                    work.mergeMethods[here.copy(item = null)]
                                        ?.takeIf { it in pull.mergeMethods }
                                        .orEmpty(),
                            )
                        ForgeOperation.REVIEW,
                        ForgeOperation.UPDATE,
                        ForgeOperation.ENABLE -> ForgeForm(key, commit = head)
                        else -> ForgeForm(key)
                    }
                else
                    when (action) {
                        ForgeOperation.EDIT ->
                            ForgeForm(
                                key,
                                Original(checkNotNull(issue)),
                                issue.title,
                                if (issue.cut) "" else issue.body,
                            )
                        ForgeOperation.LABELS ->
                            ForgeForm(
                                key,
                                originalField = checkNotNull(issue).fieldValues(action),
                                labels =
                                    if (issue.labelsMore) emptyList()
                                    else issue.labels.map { it.name },
                                complete = !issue.labelsMore,
                            )
                        ForgeOperation.ASSIGNEES ->
                            ForgeForm(
                                key,
                                originalField = checkNotNull(issue).fieldValues(action),
                                assignees =
                                    if (issue.assigneesMore) emptyList()
                                    else issue.assignees.map { it.login },
                                complete = !issue.assigneesMore,
                            )
                        ForgeOperation.MILESTONE ->
                            ForgeForm(
                                key,
                                originalField = checkNotNull(issue).fieldValues(action),
                                milestone = issue.milestone?.number?.toString().orEmpty(),
                            )
                        ForgeOperation.APPROVE_RUN ->
                            ForgeForm(key, commit = checkNotNull(selected.run).summary.headCommit)
                        ForgeOperation.REMOVE -> {
                            if (issue?.subIssueItems?.none { it.number == child } != false) return
                            ForgeForm(key, related = child.toString())
                        }
                        else -> ForgeForm(key)
                    }
        if (!draft.needsDraft) {
            prepareWrite(draft)
            return
        }
        val form = work.drafts.value[key] ?: work.save(draft)
        view =
            view.copy(
                form = form,
                full = form == null,
                notice = null,
                tooOld = false,
                visit = view.visit + 1,
            )
        if (
            form != null &&
                action in
                    setOf(
                        ForgeOperation.CREATE,
                        ForgeOperation.LABELS,
                        ForgeOperation.ASSIGNEES,
                        ForgeOperation.ASK,
                        ForgeOperation.MILESTONE,
                    )
        )
            choices()
    }

    fun update(old: ForgeForm, value: ForgeForm) {
        if (view.form !== old || work.drafts.value[old.key] !== old || old.key != value.key) return
        if (old.searches["issue"] != value.searches["issue"]) {
            cancel(Part.RELATED)
            view = view.copy(related = null)
        }
        if (old.sent || old == value) return
        if (old.place.tab == ForgeTab.PULLS) {
            if (old.commit != value.commit) {
                if (
                    value.commit == null ||
                        value.commit != selected.pull?.summary?.headCommit ||
                        !ready()
                )
                    return
                if (old.action == ForgeOperation.REVIEW && view.inspected != value.commit) return
                if (old.action == ForgeOperation.LINE && value.anchor != view.anchor) return
                if (
                    old.action in setOf(ForgeOperation.MERGE, ForgeOperation.ENABLE) &&
                        value.method.isNotEmpty()
                )
                    return
            }
            if (old.anchor != value.anchor && (value.anchor == null || value.anchor != view.anchor))
                return
            if (
                (old.action == ForgeOperation.REVERT || old.lines != value.lines) &&
                    work.pending.value.any { it.conflicts(old.place) }
            )
                return
            if (
                value.lines.any { next ->
                    old.lines.none {
                        it.commit == next.commit && it.line.anchor == next.line.anchor
                    } &&
                        (next.line.anchor != view.anchor ||
                            next.commit != selected.pull?.summary?.headCommit)
                }
            )
                return
        }
        val saved = work.save(value.copy(protectedWrites = old.protectedWrites)) ?: return
        view = view.copy(form = saved, question = null)
    }

    fun related(form: ForgeForm) {
        if (view.form !== form || !ready() || place() != form.place) return
        val query = form.searches["issue"].orEmpty()
        val call =
            forgeList(
                target,
                ForgeTab.ISSUES,
                ForgeFilter(query = query, state = "all"),
                limit = 30,
            )
        read(Part.RELATED, call, { view.form?.let(::related) }) { page ->
            if (page.repository == form.place.destination.repository && view.form?.key == form.key)
                view =
                    view.copy(
                        related = page.copy(items = page.items.filter { it.key != form.place.item })
                    )
            else {
                invalidate()
                view = view.copy(stale = true, related = null)
                problem(Part.RELATED, "The repository changed.", ::refresh)
            }
        }
    }

    fun dismissQuestion() {
        if (view.question != null) view = view.copy(question = null, visit = view.visit + 1)
    }

    fun submit(form: ForgeForm, shown: Browser = view) {
        if (shown !== view) return
        if (!form.needsDraft) return
        prepareWrite(form)
    }

    private fun prepareWrite(form: ForgeForm) {
        val check = foreground ?: return
        val captured = connection ?: return
        if (!check()) {
            view =
                view.copy(
                    notice = "Unlock the phone and return to the forge. Nothing was sent.",
                    tooOld = false,
                )
            return
        }
        if (work.pending.value.any { it.conflicts(form.place) } || view.question != null) return
        fun submission() =
            Submission(
                form,
                captured,
                view.version,
                view.detail,
                selected.run,
                check,
                view.visit,
                selected.pull,
            )
        val request = submission()
        if (!eligible(request, beforeCheck = true)) return
        if (form.originalField != null) {
            issue(checkNotNull(form.number), true) {
                if (view.visit != request.visit || view.version != request.version) return@issue
                val refreshed = submission()
                if (eligible(refreshed)) dispatch(refreshed)
            }
            return
        }
        if (form.action == ForgeOperation.MERGE) {
            selected = selected.copy(retryMerge = false)
            loadItem(true) {
                if (view.visit != request.visit || view.version != request.version) return@loadItem
                val refreshed = submission()
                if (eligible(refreshed)) view = view.copy(question = refreshed)
                else if (selected.pull?.summary?.mergeable == "unknown" && view.form === form)
                    selected = selected.copy(retryMerge = true)
            }
            return
        }
        if (form.action.question) view = view.copy(question = request) else dispatch(request)
    }

    fun confirm(request: Submission) {
        if (view.question !== request) return
        view = view.copy(question = null)
        if (eligible(request)) dispatch(request)
        else
            view = view.copy(notice = "The confirmation expired. Nothing was sent.", tooOld = false)
    }

    internal fun eligible(
        request: Submission,
        shown: Browser = view,
        beforeCheck: Boolean = false,
    ): Boolean {
        val form = request.form
        return request.foreground === foreground &&
            request.foreground() &&
            request.connection === connection &&
            request.version == shown.version &&
            request.visit == shown.visit &&
            ready(shown) &&
            place(shown) == form.place &&
            request.issue === shown.detail &&
            request.run === shown.selection.run &&
            request.pull === shown.selection.pull &&
            !shown.leaving &&
            (form.place.tab == ForgeTab.PULLS || shown.offers(form.action)) &&
            (!form.needsDraft || shown.form === form && work.drafts.value[form.key] === form) &&
            (beforeCheck ||
                form.action != ForgeOperation.MERGE ||
                request.pull?.summary?.mergeable in setOf("clean", "unstable")) &&
            form.problem(shown) == null
    }

    private fun dispatch(request: Submission) {
        val form = request.form
        if (work.pending.value.any { it.conflicts(form.place) }) return
        val call = form.request(request)
        val gesture = form.key to call.params
        if (gesture in work.recent) return
        work.start(form)
        view = view.copy(notice = null, tooOld = false)
        owner.launch {
            try {
                val result =
                    actions.write(request.connection) {
                        if (eligible(request)) forgeWrite(call) else null
                    }
                if (result != null) {
                    work.wrote(project)
                    work.recent.add(gesture)
                    owner.launch(start = CoroutineStart.UNDISPATCHED) {
                        try {
                            delay(400)
                        } finally {
                            work.recent.remove(gesture)
                        }
                    }
                }
                finish(request, result)
            } finally {
                work.finish(form.place)
            }
        }
    }

    private fun finish(request: Submission, result: SessionResult<ForgeChange>?) {
        val form = request.form
        val here = form.place
        if (!here.current()) return
        val failure = result as? Failure
        val change = (result as? SessionResult.Success)?.value
        val commented =
            form.action == ForgeOperation.CLOSE &&
                failure?.message?.startsWith("Commented. ") == true
        val conflict = failure?.code == "forge_conflict"
        val advice = failure?.message.orEmpty().removePrefix("Commented. ")
        val created =
            if (form.action == ForgeOperation.CREATE)
                Regex("""^Created issue #([1-9][0-9]{0,9})[.] Load it again[.]""")
                    .find(advice)
                    ?.groupValues
                    ?.get(1)
                    ?.toIntOrNull()
            else null
        val confirmed =
            change != null ||
                form.action == ForgeOperation.LINE &&
                    advice.startsWith("Posted the line comment. Load the pull request again.") ||
                created != null ||
                when (form.action) {
                    ForgeOperation.EDIT -> advice.startsWith("Edited the issue. Load it again.")
                    ForgeOperation.CLOSE,
                    ForgeOperation.REOPEN ->
                        advice.startsWith("Changed the issue state. Load it again.")
                    ForgeOperation.CANCEL -> advice.startsWith("GitHub accepted the cancellation.")
                    ForgeOperation.ALL,
                    ForgeOperation.FAILED -> advice.startsWith("GitHub accepted the rerun.")
                    ForgeOperation.LABELS,
                    ForgeOperation.ASSIGNEES,
                    ForgeOperation.MILESTONE ->
                        advice.startsWith("GitHub accepted the request. Load the issue again.")
                    else -> false
                }
        val uncertain =
            failure?.replyLost == true ||
                advice.startsWith("The pull request may have merged.") ||
                advice.startsWith("The change may have happened.")
        val visiting =
            current() &&
                request.visit == view.visit &&
                view.repository == here.destination.repository &&
                (view.login == null || view.login == here.destination.login)
        val sameItem =
            visiting &&
                request.version == view.version &&
                place() == here &&
                request.connection === connection &&
                request.run === selected.run &&
                request.issue === view.detail &&
                request.pull === selected.pull
        if (uncertain) work.unanswered(form)
        val active = work.drafts.value[form.key]?.takeIf { it.draftId == form.draftId }
        val sameValue = active?.matchesSubmission(form) == true
        val same =
            sameItem &&
                (!form.needsDraft ||
                    view.form === form ||
                    here.tab == ForgeTab.PULLS && sameValue && view.form === active)
        val stillEditing =
            sameItem && here.tab == ForgeTab.PULLS && active != null && view.form === active
        if (change is Merged && same) work.mergeMethods[here.copy(item = null)] = form.method
        if (active != null) {
            val next =
                when {
                    confirmed && (active === form || here.tab == ForgeTab.PULLS && sameValue) ->
                        null
                    uncertain && (sameValue || active.lines.isNotEmpty()) ->
                        active.copy(sent = true, body = if (commented) "" else active.body)
                    here.tab == ForgeTab.PULLS && (confirmed || uncertain) ->
                        active.copy(
                            lines = if (confirmed) emptyList() else active.lines,
                            protectedWrites = active.protectedWrites + setOf(form.fingerprint()),
                        )
                    commented && active.body == form.body ->
                        active.copy(body = "", conflict = conflict)
                    conflict &&
                        form.action == ForgeOperation.EDIT &&
                        (active === form || here.tab == ForgeTab.PULLS) ->
                        active.copy(conflict = true)
                    else -> active
                }
            if (next !== active) {
                if (next == null) work.discard(active)
                val saved = next?.let(work::save)
                for (store in work.stores) if (store.view.form === active)
                    store.view = store.view.copy(form = saved, question = null)
            }
        }
        if (failure?.code == "forge_rate_limited") work.coolDown(link, owner)
        val dirty = confirmed || uncertain || commented || conflict
        if (dirty) work.changed(link, here.destination.repository, takeIf { same })
        if (!visiting || !same && !dirty && !(stillEditing && failure != null)) return
        if (change is Reverted && same) {
            view =
                view.copy(
                    visit = view.visit + 1,
                    item = change.number.toString(),
                    expanded = null,
                    overflow = false,
                    inspected = null,
                    restoreThread = null,
                    selection = Selection(),
                    notice = null,
                    stale = false,
                )
            loadItem(true)
            return
        }
        val message =
            when (change) {
                is CreatedIssue ->
                    listOfNotNull(
                            "Created issue #${change.issue.number}.",
                            change.metadataFailed,
                            change.parentFailed,
                        )
                        .joinToString("\n")
                is AcceptedRun ->
                    if (form.action == ForgeOperation.APPROVE_RUN) null
                    else if (form.action == ForgeOperation.CANCEL) "Cancellation request accepted."
                    else "Rerun request accepted."
                is ReviewRequestsChanged -> null
                is Updating -> "Updating the branch on GitHub."
                is Merged -> "PR merged." + (change.commit?.let { " $it" } ?: "")
                is Automatic ->
                    change.autoMerge.method?.let { "Automatic merging enabled · $it" }
                        ?: "Automatic merging disabled."
                is Reviewed -> "Review submitted · ${change.review.state}."
                is Posted -> "Comment posted."
                null ->
                    if (failure == null) "Nothing was sent."
                    else
                        buildString {
                            failure.code?.let { append("$it · ") }
                            append(failure.message)
                            if (failure.replyLost)
                                append(
                                    " The change may have happened. Load again before trying again."
                                )
                        }
                else -> "Change saved."
            }
        view = view.copy(notice = message, tooOld = failure?.code == "unknown_method")
        if (!same && !(stillEditing && (conflict || failure?.code == "forge_signed_out"))) return
        if (same) view = view.copy(visit = view.visit + 1)
        val createdItem = (change as? CreatedIssue)?.issue?.key ?: created?.toString()
        if (createdItem != null) view = view.copy(item = createdItem, detail = null)
        if (failure?.code == "forge_signed_out") {
            invalidate()
            view = view.copy(login = null, stale = true)
        } else if (conflict)
            account(true) {
                view = view.copy(stale = false)
                if (view.item == null) page(refresh = true) else loadItem(true)
            }
        else if (!uncertain && (confirmed || commented)) {
            view = view.copy(stale = false)
            if (selected.runId != null) run(checkNotNull(selected.runId), true) else loadItem(true)
        }
    }

    /**
     * What it has of [repository] is out of date, except for the list it shows when that [stays].
     */
    internal fun changed(repository: ForgeRepository, stays: Boolean) {
        if (view.repository == null) {
            if (view.busy.any { it == Part.LIST || it == Part.DETAIL || it == Part.RUN })
                changedWhileLoading.add(repository)
            return
        }
        if (view.repository != repository) return
        invalidate()
        view =
            view.copy(
                stale = true,
                choices = null,
                related = null,
                lists =
                    view.lists.mapValues { (tab, list) ->
                        if (stays && tab == view.tab) list else list.copy(page = null)
                    },
                staleSummary = null,
            )
    }

    private fun <T> read(part: Part, call: SessionCall<T>, again: () -> Unit, accept: (T) -> Unit) {
        val captured = connection ?: return
        val version = view.version
        if (!current() || source !== captured) return
        jobs.remove(part)?.cancel()
        retries.remove(part)
        val pending =
            scope.launch(start = CoroutineStart.LAZY) {
                fun eligible() =
                    isActive &&
                        current() &&
                        captured === connection &&
                        version == state.value.version
                val result = actions.forge(captured, call, ::eligible)
                if (!eligible()) return@launch
                view = view.copy(busy = view.busy - part)
                if (!eligible()) return@launch
                jobs.remove(part)
                when (result) {
                    is SessionResult.Success -> accept(result.value)
                    is Failure -> {
                        if (result.code == "forge_rate_limited") work.coolDown(link, owner)
                        if (result.code == "invalid_params" && "cursor" in call.params) {
                            if (part == Part.LIST) page()
                            else if (part == Part.FILES) files(refresh = true)
                            else {
                                invalidate(keepListError = true)
                                loadItem(true)
                            }
                            return@launch
                        }
                        retries[part] = again
                        view = view.copy(errors = view.errors + (part to result))
                    }
                }
            }
        jobs[part] = pending
        view = view.copy(busy = view.busy + part, errors = view.errors - part)
        pending.start()
    }

    private fun account(refresh: Boolean, then: () -> Unit) {
        read(Part.ACCOUNT, forgeAccount(true.takeIf { refresh }), { account(true, then) }) { account
            ->
            val next = account.login
            if (next == null) {
                invalidate()
                view = view.copy(choices = null, stale = true)
                leaveForm(view.notice)
                retries[Part.ACCOUNT] = ::refresh
                val message =
                    cutMessage(serverText(checkNotNull(account.message))).replace('\n', ' ')
                view =
                    view.copy(
                        login = null,
                        detail = null,
                        expanded = null,
                        overflow = false,
                        selection =
                            Selection(redirected = selected.redirected, section = selected.section),
                        errors =
                            view.errors +
                                (Part.ACCOUNT to
                                    Failure(
                                        message,
                                        "forge_signed_out".takeIf { account.state == "signed-out" },
                                    )),
                    )
            } else {
                val changed = login != null && login != next
                login = next
                if (changed) {
                    invalidate()
                    view =
                        Browser(
                            view.tab,
                            login = next,
                            version = revision,
                            visit = view.visit + 1,
                            notice = view.notice,
                        )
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
            account(true) { if (retries[part] === repeat) repeat() }
        else repeat()
    }

    private fun canReadChild() =
        current() &&
            connection != null &&
            connection === source &&
            view.login != null &&
            listOf(Part.ACCOUNT, Part.DETAIL, Part.RUN).none {
                it in view.busy || it in view.errors
            }

    private val stack = MutableStateFlow<StackDialog?>(null)
    val stackDialog = stack.asStateFlow()

    fun offersStack(pull: PullDetail) =
        GITHUB_STACK_MERGE in connection?.features.orEmpty() && pull.hasPrerequisite()

    fun dismissStack() {
        val current = stack.value
        if (current == StackDialog.Running) return
        stack.value = null
        if (current is StackDialog.Report) refresh()
    }

    fun previewStack() {
        val here = place() ?: return
        val source = connection ?: return
        val shown = view
        val pull = shown.selection.pull ?: return
        val check = foreground ?: return
        val number = pull.summary.number
        fun eligible() =
            check === foreground &&
                check() &&
                ready() &&
                connection === source &&
                view.version == shown.version &&
                view.visit == shown.visit &&
                view.selection.pull === pull &&
                view.selection.runId == null &&
                place() == here &&
                offersStack(pull)
        if (stack.value != null || !eligible()) return
        val loading = StackDialog.Loading()
        stack.value = loading
        scope.launch {
            val result =
                actions.forge(source, here.destination.previewStackMerge(number), ::eligible)
            if (stack.value !== loading) return@launch
            stack.value =
                when {
                    !eligible() -> null
                    result is Failure -> StackDialog.Report(error = result.message)
                    result is SessionResult.Success && result.value.selected == number ->
                        StackDialog.Confirm(here.destination, result.value, ::eligible)
                    else -> StackDialog.Report(error = "The selection changed. Refresh the stack.")
                }
        }
    }

    fun mergeStack(preview: StackDialog.Confirm) {
        if (stack.value !== preview) return
        val source = connection
        val here = place()
        if (source == null || here == null || !preview.eligible()) {
            stack.value = StackDialog.Report(error = "The confirmation expired. Nothing was sent.")
            return
        }
        val plan = preview.plan
        val places = plan.layers.map { here.copy(item = it.number.toString()) }
        if (!work.startStack(places)) {
            stack.value = StackDialog.Report(error = "Another change is in progress.")
            return
        }
        stack.value = StackDialog.Running
        owner.launch {
            try {
                val call = here.destination.mergeStack(plan.selected, plan)
                val result =
                    actions.write(source) { if (preview.eligible()) forgeWrite(call) else null }
                if (result != null) work.wrote(project)
                stack.value =
                    when (result) {
                        is SessionResult.Success -> StackDialog.Report(result.value.steps)
                        is Failure ->
                            StackDialog.Report(
                                error =
                                    if (result.replyLost)
                                        "Outcome uncertain. Refresh before trying again."
                                    else result.message
                            )
                        null ->
                            StackDialog.Report(
                                error = "The confirmation expired. Nothing was sent."
                            )
                    }
            } finally {
                places.forEach(work::finish)
            }
        }
    }

    fun refresh() {
        if (connection == null) return
        invalidate()
        selected.log?.let { selected = selected.copy(log = JobLog(it.job)) }
        account(true) { reload(true) }
    }

    val answerLink: ConversationPull?
        get() = answer?.takeIf { view.tab == ForgeTab.PULLS && view.item == it.number.toString() }

    private fun reload(refresh: Boolean) {
        view = view.copy(stale = false)
        if (answerLink == null && (refresh || view.list.page == null)) page(refresh = refresh)
        loadItem(refresh)
        if (
            refresh &&
                (view.choices != null ||
                    view.form?.action in
                        setOf(
                            ForgeOperation.CREATE,
                            ForgeOperation.LABELS,
                            ForgeOperation.ASSIGNEES,
                            ForgeOperation.ASK,
                            ForgeOperation.MILESTONE,
                        ))
        )
            choices(true)
    }

    fun select(tab: ForgeTab) {
        if (view.tab == tab && view.item == null || connection == null) return
        if (guardLeave { select(tab) }) return
        leaveForm()
        invalidate()
        view =
            view.copy(
                tab = tab,
                item = null,
                selection = Selection(),
                detail = null,
                expanded = null,
                overflow = false,
                staleSummary = null,
            )
        show()
    }

    private fun show() {
        if (view.stale) refresh()
        else if (view.login == null) account(false) { reload(false) } else reload(false)
    }

    fun filter(value: ForgeFilter, typing: Boolean = false) {
        if (
            connection == null ||
                view.login == null ||
                runCatching { value.json(view.tab) }.isFailure
        )
            return
        if (value == view.list.filter && (typing || search == null)) return
        if (guardLeave { filter(value, typing) }) return
        invalidate()
        leaveForm()
        val list = BrowserList(value, scrollRevision = revision)
        view =
            view.copy(
                lists = view.lists + (view.tab to list),
                item = null,
                selection = Selection(),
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

    fun choices(refresh: Boolean = false, more: Boolean = false) {
        if (view.tab == ForgeTab.RUNS || view.login == null || Part.CHOICES in view.busy) return
        val reviewers = view.tab == ForgeTab.PULLS
        val previous = if (more && reviewers) view.choices else null
        if (more && previous?.next == null) return
        if (refresh || view.choices == null || reviewers)
            read(
                Part.CHOICES,
                forgeChoices(target, true.takeIf { refresh }, reviewers, previous?.next),
                { choices(refresh, more) },
            ) { page ->
                if (previous == null) view = view.copy(choices = page)
                else {
                    val people = previous.assignable.items + page.assignable.items
                    val teams = previous.teams?.items.orEmpty() + page.teams?.items.orEmpty()
                    val combined =
                        page.copy(
                            assignable = page.assignable.copy(items = people.distinct()),
                            teams = ForgeTeams(teams.distinct(), page.teams?.more == true),
                        )
                    view = view.copy(choices = combined)
                }
            }
    }

    private fun repository(next: ForgeRepository): Boolean? {
        if (next in changedWhileLoading) {
            invalidate()
            view = view.copy(stale = true)
            return null
        }
        val changed = view.repository != null && next != view.repository
        if (changed) {
            invalidate()
            view =
                Browser(
                    view.tab,
                    login = view.login,
                    repository = next,
                    version = revision,
                    visit = view.visit + 1,
                    notice = view.notice,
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
            if ((repository(result.repository) ?: return@read) && cursor != null) {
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
                    selection =
                        if (selected.outsideList && items.any { it.key == view.item })
                            selected.copy(outsideList = false)
                        else selected,
                    staleSummary = stale,
                )
        }
    }

    fun open(id: String) {
        if (view.login == null || connection == null) return
        val listed = view.list.page?.items?.any { it.key == id } == true
        val inChain =
            view.tab == ForgeTab.PULLS &&
                selected.pull?.chain?.any { it.number.toString() == id } == true
        if (view.tab == ForgeTab.ISSUES) {
            if ((id.toIntOrNull() ?: 0) <= 0) return
        } else if (!listed && !inChain) return
        if (guardLeave { open(id) }) return
        leaveForm()
        invalidate(keepListError = true)
        view =
            view.copy(
                item = id,
                selection = Selection(outsideList = inChain && !listed),
                detail = null,
                expanded = null,
                overflow = false,
                staleSummary = null,
            )
        loadItem(false)
    }

    fun back(): Boolean {
        if (view.leaving) {
            answerLeave(false)
            return true
        }
        if (view.question != null) {
            dismissQuestion()
            return true
        }
        if (view.form != null || view.full) {
            cancelForm()
            return true
        }
        if (view.item == null) return false
        when {
            selected.log != null -> {
                leaveForm()
                cancel(Part.LOG, Part.MATCHES)
                selected = selected.copy(log = null)
                return true
            }
            selected.path != null -> {
                view = view.copy(anchor = null, visit = view.visit + 1)
                cancel(Part.DIFF, Part.EXPAND)
                selected = selected.copy(path = null, diff = null, since = null)
                return true
            }
            selected.runId != null && view.tab == ForgeTab.PULLS -> {
                leaveForm()
                cancel(Part.RUN)
                selected = selected.copy(runId = null, run = null, requestedJob = null)
                return true
            }
        }
        if (guardLeave { back() }) return true
        leaveForm()
        invalidate(keepListError = true)
        view =
            view.copy(
                item = null,
                selection = Selection(),
                detail = null,
                expanded = null,
                overflow = false,
                staleSummary = null,
            )
        if ((view.stale || view.list.page == null) && Part.LIST !in view.errors) show()
        return true
    }

    private fun issue(number: Int, refresh: Boolean, afterRead: (() -> Unit)? = null) {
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
            if (repository(result.repository) ?: return@read) {
                page()
                return@read
            }
            if (result.issue.number == number) {
                view =
                    view.copy(
                        detail = result.issue,
                        expanded = null,
                        overflow = false,
                        staleSummary = null,
                    )
                afterRead?.invoke()
            } else {
                retries[Part.DETAIL] = { issue(number, true) }
                view =
                    view.copy(
                        errors = view.errors + (Part.DETAIL to Failure("The issue number changed."))
                    )
            }
        }
    }

    private val commentKind
        get() = if (view.detail != null) "issue" else "pullRequest"

    fun comments() {
        val first = view.commentPage ?: return
        val number = view.item?.toIntOrNull() ?: return
        if (!view.moreComments || Part.COMMENTS in view.busy || Part.DETAIL in view.busy) return
        read(Part.COMMENTS, forgeComments(target, number, first.next, commentKind), ::comments) {
            result ->
            val items = first.items + result.items
            val combined = ForgeComments(items.take(200), result.next)
            view =
                view.copy(
                    detail = view.detail?.copy(commentPage = combined),
                    selection = selected.copy(pull = selected.pull?.copy(commentPage = combined)),
                    overflow = items.size > 200,
                )
        }
    }

    fun expand(id: String) {
        if (
            Part.DETAIL in view.busy ||
                (view.commentPage?.items.orEmpty() +
                        selected.pull?.threads.orEmpty().flatMap { it.comments })
                    .none { it.id == id && it.cut }
        )
            return
        read(Part.EXPAND, forgeComment(target, id, commentKind), { expand(id) }) { result ->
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

    fun prepare(ready: (String, StartedFrom) -> Unit) {
        val number = view.detail?.number ?: selected.pull?.summary?.number ?: return
        if (
            !canReadChild() ||
                Part.START in view.busy ||
                selected.path != null ||
                selected.runId != null
        )
            return
        val pull = selected.pull?.summary
        val repo =
            view.repository?.takeIf {
                pull != null && "forge-start-remote" in connection?.features.orEmpty()
            }
        read(
            Part.START,
            forgeStartText(target, number, if (pull != null) "pullRequest" else "issue", repo),
            { prepare(ready) },
        ) {
            if (repo == null || pull == null) {
                ready(it.text, StartedFrom(pull != null, number))
                return@read
            }
            val remote = it.remote
            if (remote.isNullOrBlank()) {
                problem(Part.START, "No remote for ${repo.owner}/${repo.name}.") { prepare(ready) }
                return@read
            }
            val branch = if (pull.fromFork) pull.base else pull.head
            val source = PullSource(repo.owner, repo.name, remote, branch, pull.base)
            val lead =
                if (pull.fromFork)
                    "Fetch refs/pull/$number/head from remote $remote and check commit ${pull.headCommit} before changing anything.\n\n"
                else ""
            ready(lead + it.text, StartedFrom(true, number, source))
        }
    }

    private fun cancel(vararg parts: Part) {
        for (part in parts) {
            jobs.remove(part)?.cancel()
            retries.remove(part)
        }
        view = view.copy(errors = view.errors - parts.toSet(), busy = view.busy - parts.toSet())
    }

    private fun problem(part: Part, message: String, again: () -> Unit) {
        retries[part] = again
        view = view.copy(errors = view.errors + (part to Failure(message)))
    }

    fun switchKind() {
        val tab = view.wrongKind ?: return
        if (guardLeave { switchKind() }) return
        leaveForm()
        invalidate()
        view =
            view.copy(
                tab = tab,
                selection = Selection(redirected = true),
                detail = null,
                expanded = null,
                overflow = false,
                staleSummary = null,
            )
        reload(false)
    }

    private fun loadItem(refresh: Boolean, afterPull: (() -> Unit)? = null) {
        val id = view.item ?: return
        when (view.tab) {
            ForgeTab.ISSUES -> issue(id.toInt(), refresh)
            ForgeTab.RUNS -> run(id, refresh)
            ForgeTab.PULLS -> {
                cancel(
                    Part.COMMENTS,
                    Part.EXPAND,
                    Part.START,
                    Part.FILES,
                    Part.DIFF,
                    Part.RUN,
                    Part.LOG,
                    Part.MATCHES,
                )
                val directorySeq = directory.cursor?.seq ?: return
                read(
                    Part.DETAIL,
                    forgePullRequest(target, id.toInt(), true.takeIf { refresh }),
                    { loadItem(refresh, afterPull) },
                ) { result ->
                    if (answerLink?.repository?.matches(result.repository) == false) {
                        problem(Part.DETAIL, "This PR belongs to another repository.") {
                            loadItem(true)
                        }
                        return@read
                    }
                    if (repository(result.repository) ?: return@read) {
                        page()
                        return@read
                    }
                    val pull =
                        result.pull.copy(
                            viewer =
                                result.pull.viewer.copy(
                                    canRequestReviews =
                                        result.pull.viewer.canRequestReviews &&
                                            "review-requests" in connection?.features.orEmpty(),
                                    canRevert =
                                        if (GITHUB_REVERT in connection?.features.orEmpty())
                                            result.pull.viewer.canRevert
                                        else false,
                                )
                        )
                    if (pull.summary.key != id) {
                        problem(Part.DETAIL, "The PR number changed.") { loadItem(true) }
                        return@read
                    }
                    val old = selected
                    val same = old.pull?.summary?.headCommit == pull.summary.headCommit
                    place()?.copy(item = null)?.let {
                        if (work.mergeMethods[it] !in pull.mergeMethods)
                            work.mergeMethods.remove(it)
                    }
                    view =
                        view.copy(
                            anchor = null,
                            inspected = view.inspected.takeIf { same },
                            pullDirectorySeq = directorySeq,
                        )
                    val check =
                        pull.checks.find {
                            same &&
                                it.run != null &&
                                it.run == old.runId &&
                                it.job == old.requestedJob
                        }
                    view =
                        view.copy(
                            selection =
                                Selection(
                                    redirected = old.redirected,
                                    outsideList = old.outsideList,
                                    pull = pull,
                                    section = old.section,
                                    path = old.path.takeIf { same },
                                    since = old.since.takeIf { same && comparison() != null },
                                    runId = check?.run,
                                    requestedJob = check?.job,
                                    log = old.log.takeIf { same && check != null },
                                ),
                            expanded = null,
                            overflow = false,
                            staleSummary = null,
                        )
                    afterPull?.invoke()
                    if (selected.section == PullTab.Files) files(refresh = refresh)
                    selected.path?.let { diff(it) }
                    selected.runId?.let { run(it, refresh) }
                }
            }
        }
    }

    fun section(tab: PullTab) {
        if (!canReadChild()) return
        if (selected.pull == null || selected.section == tab) return
        view = view.copy(visit = view.visit + 1, question = null)
        selected = selected.copy(section = tab)
        if (tab == PullTab.Files && selected.files == null && Part.FILES !in view.busy) files()
    }

    fun moreFiles() {
        if (!canReadChild()) return
        if (Part.FILES !in view.busy) selected.files?.next?.let { files(it) }
    }

    private fun comparison(): FileComparison? {
        if ("forge-since-look" !in connection?.features.orEmpty()) return null
        return FileComparison(view.repository ?: return null, selected.pull?.summary ?: return null)
    }

    private fun files(cursor: String? = null, refresh: Boolean = false) {
        val number = selected.pull?.summary?.number ?: return
        val old = selected.files.takeIf { cursor != null }
        read(
            Part.FILES,
            forgeChangedFiles(target, number, cursor, true.takeIf { refresh }, comparison()),
            { files(cursor, refresh) },
        ) { page ->
            val remaining = 3000 - (old?.items?.size ?: 0) - (old?.unreadable ?: 0).toInt()
            val batch = page.items.take(remaining)
            val items =
                old?.items.orEmpty() +
                    if (comparison() != null) batch else batch.map { it.copy(blob = null) }
            val paths = mutableSetOf<String>()
            if (items.any { !paths.add(it.path) }) {
                if (cursor != null || !refresh) files(refresh = true)
                else
                    problem(Part.FILES, "The file list has repeated paths.") {
                        files(refresh = true)
                    }
                return@read
            }
            val skipped =
                (old?.unreadable ?: 0) +
                    minOf(page.unreadable, (remaining - page.items.size).coerceAtLeast(0).toLong())
            selected =
                selected.copy(
                    files =
                        ChangedFiles(
                            items,
                            page.next.takeIf {
                                items.size + skipped < 3000
                            },
                            page.filesCapped || old?.filesCapped == true,
                            skipped,
                        )
                )
        }
    }

    private fun retireProposal() {
        cancel(Part.START)
        view = view.copy(proposalRevision = view.proposalRevision + 1)
    }

    fun openFile(path: String, since: String? = null) {
        if (!canReadChild()) return
        if (selected.files?.items?.none { it.path == path } != false) return
        retireProposal()
        view = view.copy(anchor = null, visit = view.visit + 1)
        selected =
            selected.copy(path = path, diff = null, since = since.takeIf { comparison() != null })
        diff(path)
    }

    private fun diff(path: String) {
        val summary = selected.pull?.summary ?: return
        read(
            Part.DIFF,
            forgeFileDiff(target, summary.number, path, true, comparison(), selected.since),
            { diff(path) },
        ) { result ->
            if (
                result.diff.path == path && selected.pull?.summary?.headCommit == summary.headCommit
            ) {
                selected =
                    selected.copy(
                        diff = result,
                        since = selected.since.takeIf { result.fallback == null },
                    )
                if (result.hidden == null && selected.since == null)
                    view = view.copy(inspected = summary.headCommit)
            } else problem(Part.DIFF, "The file changed.") { diff(path) }
        }
    }

    /**
     * Opens the run of [check] on its job, then does [then] once the run is read: opens the job's
     * log, or asks to rerun the failed jobs when the run offers that.
     */
    fun check(check: ForgeCheck, then: CheckFollow = CheckFollow.NONE) {
        if (!canReadChild() || selected.runId != null) return
        val id = check.run ?: return
        if (check.job == null && check.result != "needs-action") return
        if (selected.pull?.checks?.contains(check) != true) return
        retireProposal()
        view = view.copy(visit = view.visit + 1, question = null)
        cancel(Part.RUN, Part.LOG, Part.MATCHES)
        selected = selected.copy(runId = id, requestedJob = check.job, run = null, log = null)
        follow = then
        run(id, false)
    }

    private var follow = CheckFollow.NONE

    /**
     * The end of the log of [job], up to its last error, or null when the server has none: the job
     * is unfinished, the server is older, or it could not be read.
     */
    suspend fun logEnd(job: String): LogEnd? {
        val captured = connection ?: return null
        if (!forgeReadId(job) || !current()) return null
        val result =
            actions.forge(captured, forgeLogEnd(target, job)) {
                current() && captured === connection
            }
        return (result as? SessionResult.Success)?.value
    }

    private fun run(id: String, refresh: Boolean) {
        if (!forgeReadId(id)) {
            problem(Part.RUN, "This run identifier is unavailable.") { run(id, true) }
            return
        }
        selected = selected.copy(runId = id)
        val call =
            forgeRun(
                target,
                id,
                true.takeIf { refresh },
                connection.checkPullRequest(selected.pull),
            )
        read(Part.RUN, call, { run(id, refresh) }) { result ->
            if (repository(result.repository) ?: return@read) {
                page()
                return@read
            }
            if (result.run.summary.id != id) {
                problem(Part.RUN, "The run changed.") { run(id, true) }
                return@read
            }
            val job = selected.log?.job
            selected = selected.copy(run = result.run, log = null)
            val next = follow
            follow = CheckFollow.NONE
            if (
                job != null &&
                    (selected.requestedJob == job || result.run.jobs.any { it.id == job })
            )
                openLog(job, true)
            else if (next == CheckFollow.LOG) selected.requestedJob?.let { openLog(it) }
            else if (next == CheckFollow.RERUN) begin(ForgeOperation.FAILED, view)
        }
    }

    fun openLog(job: String, refresh: Boolean = false) {
        if (!canReadChild()) return
        if (
            selected.run == null ||
                (job != selected.requestedJob && selected.run?.jobs?.none { it.id == job } != false)
        )
            return
        cancel(Part.LOG, Part.MATCHES)
        leaveForm()
        selected = selected.copy(log = JobLog(job))
        if (!forgeReadId(job)) {
            problem(Part.LOG, "This job identifier is unavailable.") { openLog(job, true) }
            return
        }
        range(-200, 200, refresh)
    }

    private fun updateLog(change: (JobLog) -> JobLog) {
        selected = selected.copy(log = selected.log?.let(change))
    }

    fun earlier() {
        if (!canReadChild()) return
        val first = selected.log?.page?.lines?.firstOrNull()?.line ?: return
        if (first <= 1 || Part.LOG in view.busy) return
        val start = maxOf(1, first - 1000)
        range(start, (first - start).toInt(), before = first)
    }

    fun later() {
        if (!canReadChild()) return
        val page = selected.log?.page ?: return
        val last = page.lines.lastOrNull()?.line ?: return
        if (last >= page.total || Part.LOG in view.busy) return
        range(last + 1, minOf(1000, page.total - last).toInt(), append = true)
    }

    private companion object {
        const val WINDOW = 5000
    }

    private fun range(
        from: Long,
        count: Int,
        refresh: Boolean = false,
        before: Long? = null,
        prefix: List<LogLine> = emptyList(),
        append: Boolean = false,
        hit: Int? = null,
    ) {
        val log = selected.log ?: return
        val job = log.job
        if (!forgeReadId(job)) return
        val retry: () -> Unit =
            if (before != null) ::earlier
            else {
                { range(from, count, refresh, append = append, hit = hit) }
            }
        read(Part.LOG, forgeLog(target, job, from, count, true.takeIf { refresh }), retry) { page ->
            val start = if (from < 0) page.total - page.lines.size + 1 else from
            if (
                !page.contiguous(start, count) ||
                    (page.lines.isEmpty() && (from > 0 || page.total > 0)) ||
                    ((before != null || append) && page.total != log.page?.total)
            ) {
                problem(Part.LOG, "The log range did not advance. Refresh the log.", retry)
                return@read
            }
            val lines =
                when {
                    before != null -> {
                        val received = prefix + page.lines
                        val next = from + page.lines.size
                        val held = checkNotNull(log.page)
                        val remaining = held.lines.take(WINDOW - received.size)
                        if (next < before) {
                            updateLog { it.copy(page = held.copy(lines = remaining)) }
                            range(next, (before - next).toInt(), before = before, prefix = received)
                            return@read
                        }
                        received + remaining
                    }
                    append -> log.page!!.lines.takeLast(WINDOW - page.lines.size) + page.lines
                    else -> page.lines
                }
            updateLog {
                it.copy(
                    page = page.copy(lines = lines),
                    index = hit ?: it.index,
                    focus = if (hit != null) from else null,
                    jump = it.jump + 1,
                )
            }
        }
    }

    fun query(value: String) {
        if (!canReadChild()) return
        val log = selected.log ?: return
        if (value == log.query || value.codePointCount(0, value.length) > 200 || '\u0000' in value)
            return
        cancel(Part.MATCHES)
        if (log.page != null) cancel(Part.LOG)
        updateLog { it.copy(query = value, hits = null, index = -1, focus = null) }
    }

    fun find() {
        if (!canReadChild()) return
        val log = selected.log ?: return
        if (log.query.isEmpty() || !forgeReadId(log.job) || log.page == null) return
        cancel(Part.LOG)
        updateLog { it.copy(hits = null, index = -1, focus = null) }
        read(Part.MATCHES, forgeLogSearch(target, log.job, log.query), ::find) { matches ->
            updateLog { it.copy(hits = matches) }
        }
    }

    fun jump(index: Int) {
        if (!canReadChild()) return
        val log = selected.log ?: return
        val line = log.hits?.matches?.getOrNull(index) ?: return
        cancel(Part.LOG)
        updateLog { it.copy(focus = null) }
        if (log.page?.lines?.any { it.line == line } == true)
            updateLog { it.copy(index = index, focus = line, jump = it.jump + 1) }
        else range(line, 200, hit = index)
    }
}

/** What opening a check of a pull request does once its run is read. */
enum class CheckFollow {
    NONE,
    LOG,
    RERUN,
}
