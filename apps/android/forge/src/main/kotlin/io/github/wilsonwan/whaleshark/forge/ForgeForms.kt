package io.github.wilsonwan.whaleshark.forge

import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.MachineLink
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal fun Connected?.checkPullRequest(pull: PullDetail?) =
    pull?.summary?.number?.takeIf { "forge-check-run" in this?.features.orEmpty() }

enum class ForgeOperation(
    val label: String,
    val question: Boolean = false,
    val draft: Boolean = true,
) {
    CREATE("New issue"),
    EDIT("Edit"),
    REVERT("Revert"),
    COMMENT("Comment"),
    CLOSE("Close", true),
    REOPEN("Reopen", draft = false),
    LABELS("Labels"),
    ASSIGNEES("Assignees"),
    MILESTONE("Milestone"),
    ADD("Add sub-issue"),
    REMOVE("Remove sub-issue", true, false),
    ALL("Rerun all jobs", draft = false),
    FAILED("Rerun failed jobs", draft = false),
    APPROVE_RUN("Let it run", true, false),
    CANCEL("Cancel run", true, false),
    ASK("Ask for a review"),
    AGAIN("Ask again", draft = false),
    WITHDRAW("Take back", draft = false),
    REVIEW("Review"),
    LINE("Add single comment"),
    REPLY("Reply"),
    RESOLVE("Resolve", draft = false),
    UNRESOLVE("Unresolve", draft = false),
    READY("Ready for review", draft = false),
    DRAFT("Convert to draft", draft = false),
    UPDATE("Update branch", draft = false),
    MERGE("Merge", true),
    ENABLE("Enable automatic merging"),
    DISABLE("Disable automatic merging", draft = false),
}

data class Place(
    val machine: MachineLink,
    val epoch: String,
    val projectPath: String,
    val destination: ForgeDestination,
    val tab: ForgeTab,
    val item: String?,
) {
    fun conflicts(other: Place) =
        machine === other.machine &&
            epoch == other.epoch &&
            destination.repository == other.destination.repository &&
            tab == other.tab &&
            item == other.item

    fun current(): Boolean {
        val snapshot = machine.directory.snapshot.value
        return snapshot.cursor?.epoch == epoch &&
            (snapshot.entities[EntityKey("project", destination.project)]?.data
                    as? EntityData.Project)
                ?.path == projectPath
    }
}

data class FormKey(val place: Place, val action: ForgeOperation, val thread: String? = null)

data class Original(val updatedAt: Long, val title: String, val body: String?, val cut: Boolean) {
    constructor(
        pull: PullDetail
    ) : this(
        pull.summary.updatedAt,
        pull.summary.title,
        pull.body.takeUnless { pull.cut },
        pull.cut,
    )

    constructor(
        issue: ForgeDetail
    ) : this(issue.updatedAt, issue.title, issue.body.takeUnless { issue.cut }, issue.cut)
}

data class IssueField(val values: Set<String>, val partialAt: Long? = null)

internal fun ForgeDetail.fieldValues(action: ForgeOperation): IssueField? =
    when (action) {
        ForgeOperation.LABELS ->
            IssueField(labels.map { it.name }.toSet(), updatedAt.takeIf { labelsMore })
        ForgeOperation.ASSIGNEES ->
            IssueField(assignees.map { it.login }.toSet(), updatedAt.takeIf { assigneesMore })
        ForgeOperation.MILESTONE -> IssueField(setOfNotNull(milestone?.number?.toString()))
        else -> null
    }

