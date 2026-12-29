package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.cardCorner

/** Says above the message box that the [thread] of the page is resolved, and opens it again. */
@Composable
internal fun ThreadBar(acts: ThreadActs, thread: ThreadShown) {
    if (ThreadAct.REOPEN !in thread.offers) return
    val open =
        @Composable {
            Chip(ThreadAct.REOPEN.label, "thread-open-again", enabled = thread.able) {
                acts.act(ThreadAct.REOPEN, thread.now.mission, thread.now.id)
            }
        }
    val large = LocalDensity.current.fontScale > LARGE_TEXT
    Column(
        Modifier.fillMaxWidth()
            .padding(horizontal = 12.dp)
            .padding(bottom = 8.dp)
            .background(fillColor(), RoundedCornerShape(cardCorner))
            .padding(start = 14.dp, end = 8.dp)
            .testTag("thread-bar")
    ) {
        Row(
            Modifier.fillMaxWidth(),
            Arrangement.spacedBy(10.dp),
            Alignment.CenterVertically,
        ) {
            Icon(
                LineIcons.check,
                contentDescription = null,
                Modifier.size(18.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                "This thread is resolved. A new message opens it again.",
                Modifier.weight(1f).padding(vertical = 8.dp).semantics {
                    liveRegion = LiveRegionMode.Polite
                },
                style = MaterialTheme.typography.bodyMedium,
            )
            if (!large) open()
        }
        if (large) open()
    }
}
