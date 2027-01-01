package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.FollowedSetting
import io.github.wilsonwan.whaleshark.protocol.GitTextStyle
import io.github.wilsonwan.whaleshark.protocol.ProjectGitText
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.validGitTextRules
import io.github.wilsonwan.whaleshark.theme.LineIcons

private const val TITLE = "Commits and PRs"
private const val RULES_HELP =
    "For example: Start every title with the ticket number from the branch name."
private const val LONG_RULES = "Use at most 2,000 bytes, without unusual control characters."
private const val RULES_LINES = 4
private const val MAX_SHOWN_RULES = 60

internal val GitTextStyle.label
    get() =
        when (this) {
            GitTextStyle.REPOSITORY -> "Like this repository"
            GitTextStyle.CONVENTIONAL -> "Conventional Commits"
            GitTextStyle.CUSTOM -> "Your rules"
        }

private val GitTextStyle.words
    get() =
        when (this) {
            GitTextStyle.REPOSITORY -> "Written like the earlier commits"
            GitTextStyle.CONVENTIONAL -> "The kind of work comes first, like feat: add search"
            GitTextStyle.CUSTOM -> "Written the way your rules say"
        }

/** What the choice does. Own rules without a word do nothing yet. */
private fun GitTextStyle.wordsWith(rules: String) =
    if (this == GitTextStyle.CUSTOM && rules.isBlank())
        "Written like the earlier commits until you write a rule below"
    else words

private fun rulesProblem(text: String) = LONG_RULES.takeUnless { validGitTextRules(text) }

@Composable
internal fun GitTextPage(
    machine: Machine?,
    machines: List<Machine>,
    pick: (String) -> Unit,
    back: (() -> Unit)?,
) {
    // By whose they are, so that they stay when their computer goes away and comes back.
    var drafts by rememberSaveable { mutableStateOf(emptyMap<String, String>()) }
    var choosing by rememberSaveable { mutableStateOf(false) }
    ServerPage(TITLE, "commits", machine, machines, pick, back, forAll = true) { every ->
        val targets = every.only { it.gitTextStyle != null }
        val style = targets?.settings?.gitTextStyle
        if (targets == null || style == null) {
            AutoPullSettings(every)
            val names = every.targets.map { it.machine.name }
            NeedsNewerServer(
                LineIcons.server,
                "Update the server on ${names.joinToString(" and ")} to choose how commits and pull requests are written.",
            ) { one ->
                every.targets.any { it.machine === one }
            }
            return@ServerPage
        }
        val settings = targets.settings
        val owner = if (targets.all) "" else targets.sessions.machineId
        val saved = settings.gitTextRules.orEmpty()
        Group("How texts are written", "You can still change each text before it is used.")
        NavRow(
            "Style",
            "git-text-style",
            style.wordsWith(saved),
            style.label,
            enabled = targets.enabled(FollowedSetting.GIT_TEXT_STYLE),
        ) {
            choosing = true
        }
        targets.Apart(FollowedSetting.GIT_TEXT_STYLE) {
            it.settings.gitTextStyle?.label.orEmpty()
        }
        if (style == GitTextStyle.CUSTOM) {
            RulesSetting(
                "git-text-rules",
                saved,
                drafts[owner],
                { drafts = if (it == null) drafts - owner else drafts + (owner to it) },
                targets.enabled(FollowedSetting.GIT_TEXT_RULES),
            ) {
                targets.save(SettingsChange(gitTextRules = it))
            }
            targets.Apart(FollowedSetting.GIT_TEXT_RULES) {
                it.settings.gitTextRules.orEmpty().shortRules()
            }
        }
        if (settings.pullRequestTemplate != null || settings.dropAgentCredit != null)
            Group("Pull requests")
        settings.pullRequestTemplate?.let { on ->
            SwitchRow(
                "Use the repository's template",
                "pull-request-template",
                on,
                "Suggested descriptions fill in the pull request template",
                targets.enabled(FollowedSetting.PULL_REQUEST_TEMPLATE),
            ) {
                targets.save(SettingsChange(pullRequestTemplate = it))
            }
            targets.Apart(FollowedSetting.PULL_REQUEST_TEMPLATE) {
                onOff(it.settings.pullRequestTemplate)
            }
        }
        settings.dropAgentCredit?.let { on ->
            SwitchRow(
                "Leave out agent credit",
                "drop-agent-credit",
                on,
                "Takes lines that credit an agent out of merge and squash messages. People stay, and so do the commits of a rebase.",
                targets.enabled(FollowedSetting.DROP_AGENT_CREDIT),
            ) {
                targets.save(SettingsChange(dropAgentCredit = it))
            }
            targets.Apart(FollowedSetting.DROP_AGENT_CREDIT) {
                onOff(it.settings.dropAgentCredit)
            }
        }
        AutoPullSettings(every)
        val old = every.targets.filter { it.settings.gitTextStyle == null }
        if (old.isNotEmpty())
            Caption(
                old.joinToString("\n") {
                    "The server on ${it.machine.name} is too old for these settings, so it is left out."
                },
                Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
            )
        if (choosing)
            StyleSheet("Style", style, saved, targets.enabled, { choosing = false }) {
                targets.save(SettingsChange(gitTextStyle = it))
            }
    }
}

