package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.NonRestartableComposable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.GitRepository
import io.github.wilsonwan.whaleshark.protocol.ProjectTrust
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.util.Locale
import kotlinx.coroutines.launch

private const val HOOKS_WHY =
    "This folder is not trusted. A commit, pull or push can run the folder’s own Git hooks on the computer."
private const val SHORT_FORM = 0.6f

private fun grouped(count: Long) = String.format(Locale.US, "%,d", count)

internal fun GitRepository.upstreamLine(): String? {
    val upstream = upstream ?: return null
    if (upstream.gone) return "${upstream.name} is gone from the remote"
    val parts =
        listOfNotNull(
            upstream.ahead?.takeIf { it > 0 }?.let { "${grouped(it)} ahead" },
            upstream.behind?.takeIf { it > 0 }?.let { "${grouped(it)} behind" },
        )
    return "${upstream.name}, ${parts.joinToString().ifEmpty { "up to date" }}"
}

/** What is wrong and what to ask the agent for, while the folder can take no commit. */
private fun GitRepository.trouble(): Pair<String, String>? {
    val conflicted = counts.conflicted
    val running = operation?.let(::operationName)
    val what = running?.substringAfter(' ')
    return when {
        conflicted > 0 -> {
            val files = if (conflicted == 1L) "1 file is" else "$conflicted files are"
            val ending = what?.let { " and finish the $it" }.orEmpty()
            "$files in conflict. Commit, pull and push are off until that is resolved." to
                "Resolve the Git conflicts in this folder$ending."
        }
        running != null ->
            "$running is in progress. Commit, pull and push are off until it is finished." to
                "Finish the $what in this folder."
        else -> null
    }
}

/** Draws the caller again when what [GitWork.refusal] reads of the machine changes. */
@Composable
@NonRestartableComposable
internal fun FollowRefusals(machine: MachineSessions) {
    machine.link.state.collectAsState().value
    machine.link.directory.snapshot.collectAsState().value
}

/** An entry that is off for as long as there is a [refusal], and says it. */
internal fun reasonedEntry(
    label: String,
    icon: ImageVector,
    tag: String,
    refusal: String?,
    act: () -> Unit,
) = MenuEntry(label, icon, enabled = refusal == null, tag = tag, detail = refusal, act = act)

/** The menu of the changes, for what is not the next step. */
@Composable
internal fun gitMenu(machine: MachineSessions, changes: SessionChanges): List<MenuEntry> {
    FollowRefusals(machine)
    val work = changes.work
    if (changes.status?.repository == null) return emptyList()
    fun entry(step: GitStep, icon: ImageVector): MenuEntry {
        val tag = "git-${step.name.lowercase()}"
        return if (work.canStop && work.running == step)
            MenuEntry("Stop", icon, tag = tag, act = work::stop)
        else reasonedEntry(step.label, icon, tag, work.refusal(step)) { work.start(step) }
    }
    return listOfNotNull(
        if (work.showsPull)
            reasonedEntry(
                GitStep.PUBLISH.label,
                LineIcons.gitPullRequest,
                "git-publish",
                work.pullRefusal,
                work::compose,
            )
        else null,
        entry(GitStep.FETCH, LineIcons.cloud),
        entry(GitStep.PULL, LineIcons.arrowDown),
        if (work.offersGitHub)
            reasonedEntry(
                "Put on GitHub",
                LineIcons.arrowUp,
                "git-github",
                work.refusal(GitStep.PUSH)
                    ?: "The form is open below".takeIf { work.creation != null },
                work::openGitHub,
            )
        else entry(GitStep.PUSH, LineIcons.arrowUp),
        MenuEntry("Refresh", LineIcons.refreshCw, divided = true, tag = "git-refresh") {
            changes.load()
        },
    )
}

@Composable
private fun PanelColumn(room: Dp, side: Dp, content: @Composable ColumnScope.() -> Unit) =
    Column(
        Modifier.fillMaxWidth()
            .heightIn(max = room * SHORT_FORM)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = side, vertical = 8.dp),
        Arrangement.spacedBy(8.dp),
        content = content,
    )

/** Why the last step was not done, with the sign-in where that mends it. */
@Composable
private fun Problem(machine: MachineSessions, work: GitWork) {
    val problem = work.problem ?: return
    if (problem.waitsToBeSeen) SideEffect { work.shown(problem) }
    val text = remember(problem) { revealHidden(problem.message) }
    Text(
        text,
        Modifier.testTag("git-problem").semantics { liveRegion = LiveRegionMode.Polite },
        color =
            if (problem.interrupted) MaterialTheme.colorScheme.onSurfaceVariant
            else MaterialTheme.colorScheme.error,
        inlineContent = marks,
    )
    if (problem.oldServer) UpdateHere(machine)
    if (problem.signIn) GitHubSignInButton(machine.gitHub, "git-sign-in", Modifier.fillMaxWidth())
}