data class ForgeForm(
    val key: FormKey,
    val original: Original? = null,
    val title: String = "",
    val body: String = "",
    val reason: String = "completed",
    val related: String = "",
    val labels: List<String> = emptyList(),
    val assignees: List<String> = emptyList(),
    val milestone: String = "",
    val complete: Boolean = true,
    val replacementChosen: Boolean = false,
    val conflict: Boolean = false,
    val refusals: Map<String, String> = emptyMap(),
    val searches: Map<String, String> = emptyMap(),
    val revision: Long = 0,
    val commit: String? = null,
    val anchor: Anchor? = null,
    val method: String = "",
    val event: String = "comment",
    val lines: List<PendingLine> = emptyList(),
    val asDraft: Boolean = false,
    val sent: Boolean = false,
    internal val protectedWrites: Set<List<Byte>> = emptySet(),
    internal val draftId: Long = 0,
    val reviewers: List<String> = emptyList(),
    val originalField: IssueField? = null,
) {
    /** Whether the person wrote or chose something here, and did not only open the form. */
    internal val touched
        get() = revision != draftId || lines.isNotEmpty()

    val needsDraft
        get() = action.draft && !(place.tab == ForgeTab.PULLS && action == ForgeOperation.CLOSE)

    val action
        get() = key.action

    val place
        get() = key.place

    val number
        get() = place.item?.toIntOrNull()

    internal fun matchesSubmission(submitted: ForgeForm) =
        if (place.tab == ForgeTab.ISSUES) issueSubmission() == submitted.issueSubmission()
        else copy(revision = submitted.revision) == submitted

    private fun issueSubmission() =
        copy(
            revision = 0,
            searches = emptyMap(),
            refusals = emptyMap(),
            related = if (validNumber(related)) related.toInt().toString() else related,
            milestone = if (validNumber(milestone)) milestone.toInt().toString() else milestone,
            title = if (action == ForgeOperation.CREATE) title.forgeTrim() else title,
            replacementChosen = action != ForgeOperation.CREATE && replacementChosen,
        )

    internal val changedTitle
        get() = title.takeIf { it != original?.title && it.forgeTrim() != original?.title }

    internal val changedBody
        get() = body.takeIf { original?.cut == false && it != original.body }

    fun compare(issue: ForgeDetail) = compare(Original(issue))

    fun compare(next: Original): ForgeForm {
        if (next.cut && changedBody != null) return this
        return copy(
            original = next,
            title = if (title != original?.title) title else next.title,
            body = changedBody ?: next.body.orEmpty(),
            conflict = false,
        )
    }

    fun needsReplacement(issue: ForgeDetail?) =
        !complete ||
            !replacementChosen &&
                when (action) {
                    ForgeOperation.LABELS -> issue?.labelsMore == true
                    ForgeOperation.ASSIGNEES -> issue?.assigneesMore == true
                    else -> false
                }

    fun problem(issue: ForgeDetail?): String? {
        if (sent)
            return "This change may have happened. Check the issues before starting a new draft."
        for ((field, error) in refusals) {
            if (
                action == ForgeOperation.CLOSE &&
                    reason != "duplicate" &&
                    field in setOf("number", "search")
            )
                continue
            return error
        }
        if (
            action == ForgeOperation.CLOSE &&
                reason !in setOf("completed", "not-planned", "duplicate")
        )
            return "Choose a closing reason."
        if (action == ForgeOperation.EDIT) {
            if (issue == null || conflict || original != Original(issue))
                return "Compare your edit with the latest issue."
            if (changedTitle == null && changedBody == null) return "Change the title or body."
            if (original.cut && body.isNotEmpty()) return "The full body is unavailable."
        }
        if (
            (action == ForgeOperation.CREATE ||
                action == ForgeOperation.EDIT && changedTitle != null) && !forgeTitle(title)
        )
            return "Enter a non-blank title on one line, up to 256 characters."
        if ('\u0000' in body || body.codePointCount(0, body.length) > 65536)
            return "Check the body length and remove NUL characters."
        if (
            action == ForgeOperation.COMMENT || action == ForgeOperation.CLOSE && body.isNotEmpty()
        ) {
            if (issue?.viewer?.canComment != true) return "You cannot comment on this issue."
            if (!forgeCommentValid(body))
                return "Enter a non-blank comment without controls, up to 65,503 characters."
        }
        val current = issue?.fieldValues(action)
        if (current != originalField)
            return "Discard this draft and start again with the latest values."
        if (needsReplacement(issue)) return "Choose a complete replacement or clear the field."
        if (!validNames(labels, false)) return "Choose up to 50 distinct non-blank labels."
        if (!validNames(assignees, true)) return "Choose up to 10 distinct logins without controls."
        if (milestone.isNotEmpty() && !validNumber(milestone))
            return "Enter a milestone number from 1 to 2147483647."
        if (
            action == ForgeOperation.ADD ||
                action == ForgeOperation.REMOVE ||
                action == ForgeOperation.CLOSE && reason == "duplicate" ||
                action == ForgeOperation.CREATE && related.isNotEmpty()
        ) {
            if (!validNumber(related) || related.toInt() == number)
                return "Choose a different issue from 1 to 2147483647."
        }
        return null
    }

    fun request(confirmation: Submission? = null): SessionCall<out ForgeChange> =
        if (place.tab == ForgeTab.PULLS) pullRequest(confirmation)
        else
            with(place.destination) {
                val n = number ?: 0
                when (action) {
                    ForgeOperation.CREATE ->
                        create(
                            title,
                            body,
                            labels,
                            assignees,
                            milestone.toIntOrNull(),
                            related.toIntOrNull(),
                        )
                    ForgeOperation.EDIT ->
                        edit(n, checkNotNull(original).updatedAt, changedTitle, changedBody)
                    ForgeOperation.COMMENT -> comment(n, body)
                    ForgeOperation.CLOSE ->
                        state(
                            n,
                            true,
                            reason,
                            related.toIntOrNull().takeIf { reason == "duplicate" },
                            body.ifEmpty { null },
                        )
                    ForgeOperation.REOPEN -> state(n, false)
                    ForgeOperation.LABELS -> labels(n, labels, confirmation?.issue?.updatedAt)
                    ForgeOperation.ASSIGNEES ->
                        assignees(n, assignees, confirmation?.issue?.updatedAt)
                    ForgeOperation.MILESTONE ->
                        milestone(n, milestone.toIntOrNull(), confirmation?.issue?.updatedAt)
                    ForgeOperation.ADD,
                    ForgeOperation.REMOVE ->
                        child(n, related.toInt(), action == ForgeOperation.REMOVE)
                    ForgeOperation.ALL,
                    ForgeOperation.FAILED ->
                        rerun(
                            checkNotNull(place.item),
                            action == ForgeOperation.FAILED,
                            confirmation?.connection.checkPullRequest(confirmation?.pull),
                        )
                    ForgeOperation.APPROVE_RUN ->
                        approveRun(checkNotNull(place.item), checkNotNull(commit))
                    ForgeOperation.CANCEL ->
                        cancel(
                            checkNotNull(place.item),
                            checkNotNull(confirmation?.run).summary.attempt,
                        )
                    else -> error("Not an issue or run action")
                }
            }
}

