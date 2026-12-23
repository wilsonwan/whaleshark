package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

internal fun tileLetter(name: String): String {
    val start = name.indices.firstOrNull { Character.isLetterOrDigit(name.codePointAt(it)) }
    return if (start == null) "?"
    else String(Character.toChars(Character.toUpperCase(name.codePointAt(start))))
}

/** The project's own icon, or its letter in a grey box of the same size. */
@Composable
internal fun ProjectIcon(
    name: String,
    modifier: Modifier = Modifier,
    size: Dp = 34.dp,
    image: ImageBitmap? = null,
) {
    val shape = RoundedCornerShape(size * 0.3f)
    if (image != null) {
        Image(
            image,
            contentDescription = null,
            modifier.size(size).clip(shape).testTag("project-image"),
            contentScale = ContentScale.Crop,
        )
        return
    }
    val letter = with(LocalDensity.current) { (size * 0.56f).toSp() }
    val colors = MaterialTheme.colorScheme
    Box(
        modifier.size(size).border(1.dp, colors.outline, shape).testTag("project-icon"),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            tileLetter(name),
            color = colors.onSurfaceVariant,
            maxLines = 1,
            style = TextStyle(fontSize = letter, fontWeight = FontWeight.SemiBold),
        )
    }
}