@Composable
private fun Outcome(work: GitWork) {
    val outcome = work.outcome ?: return
    SideEffect(work::shownOutcome)
    Text(
        remember(outcome) { fileLabel(outcome) },
        Modifier.padding(horizontal = 8.dp).testTag("git-outcome").semantics {
            liveRegion = LiveRegionMode.Polite
        },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
        inlineContent = marks,
    )
}

/** The next step with the session's changes, at the lower edge of their page. */
@Composable
internal fun GitPanel(
    machine: MachineSessions,
    changes: SessionChanges,
    room: Dp,
    openLinks: (() -> Unit)?,
    askAgent: (String) -> Unit,
) {
    val work = changes.work
    val repository = changes.status?.repository ?: return
    work.creation?.let {
        PanelColumn(room, 12.dp) {
            Problem(machine, work)
            GitHubForm(work, it)
        }
        return
    }
    val trouble = repository.trouble()
    val next = work.next
    val running = work.running
    val step = running ?: next
    val unread = work.readFailure?.takeIf { next == null && repository.entries.isEmpty() }
    val pull = work.pull.takeIf { step == null }
    val asks = trouble != null || work.diverged || work.problem != null || unread != null
    val leftOut = trouble == null && work.leftOut.isNotEmpty()
    if (step == null && pull == null && !asks && !leftOut && work.outcome == null) return
    PanelColumn(room, 12.dp) {
        Problem(machine, work)
        Outcome(work)
        when {
            work.canStop ->
                StepButton(checkNotNull(running), work, Modifier.fillMaxWidth(), work::stop)
            trouble != null -> Ask(trouble.first, trouble.second, askAgent)
            step != null && untrusted(machine, work) -> Trust(machine, work)
            work.diverged && next == null && running == null ->
                Ask(
                    "This branch and ${repository.upstream?.name.orEmpty()} both have commits that the other has not.",
                    "Bring this branch and its upstream together, then push it.",
                    askAgent,
                )
            next == GitStep.COMMIT || running == GitStep.COMMIT -> CommitPanel(machine, changes)
            step != null ->
                StepButton(step, work, Modifier.fillMaxWidth()) {
                    if (step == GitStep.PUBLISH) work.compose() else work.start(step)
                }
            unread != null -> FailureLine(unread, "git-read-again", work::readPull)
        }
        if (leftOut && running == null) LeftOutLine(work)
        if (pull != null) PullLine(pull, openLinks)
    }
}

/** What only the agent or a terminal can mend. The [request] goes into the message box. */
@Composable
private fun Ask(why: String, request: String, askAgent: (String) -> Unit) {
    Explained(why)
    Action("Ask the agent", "git-ask", Modifier.fillMaxWidth(), look = Look.FILLED) {
        askAgent(request)
    }
}

@Composable
private fun untrusted(machine: MachineSessions, work: GitWork) =
    work.project?.let { projectOf(machine, it) }?.trust == ProjectTrust.UNTRUSTED

@Composable
private fun Trust(machine: MachineSessions, work: GitWork) {
    val project = work.project ?: return
    val connected by machine.link.state.collectAsState()
    var busy by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    Explained("$HOOKS_WHY $TRUST_WHY")
    failure?.let { MessageLine(it) }
    Action(
        "Trust",
        "git-trust",
        Modifier.fillMaxWidth(),
        enabled = !busy,
        look = Look.FILLED,
    ) {
        val connection =
            connected as? io.github.wilsonwan.whaleshark.connection.MachineState.Connected
        if (connection == null) {
            failure = "Not connected to ${machine.name}."
            return@Action
        }
        busy = true
        failure = null
        machine.scope.launch {
            val result =
                machine.actions.write(connection) { setTrust(project, ProjectTrust.TRUSTED) }
            failure = (result as? SessionResult.Failure)?.displayMessage()
            busy = false
        }
    }
}

/** Says that what is shown can be older than what the agent does right now. */
@Composable
internal fun AgentWorking(machine: MachineSessions, session: String) {
    val directory by machine.link.directory.snapshot.collectAsState()
    val data = directory.session(session)?.data as? EntityData.Session
    if (data?.running == true)
        Caption(
            "The agent is working in this folder. Its changes show here when its turn ends, or when you refresh.",
            Modifier.padding(bottom = 8.dp).testTag("git-agent-working"),
        )
}

private fun plan(work: GitWork, repository: GitRepository, form: PullDraft): String {
    val branch = fileLabel(repository.branch ?: "HEAD").text
    val into =
        form.destination?.let { fileLabel(it).text }
            ?: return "Choose a base branch before publishing."
    val end = "opens a PR into $into."
    val count = if (work.usesIndex) repository.counts.staged else work.chosen.size.toLong()
    if (count > 0) {
        val files = "$count changed ${if (count == 1L) "file" else "files"}"
        val which =
            if (count < work.choosable.size) "$count of ${work.choosable.size} changed files"
            else if (count == 1L) "the $files" else "all $files"
        return "Commits $which, pushes $branch and $end"
    }
    val ahead = repository.commitsToPush
    return when (ahead) {
        null -> "Pushes $branch and $end"
        0L -> "O${end.drop(1)}"
        else -> "Pushes $ahead ${if (ahead == 1L) "commit" else "commits"} on $branch and $end"
    }
}