private fun validNumber(value: String) =
    value.all { it in '0'..'9' } && (value.toIntOrNull() ?: 0) > 0

class Submission
internal constructor(
    val form: ForgeForm,
    internal val connection: Connected,
    internal val version: Long,
    internal val issue: ForgeDetail?,
    internal val run: RunDetail?,
    internal val foreground: () -> Boolean,
    internal val visit: Long,
    internal val pull: PullDetail? = null,
)

class ForgeWork {
    private val entries = MutableStateFlow<Map<FormKey, ForgeForm>>(emptyMap())
    val drafts = entries.asStateFlow()

    private class Away(val row: JsonObject, private val form: ForgeForm? = null) {
        val machine
            get() = row.machine

        val aside
            get() = row["aside"] == JsonPrimitive(true)

        fun aside(aside: Boolean) = Away(JsonObject(row + ("aside" to JsonPrimitive(aside))), form)

        fun at(link: MachineLink, epoch: String) =
            if (form == null) row.form(link, epoch)
            else
                form.copy(
                    key = form.key.copy(place = form.place.copy(machine = link, epoch = epoch))
                )
    }

    private val away = MutableStateFlow<List<Away>>(emptyList())
    private val dispatched = mutableMapOf<Place, ForgeForm>()
    private val unanswered = mutableMapOf<FormKey, ForgeForm>()
    private val names = mutableMapOf<MachineLink, String>()
    internal val recent = mutableSetOf<Pair<FormKey, JsonObject>>()

    internal fun reversed(key: FormKey): Boolean {
        if (key.place.tab != ForgeTab.PULLS) return false
        val opposite =
            when (key.action) {
                ForgeOperation.READY -> ForgeOperation.DRAFT
                ForgeOperation.DRAFT -> ForgeOperation.READY
                ForgeOperation.CLOSE -> ForgeOperation.REOPEN
                ForgeOperation.REOPEN -> ForgeOperation.CLOSE
                ForgeOperation.ENABLE -> ForgeOperation.DISABLE
                ForgeOperation.DISABLE -> ForgeOperation.ENABLE
                ForgeOperation.RESOLVE -> ForgeOperation.UNRESOLVE
                ForgeOperation.UNRESOLVE -> ForgeOperation.RESOLVE
                else -> return false
            }
        return recent.any { it.first == key.copy(action = opposite) }
    }

