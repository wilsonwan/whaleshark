package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ForgeDiff
import io.github.wilsonwan.whaleshark.protocol.GitSide
import io.github.wilsonwan.whaleshark.theme.LineIcons

/**
 * Names what the page shows of a file. It stays the same when lines above a change move it or when
 * the change is staged. Null when the server left lines out, as nobody can tell then whether those
 * are the same later.
 */
internal fun seenStamp(sides: List<Pair<GitSide, ForgeDiff>>): String? {
    if (sides.isEmpty() || sides.any { it.second.hidden != null }) return null
    var hash = 7L
    var lines = 0
    for ((_, diff) in sides) for (hunk in diff.diff.hunks.orEmpty()) for (line in hunk.lines) {
        hash = (hash * 31 + line.kind.ordinal) * 31 + line.text.hashCode()
        lines++
    }
    val kinds = sides.map { it.second.diff.change }.distinct().joinToString(" ")
    return "$kinds $lines $hash ${sides.sumOf { it.second.diff.linesOmitted }}"
}

/** Marks a file as seen, which folds it until it changes again. */
@Composable
internal fun SeenToggle(name: String, seen: Boolean, tag: String, change: (Boolean) -> Unit) =
    Box(
        Modifier.size(touchTarget)
            .testTag(tag)
            .toggleable(seen, role = Role.Checkbox, onValueChange = change)
            .semantics { contentDescription = "Seen, $name" },
        Alignment.Center,
    ) {
        Icon(
            if (seen) LineIcons.check else LineIcons.eye,
            contentDescription = null,
            Modifier.size(18.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
