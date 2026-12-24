package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import java.util.UUID

/** Differs in each process of the app. */
internal var appRun = UUID.randomUUID().toString()

private class LeftOff(val before: Any?)

/**
 * What [now] gave when Android ended the app with this page open, or null when the app ran on. It
 * has to be something that a Bundle takes.
 */
@Composable
internal fun rememberLeftOff(now: () -> Any?): Any? {
    val newest by rememberUpdatedState(now)
    val saver =
        Saver<LeftOff, ArrayList<Any>>(
            { newest()?.let { arrayListOf(appRun, it) } },
            { (run, left) -> LeftOff(left.takeIf { run != appRun }) },
        )
    return rememberSaveable(saver = saver) { LeftOff(null) }.before
}