    private val writes = MutableStateFlow<Map<String, Int>>(emptyMap())

    /** For each project id, how many writes the person has sent to its forge. */
    val written = writes.asStateFlow()

    internal fun wrote(project: String) = writes.update { it + (project to (it[project] ?: 0) + 1) }

    internal val stores = mutableSetOf<ForgeStore>()
    private val sending = MutableStateFlow<Set<Place>>(emptySet())
    val pending = sending.asStateFlow()
    internal val cooling = MutableStateFlow<Set<MachineLink>>(emptySet())
    val cooldown = cooling.asStateFlow()

    internal fun coolDown(machine: MachineLink, scope: CoroutineScope) {
        if (machine in cooling.value) return
        cooling.value += machine
        scope.launch {
            delay(60_000)
            cooling.value -= machine
        }
    }

    /**
     * Something was written to [repository] on [machine], so its open stores must read it again.
     * The [writer], when it is one of them, also reads its list again.
     */
    internal fun changed(
        machine: MachineLink,
        repository: ForgeRepository,
        writer: ForgeStore? = null,
    ) {
        for (store in stores.toList()) if (store.link === machine)
            store.changed(repository, stays = store !== writer)
    }

    private var version = 0L

    internal val mergeMethods = mutableMapOf<Place, String>()
    val pendingReview
        get() = entries.value.values.firstOrNull { it.lines.isNotEmpty() }

    internal fun save(form: ForgeForm): ForgeForm? {
        if (
            form.lines.isNotEmpty() &&
                (form.action != ForgeOperation.REVIEW ||
                    form.lines.size > 50 ||
                    pendingReview?.key?.let { it != form.key } == true)
        )
            return null
        if (
            form.key !in entries.value &&
                form.lines.isEmpty() &&
                entries.value.values.count { it.lines.isEmpty() } >= 32
        )
            return null
        val revision = ++version
        val draft =
            form.copy(revision = revision, draftId = entries.value[form.key]?.draftId ?: revision)
        val last = unanswered[draft.key]
        val next =
            if (draft.place.tab == ForgeTab.ISSUES && last != null && draft.matchesSubmission(last))
                draft.copy(sent = true)
            else draft
        entries.value = entries.value + (next.key to next)
        return next
    }

    fun discard(form: ForgeForm) {
        if (entries.value[form.key] !== form) return
        entries.value = entries.value - form.key
        if (form.lines.isNotEmpty()) names.keys.toList().forEach { retire(it) }
    }

    /** Puts the reviews of this project for another sign-in or repository away until it is back. */
    internal fun matchReviews(place: Place) {
        val name = names[place.machine] ?: return
        fun ours(other: Place) =
            other.machine === place.machine && other.projectPath == place.projectPath
        fun back(waiting: Away) =
            waiting.aside &&
                waiting.machine == name &&
                waiting.at(place.machine, place.epoch)?.place?.let {
                    ours(it) && it.destination == place.destination
                } == true
        val stray =
            entries.value.values.filter {
                it.lines.isNotEmpty() && ours(it.place) && it.place.destination != place.destination
            }
        if (stray.isEmpty() && away.value.none(::back)) return
        away.value =
            away.value.map { if (back(it)) it.aside(false) else it } +
                stray.mapNotNull { putAway(it)?.aside(true) }
        entries.value = entries.value - stray.map { it.key }.toSet()
        names.keys.toList().forEach { retire(it) }
    }

    internal fun startStack(places: List<Place>): Boolean {
        if (places.any { next -> pending.value.any { it.conflicts(next) } }) return false
        sending.value += places
        return true
    }

    internal fun start(form: ForgeForm) {
        dispatched[form.place] = form
        sending.value += form.place
    }

    internal fun finish(place: Place) {
        dispatched -= place
        sending.value -= place
    }

    internal fun unanswered(form: ForgeForm) {
        unanswered[form.key] = form
    }

    /** Tells of each change of what [kept] gives. */
    val changes: Flow<Unit> = combine(entries, away, sending) { _, _, _ -> }

    /** Every form with something in it, to keep on the phone and give to [load] again. */
    fun kept() = (away.value + entries.value.values.mapNotNull(::putAway)).map { it.row }

    private fun putAway(form: ForgeForm): Away? {
        if (form.action == ForgeOperation.ASK) return null
        val name = names[form.place.machine]?.takeIf { form.touched } ?: return null
        val safe = form.perhapsSent()
        return Away(safe.kept(name), safe)
    }

