package io.github.wilsonwan.whaleshark

import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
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

/** What stands in the fields while a prompt is made, or changed when it has an [id]. */
internal class EditedPrompt(val id: String?, name: String, text: String) {
    var name by mutableStateOf(name)
    var text by mutableStateOf(text)
    var problem by mutableStateOf<String?>(null)

    private val beginning = name to text

    val changed
        get() = name to text != beginning

    val complete
        get() = name.isNotBlank() && text.isNotBlank()

    fun save(prompts: SavedPrompts): Boolean {
        problem = if (id == null) prompts.save(name, text) else prompts.save(name, text, id)
        return problem == null
    }

    companion object {
        fun of(text: String) = EditedPrompt(null, SavedPrompts.nameFor(text), text)
    }
}

/**
 * The saved prompts. A new one begins with the [text] of the box. A changed form that is open when
 * the sheet closes is there again the next time.
 */
@Composable
internal fun PromptSheet(text: String, close: () -> Unit, pick: (String) -> Unit) {
    val prompts = LocalSharers.current.settings.prompts
    val keeper = checkNotNull(LocalPromptKeeper.current)
    var edited by keeper::edited
    val leave = {
        if (edited?.changed == false) edited = null
        close()
    }
    val title =
        when {
            edited == null -> "Saved prompts"
            edited?.id == null -> "New prompt"
            else -> "Change prompt"
        }
    Sheet(title, leave, heading = false, middle = true) {
        BackHandler(edited != null) { edited = null }
        val shown = edited
        if (shown == null) {
            SheetHeader(title, LineIcons.x, "Close", "close-sheet", close)
            PromptList(prompts, keeper.removed, text, { edited = it }) {
                close()
                pick(it.text)
            }
        } else {
            SheetHeader(title, LineIcons.arrowLeft, "Back", "prompts-back") { edited = null }
            PromptFields(shown, prompts) { edited = null }
        }
    }
}

@Composable
private fun ColumnScope.PromptList(
    prompts: SavedPrompts,
    pending: MutableMap<SavedPrompt, PromptKeeper.Removal>,
    text: String,
    edit: (EditedPrompt) -> Unit,
    pick: (SavedPrompt) -> Unit,
) {
    val all by prompts.all.collectAsState()
    val removed = pending.keys
    val time = undoTime()
    val rows = prompts.inOrder(all.filter { one -> removed.none { it.id == one.id } } + removed)
    val actions = rowActionNames(rows.map { it.name })
    LazyColumn(
        Modifier.weight(1f, fill = false)
            .padding(start = sheetMargin, top = 8.dp, end = sheetMargin, bottom = 16.dp)
            .clip(RoundedCornerShape(cardCorner))
            .testTag("prompts"),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        itemsIndexed(rows, { _, prompt -> prompt.id }) { index, prompt ->
            val name = actions[index]
            val removal = pending[prompt]
            if (removal != null)
                RemovedRow(
                    Modifier.animateItem().rowFill(),
                    prompt.id,
                    removal.name,
                ) {
                    pending.remove(prompt)
                    prompts.restore(prompt)
                }
            else
                PromptRow(Modifier.animateItem(), prompt, name, edit, { pick(prompt) }) {
                    pending[prompt] =
                        PromptKeeper.Removal(name, SystemClock.elapsedRealtime() + time)
                    prompts.remove(prompt.id)
                }
        }
        item("new") {
            SheetRow(
                if (text.isBlank()) "New prompt" else "Save the text in the box",
                "new-prompt",
                opens { edit(EditedPrompt.of(text)) },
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
    name: String,
    edit: (EditedPrompt) -> Unit,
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
                IconAction(
                    LineIcons.pencil,
                    "Change $name",
                    "change-${prompt.id}",
                    tint = muted,
                ) {
                    edit(EditedPrompt(prompt.id, prompt.name, prompt.text))
                }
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
    class Removal(val name: String, val deadline: Long)

    val removed = mutableStateMapOf<SavedPrompt, Removal>()

    /** The form among the saved prompts. */
    var edited by mutableStateOf<EditedPrompt?>(null)
    private var offered by mutableStateOf<EditedPrompt?>(null)

    fun keep(text: String) {
        offered = EditedPrompt.of(text)
    }

    @Composable
    fun Show() {
        for ((prompt, removal) in removed) {
            key(prompt) {
                LaunchedEffect(removal) {
                    delay(removal.deadline - SystemClock.elapsedRealtime())
                    removed.remove(prompt)
                }
            }
        }
        val shown = offered ?: return
        val close = { offered = null }
        Sheet("Save as prompt", close, heading = false, middle = true) {
            SheetHeader("Save as prompt", LineIcons.x, "Close", "close-sheet", close)
            PromptFields(shown, LocalSharers.current.settings.prompts, close)
        }
    }
}

internal val LocalPromptKeeper = staticCompositionLocalOf<PromptKeeper?> { null }
