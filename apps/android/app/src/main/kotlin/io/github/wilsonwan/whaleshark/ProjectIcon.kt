package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.FolderMark
import io.github.wilsonwan.whaleshark.protocol.FolderMarkColor
import io.github.wilsonwan.whaleshark.protocol.folderMarkColors
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.missionPictures

internal fun tileLetter(name: String): String {
    val start = name.indices.firstOrNull { Character.isLetterOrDigit(name.codePointAt(it)) }
    return if (start == null) "?"
    else String(Character.toChars(Character.toUpperCase(name.codePointAt(start))))
}

internal val folderPictures by
    lazy(LazyThreadSafetyMode.PUBLICATION) { missionPictures.associateBy { it.name } }

@Composable
internal fun FolderMarkColor.ink() = Color(if (LocalWhalesharkColors.current.dark) dark else light)

@Composable
internal fun ProjectIcon(
    name: String,
    modifier: Modifier = Modifier,
    size: Dp = 34.dp,
    image: ImageBitmap? = null,
    mark: FolderMark? = null,
) {
    val shape = RoundedCornerShape(size * 0.3f)
    val tile = modifier.size(size)
    if (mark is FolderMark.Symbol) {
        val picture = folderPictures[mark.name]
        val color = folderMarkColors.getOrNull(mark.color)
        if (picture != null && color != null) {
            Icon(picture.image, null, tile.testTag("project-symbol"), tint = color.ink())
            return
        }
    }
    if (mark is FolderMark.Emoji) {
        TileText(mark.value, tile.testTag("project-emoji"), size * 0.8f)
        return
    }
    if (mark is FolderMark.Initials) {
        val color = folderMarkColors.getOrNull(mark.color)
        if (color != null) {
            val ink = color.ink()
            val two = mark.value.codePointCount(0, mark.value.length) == 2
            TileText(
                mark.value,
                tile.background(ink.copy(alpha = 0.14f), shape).testTag("project-initials"),
                size * if (two) 0.44f else 0.56f,
                ink,
            )
            return
        }
    }
    if (image != null && mark == null) {
        Image(
            image,
            contentDescription = null,
            tile.clip(shape).testTag("project-image"),
            contentScale = ContentScale.Crop,
        )
        return
    }
    val colors = MaterialTheme.colorScheme
    TileText(
        tileLetter(name),
        tile.border(1.dp, colors.outline, shape).testTag("project-icon"),
        size * 0.56f,
        colors.onSurfaceVariant,
    )
}

@Composable
private fun TileText(value: String, modifier: Modifier, size: Dp, ink: Color = Color.Unspecified) {
    val letters = with(LocalDensity.current) { size.toSp() }
    Box(modifier, Alignment.Center) {
        Text(
            value,
            color = ink,
            softWrap = false,
            maxLines = 1,
            style =
                TextStyle(
                    fontSize = letters,
                    lineHeight = letters,
                    fontWeight = FontWeight.SemiBold,
                ),
        )
    }
}