private fun String.shortRules(): String {
    val text = trim().replace(Regex("\\s+"), " ").ifEmpty { "none" }
    return if (text.length > MAX_SHOWN_RULES) text.take(MAX_SHOWN_RULES).trimEnd() + "…" else text
}

/** The field of the rules. What was typed is in [draft] until it is what is [saved]. */
@Composable
private fun RulesSetting(
    tag: String,
    saved: String,
    draft: String?,
    keep: (String?) -> Unit,
    enabled: Boolean,
    focus: FocusRequester? = null,
    save: (String) -> Unit,
) {
    LaunchedEffect(saved, draft) { if (draft == saved) keep(null) }
    val typed = draft ?: saved
    val problem = rulesProblem(typed)
    TypedSetting(
        "Your rules",
        tag,
        typed,
        saved,
        problem ?: RULES_HELP,
        enabled,
        { keep(it) },
        RULES_LINES,
        problem != null,
        focus,
        save = save,
    )
}

/** The three choices, below the one [inherited] from the computer where there is one. */
@Composable
private fun StyleSheet(
    title: String,
    chosen: GitTextStyle?,
    rules: String,
    enabled: Boolean,
    close: () -> Unit,
    inherited: Pair<String, () -> Unit>? = null,
    choose: (GitTextStyle) -> Unit,
) =
    Sheet(title, close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .selectableGroup()
                .padding(vertical = 8.dp)
        ) {
            inherited?.let { (words, follow) ->
                Option(
                    "As set for this computer",
                    "git-text-inherit",
                    chosen == null,
                    enabled,
                    detail = words,
                ) {
                    follow()
                    close()
                }
            }
            for (style in GitTextStyle.entries) Option(
                style.label,
                "git-text-${style.wire}",
                style == chosen,
                enabled,
                detail =
                    if (style == GitTextStyle.CUSTOM && rules.isBlank())
                        "Write them yourself, for titles, messages and descriptions"
                    else style.words,
            ) {
                choose(style)
                close()
            }
        }
    }

/** How texts are written in the folder, on each of [places], which all offer the choice. */
@Composable
internal fun GitTextStart(
    sheet: ProjectEditor,
    projects: MachineProjects,
    places: List<StartPlace>,
    several: Boolean,
    enabled: Boolean,
) {
    val lead = places.first()
    val settings = lead.machine.settings()
    val usual = settings?.gitTextStyle ?: GitTextStyle.REPOSITORY
    val now = lead.project.data.gitText
    val style = now?.style
    val saved = now?.rules.orEmpty()
    val focus = remember { FocusRequester() }
    var wantsFocus by remember { mutableStateOf(false) }
    fun send(next: ProjectGitText) {
        sheet.gitTextFailures.clear()
        for (place in places) {
            place.projects.setGitText(place.project.id, next) {
                sheet.gitTextFailures +=
                    if (several) "${place.machine.name} did not change: $it" else it
            }
        }
    }
    StartRow(
        TITLE,
        "project-git-text",
        style?.label ?: "As set for this computer (${usual.label})",
        LineIcons.gitPullRequest,
        enabled,
        (style ?: usual).wordsWith(if (style == null) settings?.gitTextRules.orEmpty() else saved),
    ) {
        sheet.choosing = StartPart.GIT_TEXT
    }
    if (sheet.gitTextFailures.isNotEmpty())
        Box(Modifier.padding(horizontal = 20.dp, vertical = 4.dp)) {
            MessageLine(sheet.gitTextFailures.joinToString("\n"))
        }
    if (style == GitTextStyle.CUSTOM) {
        RulesSetting(
            "project-git-rules",
            saved,
            projects.gitTextDrafts[sheet.id],
            {
                if (it == null) projects.gitTextDrafts.remove(sheet.id)
                else projects.gitTextDrafts[sheet.id] = it
            },
            enabled,
            focus,
        ) {
            send(ProjectGitText(style, it))
        }
        LaunchedEffect(wantsFocus, enabled) {
            if (!wantsFocus || !enabled) return@LaunchedEffect
            wantsFocus = false
            focus.requestFocus()
        }
    }
    if (sheet.choosing == StartPart.GIT_TEXT)
        StyleSheet(
            TITLE,
            style,
            saved,
            enabled,
            { sheet.choosing = null },
            "${usual.label}. ${usual.wordsWith(settings?.gitTextRules.orEmpty())}" to
                {
                    send(ProjectGitText(null, saved))
                },
        ) {
            wantsFocus = it == GitTextStyle.CUSTOM && saved.isBlank()
            send(ProjectGitText(it, saved))
        }
}