    private fun ForgeForm.perhapsSent(): ForgeForm {
        val last =
            dispatched[place]?.takeIf { it.key == key }
                ?: unanswered[key]?.takeIf { it.draftId == draftId }
                ?: return this
        return when {
            matchesSubmission(last) || lines.isNotEmpty() -> copy(sent = true)
            place.tab == ForgeTab.PULLS ->
                copy(protectedWrites = protectedWrites + setOf(last.fingerprint()))
            else -> this
        }
    }

    fun load(kept: List<JsonObject>) {
        away.value = kept.filter { it.machine != null }.map { Away(it) } + away.value
        names.keys.toList().forEach { retire(it) }
    }

    /** Brings the forms of [name] to [machine], its connection from now on. */
    fun follow(machine: MachineLink, name: String) {
        names[machine] = name
        retire(machine)
    }

    fun removeMachine(name: String) {
        away.value = away.value.filterNot { it.machine == name }
    }

    /** Moves the forms of [machine] to the current epoch, and drops those of projects that left. */
    fun retire(machine: MachineLink, removed: Boolean = false) {
        val epoch = if (removed) null else machine.directory.snapshot.value.cursor?.epoch
        val (its, others) = entries.value.entries.partition { it.key.place.machine === machine }
        val old = its.map { it.value }.filterNot { !removed && it.place.current() }
        away.value += old.mapNotNull(::putAway)
        val staying = (others + its).map { it.toPair() }.toMap() - old.map { it.key }.toSet()
        entries.value = if (epoch == null) staying else staying + returning(machine, epoch, staying)
        unanswered.keys.removeAll { it.place.machine === machine && !it.place.current() }
        mergeMethods.keys.removeAll { it.machine === machine && (removed || !it.current()) }
        if (removed) {
            sending.value = sending.value.filterNot { it.machine === machine }.toSet()
            dispatched.keys.removeAll { it.machine === machine }
            cooling.value -= machine
            names -= machine
        }
    }

    private fun returning(
        machine: MachineLink,
        epoch: String,
        staying: Map<FormKey, ForgeForm>,
    ): Map<FormKey, ForgeForm> {
        val name = names[machine]
        if (away.value.none { it.machine == name }) return emptyMap()
        var reviewing = staying.values.any { it.lines.isNotEmpty() }
        val back = mutableMapOf<FormKey, ForgeForm>()
        away.value =
            away.value.filter { waiting ->
                if (waiting.machine != name) return@filter true
                val form =
                    waiting.at(machine, epoch)?.takeIf { it.place.current() } ?: return@filter false
                val review = form.lines.isNotEmpty()
                val own = staying[form.key]
                val inUse =
                    form.key in back ||
                        own != null && (own.touched || stores.any { it.state.value.form === own })
                if (waiting.aside || inUse || review && reviewing) return@filter true
                reviewing = reviewing || review
                back[form.key] = form.copy(draftId = ++version, revision = ++version)
                false
            }
        return back
    }
}

fun Browser.offers(action: ForgeOperation): Boolean {
    val issue = detail
    val run = selection.run
    if (selection.log != null) return false
    if (run != null)
        return when (action) {
            ForgeOperation.ALL -> run.canRerun
            ForgeOperation.FAILED -> run.canRerun && run.summary.result == "failed"
            ForgeOperation.APPROVE_RUN -> run.approval != null
            ForgeOperation.CANCEL -> run.canCancel
            else -> false
        }
    if (tab == ForgeTab.PULLS)
        return selection.pull?.offers(action) == true && action != ForgeOperation.LINE
    if (tab != ForgeTab.ISSUES) return false
    if (item == null) return action == ForgeOperation.CREATE && list.page != null
    if (issue == null) return false
    return when (action) {
        ForgeOperation.EDIT -> issue.viewer.canEdit
        ForgeOperation.COMMENT -> issue.viewer.canComment
        ForgeOperation.CLOSE -> issue.state == "open"
        ForgeOperation.REOPEN -> issue.state == "closed"
        ForgeOperation.LABELS,
        ForgeOperation.ASSIGNEES,
        ForgeOperation.MILESTONE,
        ForgeOperation.ADD -> true
        ForgeOperation.REMOVE -> issue.subIssueItems.isNotEmpty()
        else -> false
    }
}
