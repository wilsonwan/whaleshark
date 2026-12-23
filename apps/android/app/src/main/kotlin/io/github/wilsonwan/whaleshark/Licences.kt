package io.github.wilsonwan.whaleshark

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

internal const val LICENCES = "licences"
internal const val LICENCE = "licence/"

internal class Licence(
    val name: String,
    val version: String?,
    val licence: String,
    val source: String?,
    val covers: List<String>,
    val note: String?,
    val text: String,
) {
    val id = listOfNotNull(name, version).joinToString(" ")
    private val words = (listOf(id, licence) + covers).joinToString(" ").lowercase()

    fun matches(terms: List<String>) = terms.all { it in words }
}

/**
 * Whaleshark's own licence, then the others in alphabetical order. The build writes the file. Empty
 * when this app does not carry it.
 */
private fun Context.readLicences(): List<Licence> {
    val file =
        try {
            assets.open("licences.json").bufferedReader().use { it.readText() }
        } catch (_: IOException) {
            return emptyList()
        }
    val list = Json.parseToJsonElement(file).jsonObject
    val own =
        Licence(
            "Whaleshark",
            null,
            "MIT",
            null,
            emptyList(),
            null,
            list.getValue("own").jsonPrimitive.content,
        )
    return listOf(own) +
        list
            .getValue("entries")
            .jsonArray
            .map { it.jsonObject }
            .map { entry ->
                fun text(key: String) = entry[key]?.jsonPrimitive?.content
                Licence(
                    entry.getValue("name").jsonPrimitive.content,
                    text("version"),
                    entry.getValue("licence").jsonPrimitive.content,
                    text("source"),
                    entry["covers"]?.jsonArray?.map { it.jsonPrimitive.content }.orEmpty(),
                    text("note"),
                    entry.getValue("text").jsonPrimitive.content,
                )
            }
}

private const val LONGEST_WRAPPED_LINE = 100
private const val UNEVEN_WRAP = 12
private val startsItsOwnLine =
    Regex("""(copyright|\(c\)|©|https?:|[-*•=]|\(?\w{1,3}[.)]\s).*""", RegexOption.IGNORE_CASE)

/** The same words, with the lines that were wrapped for a wide screen joined and not indented. */
internal fun String.withoutLineWraps(): String {
    val lines = lines().map { it.trim() }
    val width = lines.map { it.length }.filter { it <= LONGEST_WRAPPED_LINE }.maxOrNull() ?: 0
    return buildString {
        lines.forEachIndexed { index, line ->
            val before = lines.getOrNull(index - 1)
            val wrapped =
                !before.isNullOrEmpty() &&
                    line.isNotEmpty() &&
                    !startsItsOwnLine.matches(line) &&
                    before.length + 1 + line.substringBefore(' ').length > width - UNEVEN_WRAP
            if (before != null) append(if (wrapped) ' ' else '\n')
            append(line)
        }
    }
}

@Composable
private fun rememberLicences(): List<Licence>? {
    val context = LocalContext.current.applicationContext
    return produceState<List<Licence>?>(null) {
            value = withContext(Dispatchers.IO) { context.readLicences() }
        }
        .value
}

@Composable
internal fun LicencesPage(back: () -> Unit, open: (page: String) -> Unit) {
    val licences = rememberLicences()
    var query by rememberSaveable { mutableStateOf("") }
    val terms = query.trim().lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
    Page("Open source licences", back, Modifier.testTag("licences")) {
        OutlinedTextField(
            query,
            { query = it },
            Modifier.fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 8.dp)
                .testTag("licences-search"),
            placeholder = { Text("Search licences") },
            leadingIcon = { Icon(LineIcons.search, contentDescription = null) },
            trailingIcon =
                if (query.isEmpty()) null
                else
                    ({
                        IconAction(LineIcons.x, "Clear search", "licences-search-clear") {
                            query = ""
                        }
                    }),
            singleLine = true,
            shape = MaterialTheme.shapes.extraLarge,
        )
        if (licences == null) return@Page
        if (licences.isEmpty()) return@Page MissingLicences()
        val (own, others) = licences.partition { it === licences.first() }
        val shown = others.filter { it.matches(terms) }
        LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(bottom = 16.dp)) {
            items(own, key = { it.id }, contentType = { "row" }) { LicenceRow(it, open) }
            item(key = "title", contentType = "title") {
                Group("Software and other work in Whaleshark")
            }
            if (shown.isEmpty())
                item(key = "none", contentType = "none") {
                    Quiet(LineIcons.search, "No matching licences")
                }
            items(shown, key = { it.id }, contentType = { "row" }) { LicenceRow(it, open) }
        }
    }
}

@Composable
private fun MissingLicences() =
    Quiet(LineIcons.file, "The licences are missing from this app. Install it again.")

@Composable
private fun LicenceRow(entry: Licence, open: (page: String) -> Unit) =
    NavRow(
        entry.name,
        "licence-${entry.name}",
        listOfNotNull(entry.version, entry.licence).joinToString(" · "),
    ) {
        open(LICENCE + entry.id)
    }

@Composable
internal fun LicencePage(id: String, back: () -> Unit) {
    val licences = rememberLicences()
    val entry = licences?.find { it.id == id }
    var link by remember { mutableStateOf<String?>(null) }
    Page(entry?.name ?: id, back, Modifier.testTag("licence")) {
        if (licences?.isEmpty() == true) return@Page MissingLicences()
        if (entry == null) return@Page
        Column(
            Modifier.verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 12.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            Text(
                listOfNotNull(entry.version, entry.licence).joinToString(" · "),
                style = MaterialTheme.typography.titleSmall,
            )
            entry.note?.let { Caption(it) }
            entry.source?.let { source -> Action("Source", "licence-source") { link = source } }
            SelectionContainer {
                Text(
                    remember(entry) { entry.text.withoutLineWraps() },
                    Modifier.testTag("licence-text"),
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
            if (entry.covers.isNotEmpty()) Caption("Covers ${entry.covers.joinToString(", ")}")
        }
    }
    link?.let { LinkDialog(it) { link = null } }
}
