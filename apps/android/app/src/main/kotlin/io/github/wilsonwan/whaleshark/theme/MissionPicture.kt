package io.github.wilsonwan.whaleshark.theme

import androidx.compose.ui.graphics.vector.ImageVector
import io.github.wilsonwan.whaleshark.protocol.MissionColor

/** A line icon that a project can have. The names with one of its [words] lead to it. */
class MissionPicture(
    private val emoji: String,
    /** Its name in Lucide. */
    val name: String,
    val label: String,
    /** The colour that a project gets with it from its name. */
    val color: MissionColor,
    words: String,
    vararg paths: String,
) {
    /** What stands in the `icon` of a project. An emoji without U+FE0E is the person's own. */
    val stored
        get() = "$emoji\uFE0E"

    val words by lazy(LazyThreadSafetyMode.PUBLICATION) { words.split(" ") }

    /** Built when it is first drawn, because there are many. */
    val image: ImageVector by lazy(LazyThreadSafetyMode.PUBLICATION) { lineIcon(name, *paths) }
}
