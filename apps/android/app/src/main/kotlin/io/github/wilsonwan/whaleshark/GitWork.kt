package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.FileTarget
import io.github.wilsonwan.whaleshark.protocol.GitEntry
import io.github.wilsonwan.whaleshark.protocol.GitEntryKind
import io.github.wilsonwan.whaleshark.protocol.GitRepository
import io.github.wilsonwan.whaleshark.protocol.GitWritten
import io.github.wilsonwan.whaleshark.protocol.MAX_STAGED_PATHS
import io.github.wilsonwan.whaleshark.protocol.ProjectTrust
import io.github.wilsonwan.whaleshark.protocol.PullCommit
import io.github.wilsonwan.whaleshark.protocol.PullPlan
import io.github.wilsonwan.whaleshark.protocol.PullProposal
import io.github.wilsonwan.whaleshark.protocol.PullReading
import io.github.wilsonwan.whaleshark.protocol.gitCommit
import io.github.wilsonwan.whaleshark.protocol.gitFetch
import io.github.wilsonwan.whaleshark.protocol.gitPull
import io.github.wilsonwan.whaleshark.protocol.gitPush
import io.github.wilsonwan.whaleshark.protocol.gitStage
import io.github.wilsonwan.whaleshark.protocol.gitUnstage
import io.github.wilsonwan.whaleshark.protocol.proposePullRequest
import io.github.wilsonwan.whaleshark.protocol.publishPullRequest
import io.github.wilsonwan.whaleshark.protocol.validBranchName
import io.github.wilsonwan.whaleshark.protocol.validCommitMessage
import io.github.wilsonwan.whaleshark.protocol.validPullBody
import io.github.wilsonwan.whaleshark.protocol.validPullTitle
import io.github.wilsonwan.whaleshark.sessions.SessionActions
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.launch

internal enum class GitStep(val label: String, val doing: String) {
    COMMIT("Commit", "Committing…"),
    FETCH("Fetch", "Fetching…"),
    PULL("Pull", "Pulling…"),
    PUSH("Push", "Pushing…"),
    PUBLISH("Open pull request", "Opening…"),
}

/** Why a step was not done, and whether a sign-in to GitHub can mend it. */
internal data class GitProblem(
    val message: String,
    val signIn: Boolean = false,
    val oldServer: Boolean = false,
)

/** The words of a pull request that is not open yet. */
@Stable
internal class PullDraft(base: String, message: String) {
    var title by mutableStateOf("")
    var body by mutableStateOf("")
    var base by mutableStateOf(base)
    var draft by mutableStateOf(false)
    var message by mutableStateOf(message)

    private var proposed by mutableStateOf<PullProposal?>(null)

    /** Whether the words are the person's own, which a new proposal would replace. */
    val edited
        get() = title != proposed?.title.orEmpty() || body != proposed?.body.orEmpty()

    fun take(proposal: PullProposal) {
        if (message.isBlank() || message == proposed?.title) message = proposal.title
        if (base.isBlank()) base = proposal.base
        title = proposal.title
        body = proposal.body
        proposed = proposal
    }
}

private const val NOT_CONNECTED = "Not connected"
private const val OLD_SERVER =
    "The server is too old to commit, push and open pull requests from here."
private const val NO_WRITER = "This agent cannot suggest pull request text."
private const val PLAIN_WORDS = "The agent did not write this suggestion."

/**
 * What the person does with the changes of a session: which files, with which words, and how far.
 */
@Stable
internal class GitWork(private val machine: MachineSessions, private val changes: SessionChanges) {
    private val session
        get() = changes.session

    private val target = FileTarget.Session(changes.session)
    private val left = mutableStateMapOf<String, Unit>()

    var message by mutableStateOf("")

    /** What runs now, also after its page was left. */
    var running by mutableStateOf<GitStep?>(null)
        private set

    var problem by mutableStateOf<GitProblem?>(null)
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

    var draft by mutableStateOf<PullDraft?>(null)
        private set

    var publishing by mutableStateOf(false)
        private set

    var writing by mutableStateOf(false)
        private set

    /** What to know about the words that were asked for last. */
    var note by mutableStateOf<String?>(null)
        private set

    private var reads = 0

    private val repository
        get() = changes.status?.repository

    val choosable
        get() = repository?.entries.orEmpty().filter { it.kind != GitEntryKind.CONFLICTED }

    val chosen
        get() = choosable.filter { it.path !in left }

    fun chosen(entry: GitEntry) = entry.path !in left

    fun choose(entry: GitEntry, chosen: Boolean) {
        if (chosen) left.remove(entry.path) else left[entry.path] = Unit
    }

