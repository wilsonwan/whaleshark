package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import java.net.URI
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private const val GUIDES = "$REPOSITORY/blob/main/docs/"

internal enum class GuidePage(path: String) {
    START("docs/README.md"),
    PHONE("docs/connect-your-phone.md"),
    GUESTS("docs/guests.md");

    val file = path.removePrefix("docs/")
}

@Composable
internal fun PhoneGuideLink() {
    val open = guideLink(GuidePage.PHONE)
    Action("How to connect your phone", "phone-guide", onClick = open)
}

@Composable
internal fun guideLink(page: GuidePage): () -> Unit {
    var stack by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val holder = rememberSaveableStateHolder()
    if (stack.isNotEmpty()) {
        val target = stack.last()
        val depth = stack.size
        val back = {
            holder.removeState(depth)
            stack = stack.dropLast(1)
        }
        Dialog(back, DialogProperties(usePlatformDefaultWidth = false)) {
            Surface(Modifier.fillMaxSize()) {
                holder.SaveableStateProvider(depth) {
                    Guide(target, back) { stack = stack + it }
                }
            }
        }
    }
    return { stack = listOf(page.file) }
}

internal fun localGuide(url: String, files: Set<String>): String? {
    if (!url.startsWith(GUIDES)) return null
    val target = url.removePrefix(GUIDES)
    return target.takeIf { it.substringBefore('#') in files }
}

private data class GuideText(val files: Set<String>, val blocks: List<MarkdownBlock>)

@Composable
internal fun Guide(target: String, back: () -> Unit, follow: (String) -> Unit) {
    val context = LocalContext.current
    val file = target.substringBefore('#')
    val guide by
        produceState<GuideText?>(null, file) {
            value =
                withContext(Dispatchers.IO) {
                    val all =
                        context.assets.open("guides.json").bufferedReader().use { it.readText() }
                    val texts = Json.parseToJsonElement(all).jsonObject
                    val text = texts.getValue(file).jsonPrimitive.content
                    GuideText(texts.keys, parseMarkdown(text, guide = URI("$GUIDES$file")))
                }
        }
    val blocks = guide?.blocks.orEmpty()
    val title = (blocks.firstOrNull() as? MarkdownBlock.Prose)?.takeIf { it.heading }
    Page(title?.text?.text ?: "Guide", back, Modifier.testTag("guide-$file")) {
        val state = rememberLazyListState()
        val body = remember(blocks) { if (title == null) blocks else blocks.drop(1) }
        val fragment = target.substringAfter('#', "")
        var positioned by rememberSaveable { mutableStateOf(false) }
        LaunchedEffect(body) {
            if (positioned || fragment.isEmpty() || body.isEmpty()) return@LaunchedEffect
            val index = body.indexOfFirst {
                it is MarkdownBlock.Prose &&
                    it.heading &&
                    it.text.text
                        .lowercase()
                        .replace(Regex("[^\\p{L}\\p{N} _-]"), "")
                        .replace(' ', '-') == fragment
            }
            if (index >= 0) state.scrollToItem(index)
            positioned = true
        }
        LazyColumn(
            state = state,
            contentPadding = PaddingValues(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            items(body.size) { index ->
                MarkdownBlocks(listOf(body[index]), false, false, picture = {}) { url ->
                    val local = localGuide(url, guide?.files.orEmpty())
                    if (local == null) context.openPage(url) else follow(local)
                }
            }
        }
    }
}
