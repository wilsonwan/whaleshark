package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.saved.SavedPrompt
import io.github.wilsonwan.whaleshark.saved.SavedPrompts
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.cardCorner
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What stands in the fields while a prompt is made, or changed when it has an [id]. */
internal class EditedPrompt(val id: String?, name: String, text: String) {
    var name by mutableStateOf(name)
    var text by mutableStateOf(text)
    var problem by mutableStateOf<String?>(null)

    val complete
        get() = name.isNotBlank() && text.isNotBlank()

    fun save(prompts: SavedPrompts): Boolean {
        problem = if (id == null) prompts.save(name, text) else prompts.save(name, text, id)
        return problem == null
    }
}

/** The prompts that are being written, each until it is saved. */
internal class UnsavedPrompts {
    private data class Beginning(val id: String?, val name: String, val text: String)

    private val begun = mutableMapOf<Beginning, EditedPrompt>()

    /** What was written since the same beginning, or a prompt that begins with these words. */
    fun open(id: String?, name: String, text: String) =
        begun.getOrPut(Beginning(id, name, text)) { EditedPrompt(id, name, text) }

    fun new(text: String) = open(null, SavedPrompts.nameFor(text), text)

    fun saved(prompt: EditedPrompt) {
        begun.values.remove(prompt)
    }
}

/** The saved prompts. A new one begins with the [text] of the box. */
@Composable
internal fun PromptSheet(text: String, close: () -> Unit, pick: (String) -> Unit) {
    val prompts = LocalSharers.current.settings.prompts
    val unsaved = (LocalPromptKeeper.current ?: retain { PromptKeeper() }).unsaved
    var edited by retain { mutableStateOf<EditedPrompt?>(null) }
    val title =
        when {
            edited == null -> "Saved prompts"
            edited?.id == null -> "New prompt"
            else -> "Change prompt"
        }
    Sheet(title, close, heading = false, middle = true) {
        BackHandler(edited != null) { edited = null }
        val shown = edited
        if (shown == null) {
            SheetHeader(title, LineIcons.x, "Close", "close-sheet", close)
            PromptList(prompts, unsaved, text, { edited = it }) {
                close()
                pick(it.text)
            }
        } else {
            SheetHeader(title, LineIcons.arrowLeft, "Back", "prompts-back") { edited = null }
            PromptFields(shown, prompts) {
                unsaved.saved(shown)
                edited = null
            }
        }
    }
}

@Composable
private fun ColumnScope.PromptList(
    prompts: SavedPrompts,
    unsaved: UnsavedPrompts,
    text: String,
    edit: (EditedPrompt) -> Unit,
    pick: (SavedPrompt) -> Unit,
) {
    val all by prompts.all.collectAsState()
    var removed by remember { mutableStateOf(emptyList<SavedPrompt>()) }
    val scope = rememberCoroutineScope()
    val time = undoTime()
    val rows =
        remember(all, removed) {
            prompts.inOrder(all.filter { one -> removed.none { it.id == one.id } } + removed)
        }
    LazyColumn(
        Modifier.weight(1f, fill = false)
            .padding(start = sheetMargin, top = 8.dp, end = sheetMargin, bottom = 16.dp)
            .clip(RoundedCornerShape(cardCorner))
            .testTag("prompts"),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        items(rows, { it.id }) { prompt ->
            if (prompt in removed)
                RemovedRow(Modifier.animateItem().rowFill(), prompt.id) {
                    removed -= prompt
                    prompts.restore(prompt)
                }
            else
                PromptRow(
                    Modifier.animateItem(),
                    prompt,
                    { edit(unsaved.open(prompt.id, prompt.name, prompt.text)) },
                    { pick(prompt) },
                ) {
                    removed += prompt
                    prompts.remove(prompt.id)
                    scope.launch {
                        delay(time)
                        removed -= prompt
                    }
                }
        }
        item("new") {
            SheetRow(
                if (text.isBlank()) "New prompt" else "Save the text in the box",
                "new-prompt",
                opens { edit(unsaved.new(text)) },
                Modifier.animateItem(),
                icon = { SheetIcon(LineIcons.plus) },
            )
        }
    }
}

@Composable
private fun PromptRow(
    modifier: Modifier,
    prompt: SavedPrompt,
    edit: () -> Unit,
    pick: () -> Unit,
    remove: () -> Unit,
) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val line = remember(prompt) { prompt.text.take(LINE_LENGTH).trim().replace(spaces, " ") }
    SheetRow(
        prompt.name,
        "prompt-${prompt.id}",
        opens { pick() },
        modifier,
        detail = line,
        detailLines = 1,
        trailing = {
            Row(Modifier.offset(x = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                val name = revealHidden(prompt.name).text
                IconAction(
                    LineIcons.pencil,
                    "Change $name",
                    "change-${prompt.id}",
                    tint = muted,
                    onClick = edit,
                )
                IconAction(LineIcons.x, "Remove $name", "remove-${prompt.id}", tint = muted) {
                    remove()
                }
            }
        },
    )
}

private const val LINE_LENGTH = 200
private val spaces = Regex("\\s+")

@Composable
private fun ColumnScope.PromptFields(
    prompt: EditedPrompt,
    prompts: SavedPrompts,
    done: () -> Unit,
) {
    Column(
        Modifier.weight(1f, fill = false)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 8.dp),
        Arrangement.spacedBy(12.dp),
    ) {
        OutlinedTextField(
            prompt.name,
            {
                prompt.name = it.take(SavedPrompts.MAX_NAME)
                prompt.problem = null
            },
            Modifier.fillMaxWidth().testTag("prompt-name"),
            label = { Text("Name") },
            singleLine = true,
        )
        OutlinedTextField(
            prompt.text,
            {
                prompt.text = it
                prompt.problem = null
            },
            Modifier.fillMaxWidth().testTag("prompt-text"),
            label = { Text("Text") },
            minLines = 4,
            maxLines = 10,
        )
        prompt.problem?.let { MessageLine(it) }
        Action(
            "Save",
            "save-prompt",
            Modifier.align(Alignment.End),
            enabled = prompt.complete,
            look = Look.FILLED,
        ) {
            if (prompt.save(prompts)) done()
        }
    }
}

/** Makes a prompt of a message that stands in the conversation. */
internal class PromptKeeper {
    val unsaved = UnsavedPrompts()
    private var offered by mutableStateOf<EditedPrompt?>(null)

    fun keep(text: String) {
        offered = unsaved.new(text)
    }

    @Composable
    fun Show() {
        val shown = offered ?: return
        val close = { offered = null }
        Sheet("Save as prompt", close, heading = false, middle = true) {
            SheetHeader("Save as prompt", LineIcons.x, "Close", "close-sheet", close)
            PromptFields(shown, LocalSharers.current.settings.prompts) {
                unsaved.saved(shown)
                close()
            }
        }
    }
}

internal val LocalPromptKeeper = staticCompositionLocalOf<PromptKeeper?> { null }
