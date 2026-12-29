package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.ForgeRepository
import io.github.wilsonwan.whaleshark.protocol.GIT_AUTO_STAGE
import io.github.wilsonwan.whaleshark.protocol.GIT_COMMIT_CHECKOUT
import io.github.wilsonwan.whaleshark.protocol.GIT_CREATE_BRANCH
import io.github.wilsonwan.whaleshark.protocol.GIT_PUSH_CHECKOUT
import io.github.wilsonwan.whaleshark.protocol.GIT_PUSH_EXPECTED
import io.github.wilsonwan.whaleshark.protocol.GitBranch
import io.github.wilsonwan.whaleshark.protocol.GitEntry
import io.github.wilsonwan.whaleshark.protocol.GitEntryKind
import io.github.wilsonwan.whaleshark.protocol.GitRepository
import io.github.wilsonwan.whaleshark.protocol.GitStatus
import io.github.wilsonwan.whaleshark.protocol.GitWritten
import io.github.wilsonwan.whaleshark.protocol.LinkedPull
import io.github.wilsonwan.whaleshark.protocol.MAX_STAGED_PATHS
import io.github.wilsonwan.whaleshark.protocol.PULL_PUBLISH_EXPECTED
import io.github.wilsonwan.whaleshark.protocol.PUT_ON_GITHUB
import io.github.wilsonwan.whaleshark.protocol.ProjectTrust
import io.github.wilsonwan.whaleshark.protocol.PublishedPull
import io.github.wilsonwan.whaleshark.protocol.PullCommit
import io.github.wilsonwan.whaleshark.protocol.PullPlan
import io.github.wilsonwan.whaleshark.protocol.PullProposal
import io.github.wilsonwan.whaleshark.protocol.PullReading
import io.github.wilsonwan.whaleshark.protocol.SessionCall
import io.github.wilsonwan.whaleshark.protocol.StatusCursor
import io.github.wilsonwan.whaleshark.protocol.getPullRequest
import io.github.wilsonwan.whaleshark.protocol.gitCommit
import io.github.wilsonwan.whaleshark.protocol.gitCreateBranch
import io.github.wilsonwan.whaleshark.protocol.gitFetch
import io.github.wilsonwan.whaleshark.protocol.gitPull
import io.github.wilsonwan.whaleshark.protocol.gitPush
import io.github.wilsonwan.whaleshark.protocol.gitStage
import io.github.wilsonwan.whaleshark.protocol.gitStartBranch
import io.github.wilsonwan.whaleshark.protocol.gitStatus
import io.github.wilsonwan.whaleshark.protocol.gitStop
import io.github.wilsonwan.whaleshark.protocol.gitSwitchBranch
import io.github.wilsonwan.whaleshark.protocol.gitUnstage
import io.github.wilsonwan.whaleshark.protocol.gitWriteMessage
import io.github.wilsonwan.whaleshark.protocol.proposePullRequest
import io.github.wilsonwan.whaleshark.protocol.publishPullRequest
import io.github.wilsonwan.whaleshark.protocol.putOnGitHub
import io.github.wilsonwan.whaleshark.protocol.repositoryOwners
import io.github.wilsonwan.whaleshark.protocol.validBranchName
import io.github.wilsonwan.whaleshark.protocol.validCommitMessage
import io.github.wilsonwan.whaleshark.protocol.validPullBody
import io.github.wilsonwan.whaleshark.protocol.validPullTitle
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

internal val GitRepository.commitsToPush: Long?
    get() = pushAhead ?: upstream?.ahead

internal enum class GitStep(val label: String, val doing: String) {
    COMMIT("Commit", "Committing…"),
    FETCH("Fetch", "Fetching…"),
    PULL("Pull", "Pulling…"),
    PUSH("Push", "Pushing…"),
    PUBLISH("Open a PR", "Opening the PR…"),
    BRANCH("Start a branch", "Starting a branch…"),
    SWITCH("Switch branch", "Switching branches…"),
}

/** Why a step was not done, and whether a sign-in to GitHub can mend it. */
internal data class GitProblem(
    val message: String,
    val signIn: Boolean = false,
    val oldServer: Boolean = false,
    val interrupted: Boolean = false,
    /** Whether the first part of what was asked is done, so that it must be read. */
    val halfway: Boolean = false,
) {
    val waitsToBeSeen
        get() = interrupted || halfway
}

internal class GitHubDraft(val checkout: GitRepository, val owners: List<String>) {
    var owner by mutableStateOf(owners.first())
    var name by
        mutableStateOf(
            checkout.root
                .substringAfterLast('/')
                .substringAfterLast('\\')
                .replace(Regex("[^a-zA-Z0-9._-]+"), "-")
                .take(100)
        )
    var public by mutableStateOf(false)
}

/** The words of a pull request that is not open yet. */
@Stable
internal class PullDraft(base: String, message: String, var branch: String?) {
    var checkout: GitRepository? = null
    var remote: ForgeRepository? = null

    fun written() = WrittenPull(title, body, base, draft, message, branch)

    var suggested by mutableStateOf(base)
    val destination
        get() = base.trim().ifEmpty { suggested.ifEmpty { null } }

    var reused by mutableStateOf(false)
    var title by mutableStateOf("")
    var body by mutableStateOf("")
    var base by mutableStateOf(base)
    var draft by mutableStateOf(false)
    var message by mutableStateOf(message)

    constructor(written: WrittenPull) : this(written.base, written.message, written.branch) {
        title = written.title
        body = written.body
        draft = written.draft
    }

    private var proposed by mutableStateOf<PullProposal?>(null)

    /** Whether the words are the person's own, which a new proposal would replace. */
    val edited
        get() = title != proposed?.title.orEmpty() || body != proposed?.body.orEmpty()

    fun take(proposal: PullProposal) {
        if (message.isBlank() || message == proposed?.title) message = proposal.title
        if (suggested.isBlank()) suggested = proposal.base
        if (base.isBlank()) base = proposal.base
        title = proposal.title
        body = proposal.body
        proposed = proposal
    }
}

/** A branch is named after the first line of a message. */
private fun String.branchHint() = trim().lineSequence().first().trim()

private const val NOT_CONNECTED = "Not connected"
private const val BUSY = "Another Git action is running"
private const val NO_REMOTE = "This repository has no remote"
private const val NO_COMMIT = "Make a commit first"
private const val DETACHED = "HEAD is detached"
private const val CHECKOUT_CHANGED = "The checkout changed. Refresh and try again."
private const val STAGED_CHANGED = "The staged files changed. Review them and try again."
private const val OLD_SERVER =
    "The server is too old to commit, push and open pull requests from here."
