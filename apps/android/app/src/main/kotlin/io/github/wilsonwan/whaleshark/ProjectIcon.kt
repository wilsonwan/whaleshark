package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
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
import io.github.wilsonwan.whaleshark.theme.ColorTokens

private val tileColors =
    with(ColorTokens) {
        listOf(
            project1,
            project2,
            project3,
            project4,
            project5,
            project6,
            project7,
            project8,
            project9,
            project10,
            project11,
            project12,
        )
    }

/** The same name has the same colour on every phone and in the web app. */
internal fun tileColor(name: String) = tileColors[(name.hashCode().toUInt() % 12u).toInt()].light

internal fun tileLetter(name: String): String {
    val start = name.indices.firstOrNull { Character.isLetterOrDigit(name.codePointAt(it)) }
    return if (start == null) "?"
    else String(Character.toChars(Character.toUpperCase(name.codePointAt(start))))
}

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
    val letter = with(LocalDensity.current) { (size * 0.48f).toSp() }
    Box(
        modifier.size(size).background(tileColor(name), shape).testTag("project-icon"),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            tileLetter(name),
            color = ColorTokens.projectFg.light,
            maxLines = 1,
            style = TextStyle(fontSize = letter, fontWeight = FontWeight.SemiBold),
        )
    }
}
