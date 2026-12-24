package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import io.github.wilsonwan.whaleshark.protocol.*

/**
 * What the row of a step shows. Its [folder] stands after the title, and is the first to be cut.
 */
internal data class StepFace(
    val title: String,
    val folder: String = "",
    val end: String = "",
    val lines: LineCounts? = null,
)

private fun facePath(path: String, folder: String?): Pair<String, String> {
    val inside = pathInside(path, folder)
    val cut = inside.trimEnd('/', '\\').lastIndexOfAny(charArrayOf('/', '\\'))
    return if (cut < 1) inside to "" else inside.substring(cut + 1) to inside.substring(0, cut)
}

/**
 * The icon says what kind of step it was, so the row names only what it was used on. A step that
 * did not end well keeps its words, except a command, whose own text is enough.
 */
internal fun ItemContent.ToolRun.face(line: ToolLine, folder: String?): StepFace {
    val took = duration?.takeIf { it >= SHORTEST_SHOWN }?.let(::duration).orEmpty()
    val command = tool as? Tool.Command
    if (line.status == WAITING || status == ToolStatus.RUNNING)
        return StepFace(line.title, end = line.end)
    if (command != null && status in listOf(ToolStatus.DONE, ToolStatus.FAILED))
        return StepFace(command.command.substringBefore('\n').removeSuffix("\r"), end = took)
    if (status != ToolStatus.DONE) {
        val word = line.status.replaceFirstChar(Char::uppercase)
        return StepFace(
            line.title,
            end = listOf(word, line.end).filter(String::isNotEmpty).joinToString(" · "),
        )
    }
    return when (val used = tool) {
        is Tool.Read -> {
            val (name, parent) = facePath(used.path, folder)
            val lines =
                used.lines?.let { howMany((it.last - it.first + 1).toInt(), "line") }.orEmpty()
            StepFace(name, parent, lines)
        }
        is Tool.Edit -> {
            val counts = changedLines(used)
            val change = used.changes.singleOrNull()
            if (change?.change != ChangeKind.MODIFIED) StepFace(line.title, "", took, counts)
            else {
                val (name, parent) = facePath(change.path, folder)
                StepFace(name, parent, took, counts)
            }
        }
        is Tool.Search,
        is Tool.Fetch -> StepFace(line.title.substringAfter(' '), end = line.end)
        else -> StepFace(line.title, end = line.end)
    }
}

@Composable
internal fun rememberFaceTitle(face: StepFace, folderColor: Color): AnnotatedString =
    remember(face, folderColor) {
        buildAnnotatedString {
            append(revealHidden(face.title))
            if (face.folder.isNotEmpty())
                withStyle(SpanStyle(folderColor)) {
                    append("  ")
                    append(revealHidden(face.folder))
                }
        }
    }

private const val LONGEST_ROW = 200

/** Whether the row of a command cannot show all of it. */
internal val Tool.Command.needsRoom: Boolean
    get() = command.length > LONGEST_ROW || '\n' in command.trimEnd()
