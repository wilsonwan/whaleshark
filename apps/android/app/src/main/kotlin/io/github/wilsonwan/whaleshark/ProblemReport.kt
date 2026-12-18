package io.github.wilsonwan.whaleshark

import android.os.Build
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import java.net.URLEncoder

internal const val REPORT = "report"
internal const val REPOSITORY = "https://github.com/wilsonwan/whaleshark"

/** The longest new-issue link opened, as on desktop. Longer details go to the clipboard instead. */
internal const val LINK_LIMIT = 8000
private const val LONGEST_TITLE = 80

internal data class ReportFacts(
    val app: String,
    val system: String,
    /** One line per connection, in order, named by its place in the list. */
    val connections: List<String>,
    val agents: List<String>,
)

internal data class Report(val happened: String, val expected: String, val facts: ReportFacts?)

internal fun ReportFacts.text() = buildList {
    add("App: $app")
    add("System: $system")
    add("Connections: ${connections.size}")
    connections.mapTo(this) { "- $it" }
    add(if (agents.isEmpty()) "Agents: none listed" else "Agents:")
    agents.mapTo(this) { "- $it" }
}
    .joinToString("\n")

private fun Report.body(details: String?) = buildList {
    add("### What happened")
    add(happened.trim())
    if (expected.isNotBlank()) addAll(listOf("", "### What you expected", expected.trim()))
    if (details != null) addAll(listOf("", "### Details", "```", details, "```"))
}
    .joinToString("\n")

internal fun Report.text() = body(facts?.text())

private fun Report.title(): String {
    val line = happened.trim().lineSequence().first()
    if (line.codePointCount(0, line.length) <= LONGEST_TITLE) return line
    return line.take(line.offsetByCodePoints(0, LONGEST_TITLE - 1)) + "…"
}

private fun Report.link(body: String): String {
    fun encoded(text: String) = URLEncoder.encode(text, "UTF-8")
    return "$REPOSITORY/issues/new?title=${encoded(title())}&body=${encoded(body)}"
}

internal data class IssueLink(val url: String, val clipboard: String?)

/**
 * The new-issue link for a report, and what goes to the clipboard because the link cannot carry it:
 * the details, or the whole report, when it would make the link longer than [LINK_LIMIT].
 */
internal fun Report.issueLink(): IssueLink {
    val whole = link(text())
    if (whole.length <= LINK_LIMIT) return IssueLink(whole, null)
    if (facts != null) {
        val short = link(body("The details are on the clipboard. Paste them here."))
        if (short.length <= LINK_LIMIT) return IssueLink(short, facts.text())
    }
    return IssueLink(link("The report is on the clipboard. Paste it here."), text())
}

internal fun serverVersion(state: MachineState?) =
    (state as? MachineState.Connected)?.let {
        it.app.version.oneLine().ifBlank { "version unknown" }
    }

/** What a report says about the app, the phone, each connection and its agents. */
@Composable
internal fun reportFacts(machines: List<Machine>): ReportFacts {
    val connections = mutableListOf<String>()
    val agents = mutableListOf<String>()
    machines.forEachIndexed { index, machine ->
        val name = "connection ${index + 1}"
        key(machine.entry.id) {
            val state = machine.state()
            val version = serverVersion(state)
            connections += if (version == null) "$name: Not connected" else "$name: server $version"
            val connection = state as? MachineState.Connected
            val lists = machine.sessions?.agents
            LaunchedEffect(connection, lists) {
                if (connection != null) lists?.refresh(connection)
            }
            val listed = connection?.let { lists?.current(it) } as? SessionResult.Success
            listed?.value?.mapTo(agents) { agent ->
                val known = agent.version?.oneLine() ?: "(version unknown)"
                "$name: ${agent.displayName} $known"
            }
        }
    }
    return ReportFacts(
        BuildConfig.VERSION_NAME,
        "Android ${Build.VERSION.RELEASE}",
        connections,
        agents,
    )
}

@Composable
internal fun ReportPage(machines: List<Machine>, back: () -> Unit) {
    val context = LocalContext.current
    var happened by rememberSaveable { mutableStateOf("") }
    var expected by rememberSaveable { mutableStateOf("") }
    var include by rememberSaveable { mutableStateOf(true) }
    var showing by rememberSaveable { mutableStateOf(false) }
    var missing by rememberSaveable { mutableStateOf(false) }
    var notice by rememberSaveable { mutableStateOf("") }
    val facts = reportFacts(machines)
    val report = Report(happened, expected, facts.takeIf { include })
    fun ready(): Boolean {
        missing = happened.isBlank()
        return !missing
    }
    fun openIssue() {
        if (!ready()) return
        val (url, clipboard) = report.issueLink()
        notice =
            when {
                clipboard != null && !context.copyText(clipboard) ->
                    "The report is too long for a link and could not be copied."
                !context.openPage(url) -> ""
                clipboard != null ->
                    "Part of the report is on the clipboard: paste it into the issue. The issue page is public."
                else -> "The issue page opened in your browser. It is public once you submit it."
            }
    }
    Page("Report a problem", back, Modifier.testTag("report")) {
        Column(
            Modifier.imePadding()
                .verticalScroll(rememberScrollState())
                .padding(top = 12.dp, bottom = 16.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            val side = Modifier.padding(horizontal = 20.dp)
            Caption(
                "Nothing is sent by the app. Open on GitHub fills in a new public issue in your browser, and nothing leaves this phone until you submit it there.",
                side,
            )
            OutlinedTextField(
                happened,
                {
                    happened = it
                    if (it.isNotBlank()) missing = false
                },
                side.fillMaxWidth().testTag("report-happened"),
                label = { Text("What happened") },
                isError = missing,
                supportingText = if (missing) ({ Text("Say what happened.") }) else null,
                minLines = 4,
            )
            OutlinedTextField(
                expected,
                { expected = it },
                side.fillMaxWidth().testTag("report-expected"),
                label = { Text("What you expected (optional)") },
                minLines = 3,
            )
            SwitchRow(
                "Include details",
                "report-include",
                include,
                "The app's version, the system, and each connection's server and agent versions. Connections are named by number.",
            ) {
                include = it
            }
            if (include) {
                Action(
                    if (showing) "Hide details" else "Show details",
                    "report-show",
                    side,
                ) {
                    showing = !showing
                }
                if (showing)
                    Column(side.testTag("report-details")) {
                        SelectionContainer { Wrapped(facts.text()) }
                    }
            }
            FlowRow(side, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Action("Open on GitHub", "report-open", look = Look.FILLED, onClick = ::openIssue)
                Action("Copy report", "report-copy") {
                    if (ready())
                        notice =
                            if (context.copyText(report.text())) "The report is on the clipboard."
                            else "Could not copy the report."
                }
            }
            if (notice.isNotEmpty())
                Text(
                    notice,
                    side.testTag("report-notice").semantics {
                        liveRegion = LiveRegionMode.Polite
                    },
                    style = MaterialTheme.typography.bodyMedium,
                )
        }
    }
}
