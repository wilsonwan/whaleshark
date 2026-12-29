package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.WhalesharkColors

@Composable
internal fun ThemeChoices(phone: PhoneSettings, dark: Boolean) {
    val themes = phone.colours
    val selected = themes.chosen(dark)
    val wallpaper = phone.wallpaper(dark)
    val scheme = if (dark) "Dark" else "Light"
    Group(
        "$scheme theme",
        if (wallpaper.palette == null)
            "Android hasn’t supplied ${scheme.lowercase()} wallpaper colours. Wallpaper uses ${selected.name} for now."
        else null,
    )
    LazyRow(
        Modifier.selectableGroup(),
        contentPadding = PaddingValues(horizontal = 20.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        item {
            ThemeCard(
                "theme-$scheme-Wallpaper",
                "Wallpaper",
                (wallpaper.palette ?: selected).colors(themes.changes),
                wallpaper.selected,
            ) {
                phone.chooseWallpaper(dark)
            }
        }
        for ((id, theme) in themes.choices(dark)) item(key = id) {
            ThemeCard(
                "theme-$scheme-$id",
                theme.name,
                theme.colors(themes.changes),
                !wallpaper.selected && theme === selected,
            ) {
                phone.chooseColour(dark, id)
            }
        }
    }
}

@Composable
private fun ThemeCard(
    tag: String,
    name: String,
    colors: WhalesharkColors,
    chosen: Boolean,
    choose: () -> Unit,
) {
    val shape = RoundedCornerShape(16.dp)
    Column(
        Modifier.width(87.dp)
            .clip(shape)
            .background(colors[ColorTokens.bgWindow])
            .border(
                if (chosen) 3.dp else 1.dp,
                if (chosen) colors[ColorTokens.accent] else colors[ColorTokens.borderSubtle],
                shape,
            )
            .testTag(tag)
            .selectable(chosen, role = Role.RadioButton, onClick = choose)
            .padding(8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(
            Modifier.fillMaxWidth()
                .background(colors[ColorTokens.bgSheet], RoundedCornerShape(10.dp))
                .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                "Aa",
                color = colors[ColorTokens.textPrimary],
                style = MaterialTheme.typography.titleMedium,
            )
            Box(Modifier.size(14.dp).background(colors[ColorTokens.accent], CircleShape))
        }
        Text(
            name,
            color = colors[ColorTokens.textPrimary],
            style = MaterialTheme.typography.labelLarge,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
