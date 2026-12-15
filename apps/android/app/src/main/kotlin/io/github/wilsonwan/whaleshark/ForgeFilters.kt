package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.input.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.forge.*
import io.github.wilsonwan.whaleshark.protocol.*

@Composable
private fun Options(
    name: String,
    values: List<String>,
    selected: String?,
    update: (String?) -> Unit,
) {
    Text(name)
    Row(Modifier.horizontalScroll(rememberScrollState())) {
        for (value in values) Action(
            (if (selected == value) "✓ " else "") + value,
            "filter-$name-$value",
        ) {
            update(value.takeUnless { value == selected })
        }
    }
}

@Composable
private fun FilterField(
    label: String,
    value: String?,
    suggestions: List<String> = emptyList(),
    more: Boolean = false,
    change: (String?) -> Unit,
) {
    val field = remember { TextFieldState(value.orEmpty()) }
    val latestChange by rememberUpdatedState(change)
    val latestValue by rememberUpdatedState(value)
    LaunchedEffect(value) {
        if (field.text.toString() != value.orEmpty())
            field.setTextAndPlaceCursorAtEnd(value.orEmpty())
    }
    LaunchedEffect(field) {
        snapshotFlow { field.text.toString() }
            .collect { input ->
                if (input != latestValue.orEmpty()) latestChange(input.ifEmpty { null })
            }
    }
    OutlinedTextField(
        field,
        Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("field-$label").semantics {
            contentDescription = label
        },
        outputTransformation = {
            for (i in length - 1 downTo 0) {
                val c = charAt(i)
                if (c in hiddenCharacters) replace(i, i + 1, hiddenMark(c))
            }
        },
        label = { Text(label) },
        lineLimits = TextFieldLineLimits.SingleLine,
    )
    LazyRow {
        itemsIndexed(suggestions) { i, text ->
            ForgeButton(text, "suggest-$label-$i") { change(text) }
        }
    }
    if (more) Text("More choices are available. Type a value.")
}

@Composable
internal fun ForgeFilters(store: ForgeStore, view: Browser, enabled: Boolean, close: () -> Unit) {
    val tab = view.tab
    var filter by remember { mutableStateOf(view.list.filter) }
    var number by remember { mutableStateOf(filter.pullRequest?.toString().orEmpty()) }
    val valid =
        runCatching { filter.json(tab) }.isSuccess &&
            (number.isEmpty() || number.toIntOrNull() != null)
    val choices = view.choices
    val people = choices?.assignable?.items.orEmpty().map { it.login }
    val more = choices?.assignable?.more == true
    val pulls = tab == ForgeTab.PULLS
    AlertDialog(
        onDismissRequest = close,
        title = { Text("Filters") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()).testTag("filter-fields")) {
                if (tab == ForgeTab.RUNS) {
                    FilterField("Branch", filter.branch) { filter = filter.copy(branch = it) }
                    FilterField("Pull request number", number) {
                        number = it.orEmpty()
                        filter = filter.copy(pullRequest = it?.toIntOrNull())
                    }
                    Text("Choose either a branch or a pull request.")
                    FilterField("Event", filter.event) { filter = filter.copy(event = it) }
                    Options(
                        "Status",
                        listOf("queued", "running", "completed", "failed", "passed"),
                        filter.status,
                    ) {
                        filter = filter.copy(status = it)
                    }
                    FilterField("Actor", filter.actor) { filter = filter.copy(actor = it) }
                } else {
                    ForgeStatus(store, view, Part.CHOICES, enabled)
                    Options(
                        "State",
                        listOf("open", "closed", "all") +
                            if (pulls) listOf("merged") else emptyList(),
                        filter.state ?: "open",
                    ) {
                        filter = filter.copy(state = it)
                    }
                    Options(
                        "Sort",
                        listOf("updated", "created", "comments"),
                        filter.sort ?: "updated",
                    ) {
                        filter = filter.copy(sort = it)
                    }
                    Action("Me as author", "author-me") { filter = filter.copy(author = "@me") }
                    FilterField("Author", filter.author, people, more) {
                        filter = filter.copy(author = it)
                    }
                    Action("Me as assignee", "assignee-me") {
                        filter = filter.copy(assignee = "@me")
                    }
                    Action("Unassigned", "assignee-none") {
                        filter = filter.copy(assignee = "none")
                    }
                    FilterField("Assignee", filter.assignee, people, more) {
                        filter = filter.copy(assignee = it)
                    }
                    val labels = filter.labels.orEmpty()
                    for (i in 0 until minOf(5, labels.size + 1)) {
                        FilterField(
                            "Label ${i+1}",
                            labels.getOrNull(i),
                            choices?.labels?.items.orEmpty().map { it.name },
                            choices?.labels?.more == true,
                        ) { name ->
                            val next = labels.toMutableList()
                            if (name == null) {
                                if (i < next.size) next.removeAt(i)
                            } else if (i == next.size) next.add(name) else next[i] = name
                            filter = filter.copy(labels = next.ifEmpty { null })
                        }
                    }
                    if (!pulls)
                        Action("No milestone", "milestone-none") {
                            filter = filter.copy(milestone = "none")
                        }
                    FilterField(
                        "Milestone",
                        filter.milestone,
                        choices?.milestones?.items.orEmpty().map { it.title },
                        choices?.milestones?.more == true,
                    ) {
                        filter = filter.copy(milestone = it)
                    }
                    if (pulls) {
                        Options(
                            "Review",
                            listOf(
                                "required",
                                "approved",
                                "changes-requested",
                                "requested-from-me",
                            ),
                            filter.review,
                        ) {
                            filter = filter.copy(review = it)
                        }
                        Options("Checks", listOf("passed", "failed", "pending"), filter.checks) {
                            filter = filter.copy(checks = it)
                        }
                        Options(
                            "Draft",
                            listOf("Yes", "No"),
                            filter.draft?.let { if (it) "Yes" else "No" },
                        ) { value ->
                            filter = filter.copy(draft = value?.let { it == "Yes" })
                        }
                    }
                }
                Action("Clear filters", "clear-filters") {
                    filter = ForgeFilter(query = filter.query)
                    number = ""
                }
            }
        },
        confirmButton = {
            if (!valid) Text("Check the filter values.", color = MaterialTheme.colorScheme.error)
            Action("Apply", "apply-filters", enabled = valid && enabled, look = Look.FILLED) {
                store.filter(filter)
                close()
            }
        },
        dismissButton = { Action("Cancel", "cancel-filters", onClick = close) },
    )
}