    fun chooseAll(chosen: Boolean) {
        left.clear()
        if (!chosen) for (entry in choosable) left[entry.path] = Unit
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

    val diverged
        get() = repository?.upstream?.let { (it.ahead ?: 0) > 0 && (it.behind ?: 0) > 0 } == true

    /** Whether the branch can get a pull request that it does not have. */
    val offersPull: Boolean
        get() {
            val read = reading ?: return false
            if (read.repository == null || read.branch == null) return false
            if (read.branch == read.suggestedBase) return false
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
            if (choosable.isNotEmpty() && (chosen.isNotEmpty() || message.isNotBlank()))
                return GitStep.COMMIT
            if (repository.branch == null || repository.head == null) return null
            val upstream = repository.upstream?.takeUnless { it.gone }
            if (upstream != null) {
                if (diverged) return null
                if ((upstream.behind ?: 0) > 0) return GitStep.PULL
                if ((upstream.ahead ?: 0) > 0) return GitStep.PUSH
            } else if (reading?.repository != null && ahead == true && finished != true)
                return GitStep.PUSH
            return GitStep.PUBLISH.takeIf { ahead != null && offersPull }
        }

    /** Why [step] cannot be done now. */
    fun refusal(step: GitStep): String? {
        val repository = repository ?: return NOT_CONNECTED
        if (machine.connection == null) return NOT_CONNECTED
        if (step == GitStep.FETCH) return null
        if (untrusted) return "Trust this folder first"
        if (repository.counts.conflicted > 0) return "Resolve the conflicts first"
        repository.operation?.let {
            return "${operationName(it)} is in progress"
        }
        if (step == GitStep.COMMIT)
            return when {
                chosen.isEmpty() -> "Choose the files to commit"
                message.isBlank() -> "Write a commit message"
                !validCommitMessage(message) -> LONG_MESSAGE
                else -> null
            }
        if (repository.branch == null) return "HEAD is detached"
        return when (step) {
            GitStep.PULL -> "This branch has no upstream".takeIf { repository.upstream == null }
            GitStep.PUBLISH -> draft?.problem()
            else -> null
        }
    }

    private fun PullDraft.problem() =
        when {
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
    fun accept(repository: GitRepository?) {
        if (repository?.complete == true && !repository.truncated) {
            val paths = repository.entries.map { it.path }.toSet()
            left.keys.retainAll(paths)
        }
        if (repository != null) readPull()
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
                    if (publishing && running == null && !offersPull) {
                        publishing = false
                        draft = null
                    }
                }
                is SessionResult.Failure ->
                    readFailure =
                        read.displayMessage().takeIf { read.code != ErrorCodes.UNKNOWN_METHOD }
            }
        }
    }

    fun start(step: GitStep) {
        if (running != null) return
        problem = refusal(step)?.let { GitProblem("$it.") }
        if (problem != null) return
        val written = message
        run(step, { change(step) }) {
            if (step == GitStep.COMMIT) {
                committed = true
                if (message == written) message = ""
            }
            changes.take(it.status)
        }
    }

    private suspend fun SessionActions.Writes.change(step: GitStep) =
        when (step) {
            GitStep.COMMIT ->
                stage() as? SessionResult.Failure ?: send(gitCommit(target, message.trim()))
            GitStep.FETCH -> send(gitFetch(target))
            GitStep.PULL -> send(gitPull(target))
            GitStep.PUSH -> send(gitPush(target))
            GitStep.PUBLISH -> error("A pull request has its own form")
        }

    private fun <T> run(
        step: GitStep,
        action: suspend SessionActions.Writes.() -> SessionResult<T>,
        done: (T) -> Unit,
    ) {
        val connection = machine.connection ?: return
        problem = null
        running = step
        machine.scope.launch {
            val result =
                try {
                    machine.actions.write(connection) { action() }
                } finally {
                    running = null
                }
            when (result) {
                is SessionResult.Success -> done(result.value)
                is SessionResult.Failure -> {
                    problem = result.problem()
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
        )

    /** Stages the chosen files and nothing else. */
    private suspend fun SessionActions.Writes.stage(): SessionResult<GitWritten> {
        val files = chosen
        if (files.size == choosable.size) return send(gitStage(target))
        var last = send(gitUnstage(target))
        val paths = files.flatMap {
            listOfNotNull(it.path, it.oldPath.takeIf { _ -> it.staged == "renamed" })
        }
        for (part in paths.chunked(MAX_STAGED_PATHS)) {
            if (last is SessionResult.Failure) return last
            last = send(gitStage(target, part))
        }
        return last
    }

    /** Opens the form of a pull request, with the words written before or new ones. */
    fun compose() {
        problem = null
        publishing = true
        machine.gitHub.readAccount()
        if (draft != null) return
        draft = PullDraft(reading?.suggestedBase.orEmpty(), message)
        propose()
    }

    fun leaveForm() {
        publishing = false
        problem = null
    }

    /** Goes on after a sign-in to GitHub. */
    fun signedIn() {
        problem = null
        readPull()
    }

    fun propose() {
        val form = draft ?: return
        val connection: Connected = machine.connection ?: return
        if (writing) return
        val base = form.base.trim().takeIf { it.isNotEmpty() && validBranchName(it) }
        val title = form.title
        val body = form.body
        val commits = chosen.isNotEmpty() && !untrusted
        writing = true
        note = null
        machine.scope.launch {
            val result =
                try {
                    machine.actions.write(connection) {
                        val staged =
                            if (commits && (repository?.counts?.staged != 0L || !allChosen)) stage()
                            else null
                        staged as? SessionResult.Failure
                            ?: send(proposePullRequest(session, base, commits))
                    }
                } finally {
                    writing = false
                }
            if (draft !== form) return@launch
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

    val allChosen
        get() = chosen.size == choosable.size

    fun publish() {
        val form = draft ?: return
        if (running != null) return
        problem = refusal(GitStep.PUBLISH)?.let { GitProblem("$it.") }
        if (problem != null) return
        val all = allChosen
        val commit = PullCommit(form.message.trim(), all).takeIf { chosen.isNotEmpty() }
        val plan =
            PullPlan(
                form.title.trim(),
                form.body,
                form.base.trim().ifEmpty { null },
                form.draft,
                commit,
            )
        run(
            GitStep.PUBLISH,
            {
                val staged = if (commit != null && !all) stage() else null
                staged as? SessionResult.Failure ?: send(publishPullRequest(session, plan))
            },
        ) {
            reading = reading?.copy(pullRequest = it.pullRequest)
            draft = null
            publishing = false
            note = null
            message = ""
            changes.load()
        }
    }

    private companion object {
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
