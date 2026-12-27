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

private fun filterWords(value: String) = value.replaceFirstChar { it.uppercase() }.replace('-', ' ')

@Composable
private fun Options(
    name: String,
    values: List<String>,
    selected: String?,
    update: (String?) -> Unit,
) {
    ForgeHeading(name)
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        for (value in values) Chip(
            filterWords(value),
            "filter-$name-$value",
            selected = selected == value,
        ) {
            update(value.takeUnless { value == selected })
        }
    }
}

@Composable
internal fun FilterField(
    label: String,
    value: () -> String?,
    suggestions: List<String> = emptyList(),
    more: Boolean = false,
    field: TextFieldState = remember { TextFieldState(value().orEmpty()) },
    change: (String?) -> Unit,
) {
    val shown = value().orEmpty()
    LaunchedEffect(shown) {
        val latest = value().orEmpty()
        if (field.text.toString() != latest) field.setTextAndPlaceCursorAtEnd(latest)
    }
    val latestChange by rememberUpdatedState(change)
    LaunchedEffect(field) {
        // Undo and redo change the text without the input transformation.
        snapshotFlow { field.text.toString() }
            .collect { if (it != value().orEmpty()) latestChange(it.ifEmpty { null }) }
    }
    OutlinedTextField(
        field,
        Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("field-$label").semantics {
            contentDescription = label
        },
        inputTransformation = { change(asCharSequence().toString().ifEmpty { null }) },
        outputTransformation = {
            for (i in length - 1 downTo 0) {
                val c = charAt(i)
                if (c in hiddenCharacters) replace(i, i + 1, hiddenMark(c))
            }
        },
        label = { Text(label) },
        lineLimits = TextFieldLineLimits.SingleLine,
    )
    if (suggestions.isNotEmpty())
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            itemsIndexed(suggestions) { i, text ->
                Chip(fileLabel(text).text, "suggest-$label-$i", label = text) { change(text) }
            }
        }
    if (more) ForgeQuiet("More choices are available. Type a value.")
}

@Composable
private fun ScopeOptions(
    title: String,
    values: Map<String, String>,
    selected: Set<String>,
    change: (Set<String>) -> Unit,
) {
    ForgeHeading(title)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Chip("All", "filter-$title-all", selected = selected.isEmpty()) { change(emptySet()) }
        for ((id, name) in values) Chip(
            name.forgePlain().oneLine(),
            "filter-$title-$id",
            selected = id in selected,
        ) {
            change(if (id in selected) selected - id else selected + id)
        }
    }
}

@Composable
internal fun ForgeFilters(
    draft: ForgeSheet.Filters,
    choices: ForgeChoices?,
    close: () -> Unit,
    computers: Map<String, String> = emptyMap(),
    repositories: Map<String, String> = emptyMap(),
    omissions: List<String> = emptyList(),
    query: String? = null,
    restore: ((ForgeFilter) -> Unit)? = null,
    apply: (ForgeFilter) -> Unit,
) {
    val tab = draft.tab
    var filter by draft.filter
    var number by draft.number
    var labelSlots by draft.labelSlots
    val valid =
        runCatching { filter.json(tab) }.isSuccess &&
            (number.isEmpty() || number.toIntOrNull() != null)
    val people = choices?.assignable?.items.orEmpty().map { it.login }
    val more = choices?.assignable?.more == true
    val pulls = tab == ForgeTab.PULLS
    val dismiss = {
        if (filter == draft.initial && draft.selection == draft.initialScope) close()
        else if (valid) {
            apply(filter)
            close()
        }
    }
    Sheet("Filters", dismiss, tall = true) {
        Column(
            Modifier.weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 8.dp)
                .testTag("filter-fields"),
            Arrangement.spacedBy(8.dp),
        ) {
            ScopeOptions("Computers", computers, draft.selection.computers) {
                draft.selection = draft.selection.copy(computers = it)
            }
            ScopeOptions("Repositories", repositories, draft.selection.repositories) {
                draft.selection = draft.selection.copy(repositories = it)
            }
            for (message in omissions) ForgeQuiet(message)
            if (tab == ForgeTab.RUNS) {
                FilterField("Branch", { filter.branch }) { filter = filter.copy(branch = it) }
                FilterField("PR number", { number }) {
                    number = it.orEmpty()
                    filter = filter.copy(pullRequest = it?.toIntOrNull())
                }
                ForgeQuiet("Choose either a branch or a PR.")
                FilterField("Event", { filter.event }) { filter = filter.copy(event = it) }
                Options(
                    "Status",
                    listOf("queued", "running", "completed", "failed", "passed"),
                    filter.status,
                ) {
                    filter = filter.copy(status = it)
                }
                FilterField("Actor", { filter.actor }) { filter = filter.copy(actor = it) }
            } else {
                if (restore != null) {
                    val current = filter.copy(query = query)
                    KeptFilters(tab, current.takeIf { runCatching { it.json(tab) }.isSuccess }) {
                        restore(it)
                        close()
                    }
                }
                Options(
                    "State",
                    listOf("open", "closed", "all") + if (pulls) listOf("merged") else emptyList(),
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
                Chip("Me as author", "author-me", selected = filter.author == "@me") {
                    filter = filter.copy(author = "@me")
                }
                FilterField("Author", { filter.author }, people, more) {
                    filter = filter.copy(author = it)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip("Me as assignee", "assignee-me", selected = filter.assignee == "@me") {
                        filter = filter.copy(assignee = "@me")
                    }
                    Chip("Unassigned", "assignee-none", selected = filter.assignee == "none") {
                        filter = filter.copy(assignee = "none")
                    }
                }
                FilterField("Assignee", { filter.assignee }, people, more) {
                    filter = filter.copy(assignee = it)
                }
                val slots = labelSlots
                val shown = if (null in slots) slots.size else minOf(5, slots.size + 1)
                for (i in 0 until shown) {
                    FilterField(
                        "Label ${i+1}",
                        { labelSlots.getOrNull(i) },
                        choices?.labels?.items.orEmpty().map { it.name },
                        choices?.labels?.more == true,
                    ) { name ->
                        val next = slots.toMutableList()
                        if (i == next.size) next.add(name) else next[i] = name
                        labelSlots = next.dropLastWhile { it == null }
                        filter = filter.copy(labels = next.filterNotNull().ifEmpty { null })
                    }
                }
                if (!pulls)
                    Chip("No milestone", "milestone-none", selected = filter.milestone == "none") {
                        filter = filter.copy(milestone = "none")
                    }
                FilterField(
                    "Milestone",
                    { filter.milestone },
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
        }
        if (!valid)
            Text(
                "Check the filter values.",
                Modifier.padding(horizontal = 20.dp),
                color = MaterialTheme.colorScheme.error,
            )
        FlowRow(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
            Arrangement.SpaceBetween,
        ) {
            Action("Clear filters", "clear-filters") {
                draft.selection = ForgeScope()
                filter = ForgeFilter()
                number = ""
                labelSlots = emptyList()
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Action("Cancel", "cancel-filters", onClick = close)
                Action("Apply", "apply-filters", enabled = valid, look = Look.FILLED) {
                    apply(filter)
                    close()
                }
            }
        }
    }
}
