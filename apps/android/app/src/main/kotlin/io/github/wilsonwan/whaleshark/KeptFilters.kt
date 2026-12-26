package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ForgeFilter
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.saved.KeptFilter
import io.github.wilsonwan.whaleshark.saved.MAX_FILTERS
import io.github.wilsonwan.whaleshark.saved.fits
import io.github.wilsonwan.whaleshark.theme.LineIcons

@Composable
internal fun KeptFilters(tab: ForgeTab, current: ForgeFilter?, apply: (ForgeFilter) -> Unit) {
    val phone = LocalPhoneSettings.current
    val items = if (tab == ForgeTab.ISSUES) phone.issueFilters else phone.pullRequestFilters
    var menu by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf<String?>(null) }
    var name by remember { mutableStateOf("") }
    var removed by remember { mutableStateOf<Pair<Int, KeptFilter>?>(null) }
    var failure by remember { mutableStateOf(false) }
    fun save(next: List<KeptFilter>) {
        failure = !next.fits(tab)
        if (failure) return
        phone.keepFilters(tab, next)
        menu = null
        editing = null
        removed = null
    }
    fun edit(before: String) {
        menu = null
        name = before
        editing = before
    }
    @Composable
    fun NameField(before: String) {
        FilterField("Name", { name }) { name = it.orEmpty() }
        val next = name.trim()
        val duplicate = items.any { it.name == next && it.name != before }
        if (duplicate) ForgeQuiet("Choose another name.")
        if (next.length > 64) ForgeQuiet("Use up to 64 characters.")
        Row {
            QuietAction("Cancel", "cancel-filter-name") { editing = null }
            Action(
                "Save",
                "save-filter",
                enabled =
                    next.length in 1..64 &&
                        next.none(Char::isISOControl) &&
                        !duplicate &&
                        (if (before.isEmpty()) current != null && items.size < MAX_FILTERS
                        else items.any { it.name == before }),
            ) {
                if (before.isEmpty() && current != null) save(items + KeptFilter(next, current))
                else save(items.map { if (it.name == before) it.copy(name = next) else it })
            }
        }
    }
    @Composable
    fun UndoAt(position: Int) {
        val (index, item) = removed ?: return
        if (position != index.coerceAtMost(items.size)) return
        if (items.size < MAX_FILTERS && items.none { it.name == item.name })
            QuietAction("Undo", "undo-filter") {
                save(items.toMutableList().apply { add(index.coerceAtMost(size), item) })
            }
    }
    items.forEachIndexed { index, item ->
        UndoAt(index)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                fileLabel(item.name).text,
                Modifier.weight(1f)
                    .clickable { apply(item.filter) }
                    .testTag("kept-filter-$index")
                    .padding(vertical = 12.dp),
            )
            IconAction(LineIcons.ellipsisVertical, "More for ${item.name}", "filter-more-$index") {
                menu = item.name.takeUnless { it == menu }
                editing = null
            }
        }
        if (editing == item.name) NameField(item.name)
        if (menu == item.name)
            FlowRow {
                QuietAction("Rename", "rename-filter") { edit(item.name) }
                if (current != null)
                    QuietAction("Use current filters", "update-filter") {
                        save(items.map { if (it == item) it.copy(filter = current) else it })
                    }
                QuietAction("Remove", "remove-filter") {
                    save(items - item)
                    removed = index to item
                }
            }
    }
    UndoAt(items.size)
    if (editing == "") NameField("")
    else if (items.size < MAX_FILTERS && current != null)
        QuietAction("Keep these filters", "keep-filters") { edit("") }
    if (failure) Text("No room for these filters.", color = MaterialTheme.colorScheme.error)
}