/**
 * The form that opens a pull request for a session's branch. What is typed stays when it closes.
 */
@Composable
internal fun PullForm(machine: MachineSessions, changes: SessionChanges, detail: String) {
    val work = changes.work
    val form = work.draft ?: return
    val repository = changes.status?.repository
    val account = (machine.gitHub.account as? SessionResult.Success)?.value
    val signedOut = account?.state == "signed-out"
    val busy = work.running != null
    var replacing by rememberSaveable { mutableStateOf(false) }
    BackHandler(onBack = work::leaveForm)
    AfterGitHubSignIn(machine.gitHub.succeeded, work::signedIn)
    Page(
        GitStep.PUBLISH.label,
        work::leaveForm,
        Modifier.testTag("pull-form"),
        detail = { PlaceLine(fileLabel(detail).text, null) },
        bottom = { room ->
            PanelColumn(room, 20.dp) {
                if (signedOut) {
                    Explained(
                        notSignedIn(machine.name.marked()) +
                            if (machine.gitHub.offered) ""
                            else " Run gh auth login in a terminal there, then come back."
                    )
                    GitHubSignInButton(machine.gitHub, "pull-sign-in", Modifier.fillMaxWidth())
                } else {
                    Problem(machine, work)
                    if (repository != null) {
                        if (untrusted(machine, work)) Trust(machine, work)
                        else {
                            Caption(plan(work, repository, form), Modifier.testTag("pull-plan"))
                            StepButton(
                                GitStep.PUBLISH,
                                work,
                                Modifier.fillMaxWidth(),
                                work::publish,
                            )
                        }
                    }
                }
            }
        },
    ) {
        Column(
            Modifier.weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(top = 12.dp, bottom = 16.dp)
        ) {
            FormText("Title", "pull-title", form.title, false, !busy) {
                form.title = it.replace('\n', ' ')
            }
            FormText("Description", "pull-body", form.body, false, !busy, lines = 6) {
                form.body = it
            }
            Column(Modifier.padding(horizontal = 20.dp)) {
                work.note?.let { Caption(it, Modifier.testTag("pull-note")) }
                Action(
                    if (work.writing) "Writing…" else "Write again",
                    "pull-write",
                    enabled = !busy && !work.writing,
                    icon = LineIcons.refreshCw,
                ) {
                    if (form.edited) replacing = true else work.propose()
                }
            }
            if (work.chosen.isNotEmpty())
                FormText(
                    "Commit message",
                    "pull-commit",
                    form.message,
                    false,
                    !busy,
                    lines = 2,
                ) {
                    form.message = it
                }
            FormText(
                "Base",
                "pull-base",
                form.base,
                false,
                !busy,
                note =
                    if (form.base.isBlank())
                        form.destination?.let { fileLabel(it).text } ?: "Choose a base branch"
                    else null,
                keyboard =
                    KeyboardOptions(
                        capitalization = KeyboardCapitalization.None,
                        autoCorrectEnabled = false,
                    ),
            ) {
                form.base = it
            }
            SwitchRow("Open as draft", "pull-draft", form.draft, enabled = !busy) {
                form.draft = it
            }
        }
    }
    if (replacing)
        Confirm("Replace your edits?", "Replace", { replacing = false }) {
            replacing = false
            work.propose()
        }
}

@Composable
private fun GitHubForm(work: GitWork, form: GitHubDraft) {
    val name = form.name
    val free = work.running == null
    BackHandler(enabled = free, onBack = work::closeGitHub)
    Caption("Owner")
    for (login in form.owners) {
        ChoiceChip(login, "github-owner-$login", form.owner == login, free) { form.owner = login }
    }
    val valid = name.matches(Regex("[a-zA-Z0-9._-]{1,100}")) && name != "." && name != ".."
    FormText(
        "Name",
        "github-name",
        name,
        !valid,
        free,
        note = "Use up to 100 letters, numbers, dots, dashes or underscores.".takeUnless { valid },
        keyboard =
            KeyboardOptions(
                capitalization = KeyboardCapitalization.None,
                autoCorrectEnabled = false,
            ),
    ) {
        form.name = it
    }
    SwitchRow("Public", "github-public", form.public, enabled = free) { form.public = it }
    Caption(if (form.public) "Everyone can read all files and their history." else "Private")
    Action(
        if (free) "Put on GitHub" else "Pushing…",
        "github-put",
        Modifier.fillMaxWidth(),
        enabled = free && valid,
        look = Look.FILLED,
    ) {
        work.putFolder(form.owner, name, !form.public)
    }
    Action("Cancel", "github-cancel", enabled = free, onClick = work::closeGitHub)
}