private const val NO_WRITER = "This agent cannot suggest pull request text."
private const val PLAIN_WORDS = "The agent did not write this suggestion."

private class SentCommit(
    val before: GitRepository,
    val files: Set<String>,
    val message: String,
    val formMessage: String?,
) {
    fun answeredBy(now: GitRepository) = now.complete && !now.truncated && now.head != before.head

    fun madeIn(now: GitRepository) =
        now.branch == before.branch && now.entries.none { it.path in files }
}

/**
 * What the person does with the changes of a session: which files, with which words, and how far.
 */
@Stable
internal class GitWork(
    private val machine: MachineSessions,
    private val changes: SessionChanges,
    before: WrittenWork,
) {
    private val session
        get() = changes.session

    private val target = FileTarget.Session(changes.session)
    private val left =
        mutableStateMapOf<String, Unit>().apply { before.left.associateWithTo(this) {} }
    private val keptOut = before.left
    private val restage = before.restage.toMutableSet()
    private var reviewedIndex = before.reviewedIndex
    private val included =
        mutableStateMapOf<String, Unit>().apply { before.included.associateWithTo(this) {} }

    /** The text of the commit, which the server writes until the person types. */
    var message by mutableStateOf(before.message.orEmpty())
        private set

    /** What the person typed and a written text took the place of. */
    var replaced by mutableStateOf<String?>(null)
        private set

    var writingMessage by mutableStateOf(false)
        private set

    /** The connection to a server that cannot write the text or start a branch. */
    private var cannotWrite by mutableStateOf<Connected?>(null)

    /** False when this server cannot write the text or start a branch. */
    val writesMessage
        get() = cannotWrite == null

    /** The paths reviewed in a selection, including files seen on later refreshes. */
    private var known by mutableStateOf(before.known)
    private var listed = emptySet<String>()

    private enum class PageChoice {
        ALL,
        STAGED,
        NONE,
    }

    private var laterPages by mutableStateOf(PageChoice.ALL)

    /** The files that changed first after the person chose, and wait to be chosen. */
    var fresh by mutableStateOf(emptySet<String>())
        private set

    private var typed = before.message != null
    private var edits = 0

    private data class MessageSelection(
        val head: String?,
        val staged: Boolean,
        val named: Boolean,
        val paths: List<String>,
    )

    private var messageSelection by mutableStateOf<MessageSelection?>(null)

    val tooManyPaths
        get() =
            messageSelection?.let {
                it.named && it.paths.size > MAX_STAGED_PATHS
            } == true

    val canWriteMessage
        get() = writesMessage && messageSelection != null && !tooManyPaths

    /** Whether the changes that are read next need a text. */
    private var textWanted = false

    private data class Transfer(val connection: Connected, val id: String)

    private var transfer by mutableStateOf<Transfer?>(null)
    private var stopping by mutableStateOf(false)

    val canStop
        get() = !stopping && transfer?.connection?.let { it === machine.connection } == true

    fun stop() {
        val current = transfer ?: return
        if (!canStop) return
        stopping = true
        machine.scope.launch {
            val result = machine.actions.write(current.connection) { send(gitStop(current.id)) }
            if (transfer === current && result is SessionResult.Failure) {
                stopping = false
                problem = result.problem()
            }
        }
    }

    /** What runs now, also after its page was left. */
    var running by mutableStateOf<GitStep?>(null)
        private set

    var problem by mutableStateOf<GitProblem?>(null)
        private set

    /** What the last action did where the page would not show it. */
    var outcome by mutableStateOf<String?>(null)
        private set

    var reading by mutableStateOf<PullReading?>(null)
        private set

    /** Why it is not known whether the branch can have a pull request. */
    var readFailure by mutableStateOf<String?>(null)
        private set

    /** Whether the branch has commits that its base has not. Null until that was asked. */
    private var ahead by mutableStateOf<Boolean?>(null)

    /** Whether a commit was made here, for a file that has uncommitted changes again. */
    private var committed = false

    private var sending: SentCommit? = null
    private var unanswered: SentCommit? = null

    /** The branch that the action which runs has made for its commit. */
    private var branchMade: String? = null

    private val otherDrafts =
        mutableMapOf<String, WrittenPull>().apply {
            for (pull in before.otherPulls) pull.branch?.let { put(it, pull) }
        }
    var draft by mutableStateOf(before.pull?.let(::PullDraft))
        private set

    var publishing by mutableStateOf(false)
        private set

    var writing by mutableStateOf(false)
        private set

    /** What to know about the words that were asked for last. */
    var note by mutableStateOf<String?>(null)
        private set

    private var reads = 0

    val written
        get() =
            WrittenWork(
                message.takeIf { typed },
                if (changes.choosing && usesIndex)
                    left.keys + choosable.filter { it.staged == null }.map { it.path }
                else left.keys.toSet(),
                included.keys.toSet(),
                (known ?: listed.takeIf { chose })?.minus(fresh),
                draft?.written(),
                otherPulls = otherDrafts.values.toList(),
                explicitChoice = explicitChoice,
                restage = restage.toSet(),
                reviewedIndex = reviewedIndex,
            )

    private val repository
        get() = changes.status?.repository

    val choosable
        get() = repository?.entries.orEmpty().filter { it.kind != GitEntryKind.CONFLICTED }

    private val GitEntry.excludedByDefault
        get() = leftOut && staged == null

    val chosen
        get() = choosable.filter(::chosen)

    /** The files that likely hold a secret and go into the commit only when the person says so. */
    val leftOut
        get() = choosable.filter { it.leftOut && it.path !in included }

    val needsAllPages
        get() = explicitChoice || hasExceptions || known != null || laterPages != PageChoice.ALL

    private val hasExceptions
        get() = left.isNotEmpty() || included.isNotEmpty()

    private val pendingExclusions
        get() =
            laterPages != PageChoice.ALL ||
                (known != null || left.isNotEmpty()) &&
                    repository?.let { !it.complete || it.truncated } == true

    /** Whether every file goes in, apart from those that are [leftOut]. */
    val allChosen
        get() = !pendingExclusions && choosable.all { it.excludedByDefault || chosen(it) }

    private var explicitChoice by
        mutableStateOf(before.explicitChoice || before.known?.isEmpty() == true || hasExceptions)

    private val matchesIndex
        get() =
            (repository?.counts?.staged ?: 0L) > 0L &&
                choosable.all { chosen(it) == (it.staged != null) }

    private val serverChooses by derivedStateOf {
        !explicitChoice &&
            !pendingExclusions &&
            (known == null || matchesIndex) &&
            (!hasExceptions || choosable.all { chosen(it) != it.excludedByDefault } || matchesIndex)
    }

    val usesIndex
        get() = serverChooses && (repository?.counts?.staged ?: 0L) > 0L

    private fun chosen(entry: GitEntry) =
        if (entry.excludedByDefault) entry.path in included else entry.path !in left

    private val chose
        get() = explicitChoice || hasExceptions || changes.choosing

    private fun compare(repository: GitRepository) {
        val before = known ?: return
        val added = choosable.filter { it.path !in before }
        for (entry in added) setChosen(entry, false)
        fresh = fresh + added.map { it.path }
        known = if (repository.complete && !repository.truncated) listed else before + listed
    }

    fun checked(entry: GitEntry) = if (usesIndex) entry.staged != null else chosen(entry)

    val checkedCount
        get() = choosable.count(::checked)

    val allChecked
        get() = !pendingExclusions && choosable.all { it.excludedByDefault || checked(it) }

    fun reviewIndex() {
        reviewedIndex = repository?.reviewStamp()
    }

    private fun indexChangedSinceReview(current: String?): Boolean {
        if (reviewedIndex == null || reviewedIndex == current) return false
        reviewedIndex = current
        return true
    }

    fun choose(entry: GitEntry, chosen: Boolean) {
        changeChoice(entry, chosen)
        updateSelection()
    }

    private fun changeChoice(entry: GitEntry, chosen: Boolean) {
        if (usesIndex) initialize(choosable, PageChoice.STAGED)
        explicitChoice = true
        fresh = fresh - entry.path
        reviewIndex()
        setChosen(entry, chosen)
        if (chosen && entry.staged != null && !entry.leftOut) restage.add(entry.path)
    }

    private fun initialize(files: List<GitEntry>, choice: PageChoice) {
        for (file in files) setChosen(file, choice == PageChoice.STAGED && file.staged != null)
        laterPages = if (changes.status?.next != null) choice else PageChoice.ALL
    }

    private fun setChosen(entry: GitEntry, chosen: Boolean) {
        if (chosen) {
            left.remove(entry.path)
            if (entry.excludedByDefault) included[entry.path] = Unit
        } else {
            left[entry.path] = Unit
            included.remove(entry.path)
            restage.remove(entry.path)
        }
    }

    fun chooseAll(chosen: Boolean) {
        explicitChoice = true
        laterPages = PageChoice.ALL
        left.clear()
        included.clear()
        restage.clear()
        reviewIndex()
        fresh = emptySet()
        if (chosen) {
            for (entry in choosable) if (entry.staged != null && !entry.leftOut)
                restage.add(entry.path)
            changes.moreChanges()
        } else {
            initialize(choosable, PageChoice.NONE)
        }
        updateSelection()
    }

    fun includeLeftOut() {
        for (entry in leftOut) {
            changeChoice(entry, true)
            included[entry.path] = Unit
        }
        updateSelection()
    }

    val project: String?
        get() =
            (machine.link.directory.snapshot.value.session(session)?.data as? EntityData.Session)
                ?.project

    private val untrusted
        get() =
            project?.let {
                val data =
                    machine.link.directory.snapshot.value.entities[EntityKey("project", it)]?.data
                (data as? EntityData.Project)?.trust == ProjectTrust.UNTRUSTED
            } == true

    /** The branch when it is the one that others start from. */
    val mainBranch: String?
        get() =
            repository?.branch?.takeIf { it == reading?.suggestedBase || it in usualMainBranches }

    /** Whether a commit can go to a remote right after it was made. */
    val pushes: Boolean
        get() {
            val repository = repository ?: return false
            if (offersGitHub || (repository.pushBehind ?: 0) > 0) return false
            val read = reading
            return repository.branch != null &&
                (repository.upstream != null ||
                    read?.repository != null ||
                    read?.suggestedBase != null)
        }

    /** The open pull request of the branch. */
    val pull: LinkedPull?
        get() =
            reading?.pullRequest?.takeIf {
                it.head == repository?.branch && (it.state == "open" || it.state == "draft")
            }

    val diverged
        get() = repository?.upstream?.let { (it.ahead ?: 0) > 0 && (it.behind ?: 0) > 0 } == true

    /** Whether the branch can get a pull request that it does not have. */
    val offersPull: Boolean
        get() {
            if ((repository?.pushBehind ?: 0) > 0) return false
            val read = reading ?: return false
            if (read.repository == null || read.branch == null) return false
            if (read.branch == read.suggestedBase || read.branch in usualMainBranches) return false
            if (chosen.isEmpty() && ahead == false) return false
            val link = read.pullRequest ?: return true
            return when (link.state) {
                "open",
                "draft" -> machine.links.supported && read.branch != link.head
                "merged" -> read.branch != link.head
                else -> true
            }
        }

    private val finished
        get() = reading?.let {
            it.pullRequest?.state == "merged" && it.branch == it.pullRequest?.head
        }

    /** The step that makes sense now, or null when there is nothing to do or something is wrong. */
    val next: GitStep?
        get() {
            val repository = repository ?: return null
            if (repository.blocked) return null
            val picking = changes.choosing || typed && message.isNotBlank()
            if (chosen.isNotEmpty() || !allChosen && picking) return GitStep.COMMIT
            if (repository.branch == null || repository.head == null) return null
            if (diverged) return null
            if ((repository.upstream?.behind ?: 0) > 0) return GitStep.PULL
            if ((repository.pushBehind ?: 0) > 0) return null
            val pending = repository.commitsToPush
            if (pending != null) {
                if (pending > 0) return GitStep.PUSH
            } else if (reading?.repository != null && ahead == true && finished != true)
                return GitStep.PUSH
            return GitStep.PUBLISH.takeIf { ahead != null && offersPull }
        }

    private fun busyRefusal() =
        when {
            repository == null || machine.connection == null -> NOT_CONNECTED
            running != null -> BUSY
            else -> null
        }

    private fun blockedRefusal(repository: GitRepository) =
        if (repository.counts.conflicted > 0) "Resolve the conflicts first"
        else repository.operation?.let { "${operationName(it)} is in progress" }

    private fun remoteRefusal(repository: GitRepository) = NO_REMOTE.takeIf {
        repository.noRemote == true && !offersGitHub
    }

    /** Why [step] cannot be done now. */
    fun refusal(step: GitStep): String? {
        busyRefusal()?.let {
            return it
        }
        val repository = repository ?: return NOT_CONNECTED
        if (step == GitStep.FETCH) return NO_REMOTE.takeIf { repository.noRemote == true }
        if (untrusted) return "Trust this folder first"
        blockedRefusal(repository)?.let {
            return it
        }
        if (
            (step == GitStep.COMMIT || step == GitStep.PUBLISH) &&
                explicitChoice &&
                changes.status?.next != null &&
                (changes.loading || allChosen)
        )
            return "Load the remaining files first"
        if (step == GitStep.COMMIT)
            return when {
                chosen.isEmpty() -> "Choose the files to commit"
                message.isBlank() -> "Write a commit message"
                !validCommitMessage(message) -> LONG_MESSAGE
                else -> null
            }
        if (step == GitStep.SWITCH) return null
        if (repository.branch == null) return DETACHED
        return when (step) {
            GitStep.PULL ->
                when {
                    repository.noRemote == true -> NO_REMOTE
                    repository.upstream == null -> "This branch has no upstream"
                    else -> null
                }
            GitStep.PUSH ->
                remoteRefusal(repository) ?: NO_COMMIT.takeIf { repository.head == null }
            GitStep.PUBLISH -> draft?.problem()
            else -> null
        }
    }

    /** Why the changes cannot be committed on a new branch now. */
    val newBranchRefusal
        get() =
            refusal(GitStep.COMMIT)
                ?: NO_COMMIT.takeIf { repository?.head == null }
                ?: "Update the server to do this".takeIf { !writesMessage }

    /** Whether it is known if the branch can get a pull request, and why not when it cannot. */
    val showsPull
        get() = reading != null && (offersPull || pullRefusal != null)

    /** Why no pull request can be opened now. An untrusted folder is trusted in the form. */
    val pullRefusal: String?
        get() {
            busyRefusal()?.let {
                return it
            }
            val repository = repository ?: return NOT_CONNECTED
            blockedRefusal(repository)?.let {
                return it
            }
            if (repository.branch == null) return DETACHED
            return if (offersPull) null else reading?.let { pullObstacle(repository, it) }
        }

    private fun pullObstacle(repository: GitRepository, read: PullReading): String? {
        val link = read.pullRequest?.takeIf { it.head == repository.branch }
        return when {
            read.repository == null -> "This repository is not on GitHub"
            (repository.pushBehind ?: 0) > 0 -> "Bring the remote commits into this branch first"
            mainBranch != null -> "This is the main branch. Start a branch first"
            link?.state == "open" || link?.state == "draft" -> "#${link.number} is already open"
            link?.state == "merged" -> "The PR of this branch is merged. Start a new branch"
            chosen.isEmpty() && ahead == false -> "This branch has nothing to open a PR for"
            else -> null
        }
    }

    private fun PullDraft.problem() =
        when {
            destination == null -> "Choose a base branch"
            checkout?.let { it.root != repository?.root || it.head != repository?.head } == true ->
                "The checkout changed. Reopen the form to review it"
            checkout?.index != null && checkout?.index != repository?.index ->
                "The staged files changed. Reopen the form to review them"
            reused -> "This pull request is already open"
            title.isBlank() -> "Write a title"
            !validPullTitle(title) -> "Use one line of up to 256 characters for the title"
            !validPullBody(body) -> "Use up to 65,536 characters for the description"
            base.isNotBlank() && !validBranchName(base.trim()) ->
                "Use a valid branch name of up to 255 bytes"
            chosen.isEmpty() -> null
            message.isBlank() -> "Write a commit message"
            !validCommitMessage(message) -> LONG_MESSAGE
            else -> null
        }

    /** Follows what was read of the folder. */
    fun accept(repository: GitRepository?, more: Boolean) {
        if (publishing && draft?.checkout == null) draft?.checkout = repository
        if (
            publishing &&
                running == null &&
                draft?.branch != null &&
                draft?.branch != repository?.branch
        )
            publishing = false
        if (repository?.complete == true && !repository.truncated) {
            val paths = repository.entries.map { it.path }.toSet()
            left.keys.retainAll(paths + keptOut)
            included.keys.retainAll(paths)
            restage.retainAll(paths)
        }
        if (laterPages != PageChoice.ALL && repository != null)
            initialize(choosable.filter { it.path !in listed }, laterPages)
        if (!more && explicitChoice && known == null) known = listed
        listed = repository?.entries.orEmpty().map { it.path }.toSet()
        repository?.let(::compare)
        repository?.let(::settle)
        if (repository != null) readPull()
        if (cannotWrite != null && machine.connection.let { it != null && it !== cannotWrite }) {
            cannotWrite = null
            textWanted = true
        }
        updateSelection()
    }

    private fun updateSelection() {
        if (!serverChooses)
            for (entry in choosable) if (entry.excludedByDefault && !chosen(entry))
                left[entry.path] = Unit
        val staged = usesIndex || matchesIndex && restage.isEmpty() && included.isEmpty()
        val files = if (staged) chosen.filter { it.staged != null } else chosen
        val next =
            if (!staged && files.any { it.keepsPartialChange }) null
            else
                MessageSelection(
                    repository?.head,
                    staged,
                    !staged && !serverChooses,
                    files.withRenameSources(),
                )
        if (messageSelection != next) {
            messageSelection = next
            writingMessage = false
            if (!typed) message = ""
            textWanted = true
        }
        writeWanted()
    }

    /** Writes the text that the changes need, once the person sees them. */
    fun writeWanted() {
        if (!textWanted || !changes.watched || changes.loading || repository == null) return
        textWanted = false
        writeText(false)
    }

    private fun settle(repository: GitRepository) {
        val commit = unanswered?.takeIf { it.answeredBy(repository) } ?: return
        unanswered = null
        if (commit.madeIn(repository)) {
            problem = null
            draft?.run { if (message == commit.formMessage) message = "" }
            commitMade(commit.message)
        }
    }

    private fun commitMade(message: String) {
        committed = true
        unanswered = null
        changes.choosing = false
        forgetMessage(message)
    }

    fun wantMessage() {
        textWanted = true
    }

    fun type(text: String) {
        edits++
        typed = text.isNotEmpty()
        message = text
        replaced = null
    }

    /** Writes the text again, also over what the person typed. */
    fun writeAgain() = writeText(true)

    fun undoWritten() {
        replaced?.let(::type)
    }

    private fun writeText(asked: Boolean) {
        val connection = machine.connection ?: return
        if (writingMessage || !canWriteMessage || chosen.isEmpty() || typed && !asked) return
        val selection = messageSelection ?: return
        val paths = if (selection.named) selection.paths else null
        val before = edits
        writingMessage = true
        if (asked) problem = null
        machine.scope.launch {
            val result =
                try {
                    machine.actions.write(connection) {
                        send(gitWriteMessage(session, paths, selection.staged))
                    }
                } finally {
                    if (selection === messageSelection) writingMessage = false
                }
            if (selection !== messageSelection) return@launch
            when (result) {
                is SessionResult.Success -> {
                    val text = result.value.text
                    if (before != edits || text.isEmpty()) return@launch
                    if (typed) replaced = message.takeIf { it != text && it.isNotBlank() }
                    typed = false
                    message = text
                }
                is SessionResult.Failure ->
                    if (result.code == ErrorCodes.UNKNOWN_METHOD) cannotWrite = connection
                    else if (asked) problem = result.problem()
                null -> Unit
            }
        }
    }

    private fun forgetMessage(text: String) {
        known = null
        fresh = emptySet()
        included.clear()
        restage.clear()
        reviewedIndex = null
        explicitChoice = false
        laterPages = PageChoice.ALL
        replaced = null
        if (message != text) return
        typed = false
        message = ""
        textWanted = true
    }

    /** The server saw the pull request or its checks change. */
    fun pullChanged() {
        if (reading != null) readPull()
    }

    fun readPull() {
        val connection = machine.connection ?: return
        val uncommitted = repository?.entries.orEmpty().map { it.path }.toSet()
        val own = ++reads
        machine.scope.launch {
            val read = machine.actions.pullRequest(connection, session) { own == reads }
            val changed = machine.actions.branchChanges(connection, session)
            if (own != reads) return@launch
            ahead =
                when (changed) {
                    is SessionResult.Failure -> true
                    is SessionResult.Success ->
                        with(changed.value) {
                            base == null ||
                                more ||
                                paths.any { it !in uncommitted } ||
                                committed && uncommitted.isNotEmpty()
                        }
                }
            when (read) {
                is SessionResult.Success -> {
                    readFailure = null
                    reading = read.value
                    if (publishing && running == null && !offersPull && draft?.reused != true)
                        publishing = false
                }
                is SessionResult.Failure ->
                    readFailure =
                        read.displayMessage().takeIf { read.code != ErrorCodes.UNKNOWN_METHOD }
            }
        }
    }

    fun switchBranch(branch: GitBranch, close: () -> Unit) {
        if (!branch.inUse) switchBranch(gitSwitchBranch(target, branch.name, branch.remote), close)
    }

    fun createBranch(name: String, close: () -> Unit) {
        if (
            machine.connection?.features?.contains(GIT_CREATE_BRANCH) == true &&
                validBranchName(name)
        )
            switchBranch(gitCreateBranch(target, name), close)
    }

    private fun switchBranch(call: SessionCall<GitWritten>, close: () -> Unit) {
        if (running != null || refusal(GitStep.SWITCH) != null) return
        run(GitStep.SWITCH, { send(call) }) {
            changes.take(it.status)
            close()
        }
    }

    val offersGitHub: Boolean
        get() =
            repository?.noRemote == true &&
                machine.connection?.features?.contains(PUT_ON_GITHUB) == true

    var creation by mutableStateOf<GitHubDraft?>(null)
        private set

    fun openGitHub() {
        if (creation != null || running != null || !offersGitHub || refusal(GitStep.PUSH) != null)
            return
        val checkout = repository ?: return
        run(GitStep.PUSH, { send(repositoryOwners(target)) }) {
            creation = GitHubDraft(checkout, it)
        }
    }

    fun closeGitHub() {
        creation = null
        problem = null
    }

    fun putFolder(owner: String, name: String, private: Boolean) {
        val form = creation ?: return
        if (running != null || refusal(GitStep.PUSH) != null || owner !in form.owners) return
        run(
            GitStep.PUSH,
            {
                pushChecked(form.checkout) { checkout ->
                    send(putOnGitHub(target, owner, name, private, checkout))
                }
            },
        ) {
            closeGitHub()
            changes.take(it.status)
            readPull()
        }
    }

    /** Does [step]. A commit can be pushed right after it, with [thenPush]. */
    fun start(step: GitStep, thenPush: Boolean = false, expected: GitRepository? = null) {
        if (step == GitStep.PUSH && offersGitHub) return openGitHub()
        if (running != null) return
        problem = refusal(step)?.let { GitProblem("$it.") }
        if (problem != null) return
        val written = message
        val before = repository ?: return
        val connection = machine.connection ?: return
        val id =
            if (
                "git-stop" in connection.features &&
                    step in listOf(GitStep.PUSH, GitStep.PULL, GitStep.FETCH)
            )
                java.util.UUID.randomUUID().toString()
            else null
        transfer = id?.let { Transfer(connection, it) }
        run(step, { change(step, id, expected, before) }) {
            if (step == GitStep.COMMIT) commitMade(written)
            changes.take(it.status)
            if (step == GitStep.BRANCH) readPull()
            if (thenPush) {
                val after = it.status?.repository
                when {
                    machine.connection != connection ||
                        before.branch == null ||
                        after == null ||
                        before.root != after.root ||
                        before.branch != after.branch ||
                        it.commit == null ||
                        after.head != it.commit ->
                        problem =
                            GitProblem(
                                "Committed, but the repository, branch or commit changed. Nothing was pushed."
                            )
                    GIT_PUSH_EXPECTED !in connection.features ->
                        problem =
                            GitProblem(
                                "Committed, but this server cannot check the branch and commit. Check them and push separately."
                            )
                    else -> start(GitStep.PUSH, expected = after)
                }
            }
        }
    }

    /** Makes a branch that is named after the message and commits there, without a push. */
    fun commitOnNewBranch() {
        if (running != null) return
        problem = newBranchRefusal?.let { GitProblem("$it.") }
        if (problem != null) return
        val before = repository ?: return
        val order = Order()
        run(
            GitStep.BRANCH,
            { commitOnNewBranch(before, order) },
            commits = true,
        ) {
            commitMade(order.message)
            changes.take(it.status)
            outcome = "Committed ${it.commit.orEmpty().take(SHORT_ID)} on ${branchMade.orEmpty()}."
        }
    }

    private suspend fun SessionActions.Writes.commitOnNewBranch(
        before: GitRepository,
        order: Order,
    ): SessionResult<GitWritten> {
        when (val latest = checkedStatus()) {
            is SessionResult.Failure -> return latest
            is SessionResult.Success ->
                changedSince(before, latest.value)?.let {
                    return it
                }
        }
        val started =
            when (val made = startBranch(order.message.branchHint())) {
                is SessionResult.Failure -> return made
                is SessionResult.Success -> made.value
            }
        val moved = before.copy(branch = started.branch)
        branchMade = started.branch
        running = GitStep.COMMIT
        if (message == order.message) {
            edits++
            typed = true
        }
        val status =
            started.status
                ?: when (val latest = checkedStatus()) {
                    is SessionResult.Failure -> return latest
                    is SessionResult.Success -> latest.value
                }
        return changedSince(moved, status) ?: commitChosen(moved, order)
    }

    private suspend fun SessionActions.Writes.changedSince(
        before: GitRepository,
        status: GitStatus,
    ): SessionResult.Failure? {
        val was = before.index
        val now = status.repository?.index
        val known = was != null && now != null
        val checked = checked(status, before, checkIndex = !known)
        return checked as? SessionResult.Failure
            ?: SessionResult.Failure(STAGED_CHANGED).takeIf { known && was != now }
    }

    private suspend fun SessionActions.Writes.startBranch(hint: String) =
        send(gitStartBranch(target, hint)).also {
            if (it is SessionResult.Failure && it.code == ErrorCodes.UNKNOWN_METHOD)
                cannotWrite = machine.connection
        }

    private suspend fun SessionActions.Writes.change(
        step: GitStep,
        id: String?,
        expected: GitRepository?,
        before: GitRepository,
    ) =
        when (step) {
            GitStep.COMMIT -> commitChosen(before)
            GitStep.FETCH -> send(gitFetch(target, id))
            GitStep.PULL -> send(gitPull(target, id))
            GitStep.PUSH ->
                if (expected != null) send(gitPush(target, id, expected))
                else pushChecked(before) { send(gitPush(target, id, checkout = it)) }
            GitStep.SWITCH -> error("Choose a branch first")
            GitStep.BRANCH -> startBranch(message.ifBlank { "Changes" }.branchHint())
            GitStep.PUBLISH -> error("A pull request has its own form")
        }

    private suspend fun SessionActions.Writes.pushChecked(
        before: GitRepository,
        push: suspend (GitRepository?) -> SessionResult<GitWritten>,
    ): SessionResult<GitWritten> {
        if (before.head == null) return SessionResult.Failure("Make a commit first.")
        if (machine.connection?.features?.contains(GIT_PUSH_CHECKOUT) == true) return push(before)
        return when (val latest = checkedStatus(before)) {
            is SessionResult.Failure -> latest
            is SessionResult.Success -> push(null)
        }
    }

    private val canAutoStage
        get() = machine.connection?.features?.contains(GIT_AUTO_STAGE) == true

    private val checksPublish
        get() = machine.connection?.features?.contains(PULL_PUBLISH_EXPECTED) == true

    private suspend fun SessionActions.Writes.checkedStatus(
        expected: GitRepository? = null,
        after: StatusCursor? = null,
        checkIndex: Boolean = false,
    ): SessionResult<GitStatus> =
        when (val latest = send(gitStatus(target, after))) {
            is SessionResult.Failure -> latest
            is SessionResult.Success -> checked(latest.value, expected, checkIndex)
        }

    private suspend fun SessionActions.Writes.checked(
        latest: GitStatus,
        expected: GitRepository?,
        checkIndex: Boolean,
    ): SessionResult<GitStatus> {
        val repo = latest.repository
        if (
            expected != null &&
                (repo == null ||
                    repo.root != expected.root ||
                    repo.branch != expected.branch ||
                    repo.head != expected.head)
        )
            return SessionResult.Failure(CHECKOUT_CHANGED)
        if (checkIndex && expected != null)
            when (val files = checkedEntries(latest)) {
                is SessionResult.Failure -> return files
                is SessionResult.Success ->
                    if (expected.entries.stagedFiles() != files.value.stagedFiles())
                        return SessionResult.Failure(STAGED_CHANGED)
            }
        return SessionResult.Success(latest)
    }

    private suspend fun SessionActions.Writes.checkedEntries(
        status: GitStatus,
        all: Boolean = false,
    ): SessionResult<List<GitEntry>> {
        val repo = status.repository ?: return SessionResult.Failure("Refresh and try again.")
        val entries = repo.entries.toMutableList()
        var staged = entries.count { it.staged != null }
        var after = status.next
        while (repo.complete && (all || staged < repo.counts.staged) && after != null) {
            val page =
                when (val latest = checkedStatus(repo, after)) {
                    is SessionResult.Failure -> return latest
                    is SessionResult.Success -> latest.value
                }
            val more = page.repository ?: break
            if (
                !more.complete ||
                    more.index != repo.index ||
                    more.counts.staged != repo.counts.staged
            )
                break
            if (page.next == after) break
            entries.addAll(more.entries)
            staged += more.entries.count { it.staged != null }
            after = page.next
        }
        if (
            !repo.complete ||
                all && after != null ||
                entries.filter { it.staged != null }.distinctBy { it.path }.size.toLong() !=
                    repo.counts.staged
        )
            return SessionResult.Failure("Cannot check all staged files.")
        return SessionResult.Success(entries)
    }

    private fun GitRepository.reviewStamp(files: List<GitEntry> = entries) =
        index ?: files.stagedFiles().hashCode().toString()

    private fun List<GitEntry>.stagedFiles() = filter {
        it.staged != null
    }
        .map { Triple(it.path, it.oldPath, it.staged) }

    /** What the person asked to commit, which a later read of the folder does not change. */
    private inner class Order {
        val message = this@GitWork.message
        val selection = selection()
        val files = checkedFiles()
    }

    private suspend fun SessionActions.Writes.commitChosen(
        before: GitRepository,
        order: Order = Order(),
    ): SessionResult<GitWritten> {
        var checkout = before.takeIf {
            machine.connection?.features?.contains(GIT_COMMIT_CHECKOUT) == true
        }
        val automatic = order.selection == null && before.counts.staged == 0L
        val all = automatic && canAutoStage
        val stageFirst = order.selection != null || automatic && !all
        if (stageFirst) {
            if (automatic) {
                val latest = checkedStatus(before, checkIndex = true)
                if (latest is SessionResult.Failure) return latest
            }
            when (val staged = stage(order.selection, checkout, before = before)) {
                is SessionResult.Failure -> return staged
                is SessionResult.Success -> checkout = staged.value
            }
        }
        val checkIndex = !stageFirst && checkout?.index == null
        if (checkout == null || checkIndex) {
            val latest = checkedStatus(before, checkIndex = checkIndex)
            if (latest is SessionResult.Failure) return latest
        }
        sending = SentCommit(before, order.files, order.message, null)
        return send(gitCommit(target, order.message.trim(), all, checkout))
    }

    private fun checkedFiles() = choosable.filter(::checked).mapTo(mutableSetOf()) { it.path }

    private suspend fun SessionActions.Writes.publishPlan(
        plan: PullPlan,
        text: String,
        selection: Selection?,
        formMessage: String? = null,
    ): SessionResult<PublishedPull> {
        val checkIndex = plan.commit != null && selection == null && plan.expected?.index == null
        if (!checksPublish || checkIndex) {
            val latest = checkedStatus(plan.expected, checkIndex = checkIndex)
            if (latest is SessionResult.Failure) return latest
        }
        if (plan.commit == null) return send(publishPullRequest(session, plan))
        var checked = plan
        if (selection != null) {
            if (!checksPublish) {
                when (val latest = send(getPullRequest(session))) {
                    is SessionResult.Failure -> return latest
                    is SessionResult.Success ->
                        if (latest.value.repository != plan.repository)
                            return SessionResult.Failure("The push destination changed.")
                }
            }
            when (val staged = stage(selection, plan.expected, plan.repository)) {
                is SessionResult.Failure -> return staged
                is SessionResult.Success -> checked = checked.copy(expected = staged.value)
            }
        }
        sending = repository?.let { SentCommit(it, checkedFiles(), text, formMessage) }
        return send(publishPullRequest(session, checked))
    }

    private fun <T> run(
        step: GitStep,
        action: suspend SessionActions.Writes.() -> SessionResult<T>,
        commits: Boolean = step == GitStep.COMMIT || step == GitStep.PUBLISH,
        done: (T) -> Unit,
    ) {
        val connection = machine.connection ?: return
        if (commits && indexChangedSinceReview(repository?.reviewStamp())) {
            problem = GitProblem(STAGED_CHANGED)
            return
        }
        problem = null
        outcome = null
        sending = null
        branchMade = null
        running = step
        machine.scope.launch {
            val result =
                try {
                    machine.actions.write(connection) { action() }
                } finally {
                    stopping = false
                    transfer = null
                    running = null
                }
            when (result) {
                is SessionResult.Success -> done(result.value)
                is SessionResult.Failure -> {
                    problem = result.problem().after(branchMade, result.replyLost)
                    if (result.replyLost) sending?.let { unanswered = it }
                    changes.load()
                }
                null -> problem = GitProblem("$NOT_CONNECTED.")
            }
        }
    }

    private fun SessionResult.Failure.problem() =
        GitProblem(
            if (code == ErrorCodes.UNKNOWN_METHOD) OLD_SERVER else displayMessage(),
            code == "forge_signed_out" ||
                code == ErrorCodes.AUTHENTICATION_FAILED && reading?.repository != null,
            oldServer = code == ErrorCodes.UNKNOWN_METHOD,
            interrupted = code == "git_interrupted",
        )

    private fun GitProblem.after(branch: String?, lost: Boolean): GitProblem {
        if (branch == null || message == CHECKOUT_CHANGED) return this
        val commit = if (lost) "" else ", but were not committed"
        return copy(message = "The changes are now on $branch$commit. $message", halfway = true)
    }

    private fun List<GitEntry>.withRenameSources() = flatMap { file ->
        listOfNotNull(file.path, file.oldPath.takeIf { file.staged == "renamed" })
    }
        .distinct()

    private fun GitEntry.needsStaging(allowed: Set<String>, replacements: Set<String>) =
        if (leftOut) path in allowed else staged == null || path in replacements

    private val GitEntry.keepsPartialChange
        get() = unstaged != null && !needsStaging(included.keys, restage)

    private inner class Selection {
        val files = chosen
        val allowed = included.keys.toSet()
        val replacements = restage.toSet()
        val keepsPartialChange = files.any { it.keepsPartialChange }
    }

    private fun selection() = if (serverChooses) null else Selection()

    private suspend fun SessionActions.Writes.stage(
        selection: Selection?,
        expected: GitRepository? = null,
        destination: ForgeRepository? = null,
        before: GitRepository? = repository,
    ): SessionResult<GitRepository?> {
        var checkout = expected
        suspend fun writePart(call: SessionCall<GitWritten>): SessionResult.Failure? {
            when (val written = send(call)) {
                is SessionResult.Failure -> return written
                is SessionResult.Success -> {
                    if (reviewedIndex != null)
                        reviewedIndex = written.value.status?.repository?.reviewStamp()
                    if (checkout?.index != null) {
                        val index =
                            written.value.status?.repository?.index
                                ?: return SessionResult.Failure("Refresh and try again.")
                        checkout = checkout?.copy(index = index)
                    }
                }
            }
            return null
        }
        if (selection == null) {
            writePart(gitStage(target, expected = checkout, destination = destination))?.let {
                return it
            }
            return SessionResult.Success(checkout)
        }
        val status =
            when (val latest = checkedStatus(expected ?: before)) {
                is SessionResult.Failure -> return latest
                is SessionResult.Success -> latest.value
            }
        val entries =
            when (val files = checkedEntries(status, all = true)) {
                is SessionResult.Failure -> return files
                is SessionResult.Success -> files.value
            }
        val selected = selection.files.map { it.path }.toSet()
        val current = entries.byPath()
        if (indexChangedSinceReview(status.repository?.reviewStamp(entries)))
            return SessionResult.Failure(STAGED_CHANGED)
        val staged = entries.filter { it.staged != null }.distinctBy { it.path }
        val paths =
            selected
                .mapNotNull { current[it] }
                .filter { it.needsStaging(selection.allowed, selection.replacements) }
                .filterNot { it.staged == "deleted" && it.unstaged == null }
                .map { it.path }
        if (paths.isEmpty() && staged.none { it.path in selected })
            return SessionResult.Failure("The chosen files changed. Refresh and try again.")
        val excluded = staged.filter { it.path !in selected }
        if (excluded.any { it.unstaged != null || it.submodule })
            return SessionResult.Failure(
                "Excluded files have staged changes that differ from disk."
            )
        for (part in excluded.withRenameSources().chunked(MAX_STAGED_PATHS)) {
            writePart(gitUnstage(target, part, checkout, destination))?.let {
                return it
            }
        }
        for (part in paths.chunked(MAX_STAGED_PATHS)) {
            writePart(gitStage(target, part, checkout, destination))?.let {
                return it
            }
        }
        return SessionResult.Success(checkout)
    }

    /** Opens the form of a pull request, with the words written before or new ones. */
    fun compose() {
        problem = null
        outcome = null
        note = null
        publishing = true
        machine.gitHub.readAccount()
        val branch = repository?.branch
        val previous = draft
        if (branch != null && previous?.branch != null && previous.branch != branch) {
            previous.branch?.let { otherDrafts[it] = previous.written() }
            draft = null
        }
        if (draft == null && branch != null) draft = otherDrafts.remove(branch)?.let(::PullDraft)
        val saved = draft
        val form = saved ?: PullDraft(reading?.suggestedBase.orEmpty(), message, branch)
        form.checkout = repository
        form.remote = reading?.repository
        if (branch != null) form.branch = branch
        form.suggested = reading?.suggestedBase ?: form.suggested
        form.reused = false
        draft = form
        if (saved == null) propose()
    }

    private var seen: GitProblem? = null
    private var seenOutcome: String? = null

    fun shown(problem: GitProblem) {
        seen = problem
    }

    fun shownOutcome() {
        seenOutcome = outcome
    }

    fun leaveForm() {
        publishing = false
        if (problem?.waitsToBeSeen != true || problem === seen) problem = null
        if (outcome === seenOutcome) outcome = null
        seen = null
        seenOutcome = null
    }

    /** Goes on after a sign-in to GitHub. */
    fun signedIn() {
        problem = null
        readPull()
    }

    private fun proposal(base: String?, changes: Boolean, selection: Selection?) = kotlin.run {
        val paths = if (changes) selection?.files?.withRenameSources() else null
        if (
            selection?.keepsPartialChange == true ||
                paths != null && (!checksPublish || paths.size !in 1..MAX_STAGED_PATHS)
        )
            proposePullRequest(session, base, false)
        else proposePullRequest(session, base, changes, paths)
    }

    fun propose() {
        val form = draft ?: return
        val connection: Connected = machine.connection ?: return
        if (writing) return
        val base = form.destination?.takeIf(::validBranchName)
        val title = form.title
        val body = form.body
        val request = proposal(base, chosen.isNotEmpty() && !untrusted, selection())
        writing = true
        note = null
        machine.scope.launch {
            val result =
                try {
                    machine.actions.write(connection) {
                        send(request)
                    }
                } finally {
                    writing = false
                }
            if (draft !== form || form.reused || form.destination != base) return@launch
            when (result) {
                is SessionResult.Success -> {
                    if (form.title == title && form.body == body) form.take(result.value)
                    if (!result.value.generated) note = PLAIN_WORDS
                }
                is SessionResult.Failure ->
                    note =
                        if (result.code == ErrorCodes.UNSUPPORTED) NO_WRITER
                        else result.displayMessage()
                null -> note = "$NOT_CONNECTED."
            }
        }
    }

    fun publish() {
        val form = draft ?: return
        if (running != null) return
        problem = refusal(GitStep.PUBLISH)?.let { GitProblem("$it.") }
        if (problem != null) return
        val expected = form.checkout ?: return
        if (expected.branch == null || form.branch != null && form.branch != expected.branch) return
        val selection = selection()
        val commit =
            PullCommit(form.message.trim(), selection == null && expected.counts.staged == 0L)
                .takeIf {
                    chosen.isNotEmpty()
                }
        val plan =
            PullPlan(
                form.title.trim(),
                form.body,
                form.destination,
                form.draft,
                commit,
                expected,
                form.remote ?: reading?.repository,
            )
        run(
            GitStep.PUBLISH,
            {
                publishPlan(plan, message, selection, form.message)
            },
        ) {
            published(it, message, form)
        }
    }

    private fun published(pull: PublishedPull, text: String, form: PullDraft? = null) {
        reading = reading?.copy(pullRequest = pull.pullRequest)
        if (form != null && !pull.created) {
            form.reused = true
            note =
                "This PR was already open. Copy your title and description into GitHub to apply them."
        } else {
            if (form != null) draft = null
            publishing = false
            note = null
        }
        unanswered = null
        forgetMessage(text)
        changes.load()
    }

    /**
     * Commits, pushes and opens the pull request, with a title and a description that are written.
     */
    fun publishNow() {
        if (running != null) return
        problem = refusal(GitStep.COMMIT)?.let { GitProblem("$it.") }
        if (problem != null) return
        val expected = repository ?: return
        if (expected.branch == null) return
        val destination = reading?.repository
        val base = reading?.suggestedBase
        val selection = selection()
        val request = proposal(base, true, selection)
        val all = selection == null && expected.counts.staged == 0L
        val text = message
        run(
            GitStep.PUBLISH,
            {
                val words = send(request)
                if (words is SessionResult.Failure && words.code != ErrorCodes.UNSUPPORTED) words
                else {
                    val written = (words as? SessionResult.Success)?.value
                    val resolved =
                        base
                            ?: written?.base
                            ?: return@run SessionResult.Failure(
                                "Choose a base branch in Open a PR."
                            )
                    val plan =
                        PullPlan(
                            written?.title ?: text.trim().lineSequence().first().take(MAX_TITLE),
                            written?.body.orEmpty(),
                            resolved,
                            false,
                            PullCommit(text.trim(), all),
                            expected,
                            destination,
                        )
                    publishPlan(plan, text, selection)
                }
            },
        ) {
            published(it, text)
        }
    }

    private companion object {
        const val MAX_TITLE = 200
        const val SHORT_ID = 7
        val usualMainBranches = setOf("main", "master")
        const val LONG_MESSAGE = "Use up to 20,000 characters for the commit message"
    }
}

internal val GitRepository.blocked
    get() = operation != null || counts.conflicted > 0

internal fun operationName(operation: String) =
    when (operation) {
        "merge",
        "rebase",
        "cherry-pick",
        "revert",
        "bisect" -> "A $operation"
        else -> "Another Git operation"
    }
