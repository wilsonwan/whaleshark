package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.theme.MissionPicture
import io.github.wilsonwan.whaleshark.theme.missionPictures
import io.github.wilsonwan.whaleshark.theme.projectsIcon
import java.text.Normalizer
import java.util.Locale

private val marksOfLetters = Regex("""\p{M}+""")
private val notInWords = Regex("""[^\p{L}\p{N}]+""")

private fun bare(text: String) =
    Normalizer.normalize(text.lowercase(Locale.ROOT), Normalizer.Form.NFD)
        .replace(marksOfLetters, "")
        .split(notInWords)
        .filter { it.isNotEmpty() }

private val byStoredForm by
    lazy(LazyThreadSafetyMode.PUBLICATION) { missionPictures.associateBy { it.stored } }

/** The line icon that [icon] stores, or null for an emoji of the person and for none. */
internal fun missionPicture(icon: String): MissionPicture? =
    if (icon.endsWith('\uFE0E')) byStoredForm[icon] else null

/** The icon of a project in its stored form, and its colour. */
internal data class MissionLooks(val icon: String = "", val color: MissionColor? = null)

/**
 * What a project of this [name] gets by itself. `missionLookFor` in the protocol package decides it
 * in the same way: `mission-icon-cases.json` holds both to it, and the search too.
 */
internal fun missionLookFor(name: String): MissionLooks {
    for (word in bare(name)) {
        val single = word.removeSuffix("s")
        val picture = missionPictures.find { word in it.words || single in it.words } ?: continue
        return MissionLooks(picture.stored, picture.color)
    }
    return MissionLooks()
}

internal fun searchMissionPictures(query: String): List<MissionPicture> {
    if (query.isBlank()) return missionPictures
    val typed =
        bare(query).ifEmpty {
            return emptyList()
        }
    return missionPictures.filter { picture ->
        val words = picture.words + bare(picture.label)
        typed.all { part ->
            val single = part.removeSuffix("s")
            words.any { it.startsWith(part) || it == single }
        }
    }
}

@Composable
private fun Drawn(image: ImageVector, color: MissionColor?, size: Dp) =
    Icon(
        image,
        contentDescription = null,
        Modifier.size(size),
        tint = color?.strong ?: MaterialTheme.colorScheme.onSurfaceVariant,
    )

/** What [icon] is drawn as, or null for text. */
private fun imageOf(icon: String) =
    if (icon.isEmpty()) projectsIcon else missionPicture(icon)?.image

/** The icon of a project in a list. All are equally wide, also an emoji on its colour. */
@Composable
internal fun MissionIcon(icon: String, color: MissionColor?) {
    val image = imageOf(icon)
    val room =
        with(LocalDensity.current) {
            maxOf(36.dp, MaterialTheme.typography.titleLarge.fontSize.toDp() * 1.4f)
        }
    Box(Modifier.width(room), Alignment.Center) {
        if (image != null) Drawn(image, color, iconSize)
        else
            Box(
                if (color == null) Modifier
                else Modifier.size(room).background(color.soft, MaterialTheme.shapes.small),
                Alignment.Center,
            ) {
                Text(
                    icon,
                    Modifier.clearAndSetSemantics {},
                    maxLines = 1,
                    softWrap = false,
                    style = MaterialTheme.typography.titleLarge,
                )
            }
    }
}

/** The icon of a project without a ground. An emoji fills the [size], whatever the text size is. */
@Composable
internal fun MissionMark(icon: String, color: MissionColor?, size: Dp) {
    val image = imageOf(icon)
    if (image != null) return Drawn(image, color, size)
    val letters = with(LocalDensity.current) { (size * 0.8f).toSp() }
    Box(Modifier.size(size), Alignment.Center) {
        Text(
            icon,
            Modifier.clearAndSetSemantics {},
            fontSize = letters,
            lineHeight = letters,
            maxLines = 1,
            softWrap = false,
        )
    }
}

/**
 * Stands before the name of a project at the top of its pages, or null where the name needs the
 * room.
 */
@Composable
internal fun headerMark(mission: EntityData.Mission): (@Composable () -> Unit)? =
    headerMark(MissionLooks(mission.icon, mission.color))

@Composable
internal fun headerMark(looks: MissionLooks): (@Composable () -> Unit)? =
    if (tightHeader()) null else ({ MissionMark(looks.icon, looks.color, 20.dp) })
