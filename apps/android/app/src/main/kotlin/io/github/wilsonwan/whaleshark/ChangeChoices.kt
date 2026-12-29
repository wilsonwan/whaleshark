package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.theme.ChangeColours
import io.github.wilsonwan.whaleshark.theme.ColorToken
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

private val side = Modifier.padding(horizontal = 20.dp)

private val colourWords =
    listOf(
        ChangeColours.RED_GREEN to "Red and green",
        ChangeColours.BLUE_ORANGE to "Blue and orange",
    )
/** The words of the setting, each with its name here. */
internal val changeStarts = listOf("auto" to "Automatic", "open" to "Open", "folded" to "Folded")

/** How the changes to files look, and whether each file starts open. */
@Composable
internal fun ChangeChoices(phone: PhoneSettings) {
    Group("Changes")
    Text("Added and removed lines", side, style = MaterialTheme.typography.bodyLarge)
    Segments(
        colourWords.map { (colours, name) -> Segment(name, "change-colours-${colours.word}") },
        colourWords.indexOfFirst { it.first == phone.colours.changes },
        side.padding(vertical = 8.dp),
        stacks = true,
    ) {
        phone.choose(colourWords[it].first)
    }
    ChangeSample()
    Column(
        side.padding(top = 20.dp),
        Arrangement.spacedBy(2.dp),
    ) {
        Text("How files start", style = MaterialTheme.typography.bodyLarge)
        Caption("Automatic opens files up to 1,000 lines. Files you marked as read stay folded.")
    }
    Segments(
        changeStarts.map { (start, name) -> Segment(name, "change-start-$start") },
        changeStarts.indexOfFirst { it.first == phone.changesStart },
        side.padding(vertical = 8.dp),
        stacks = true,
    ) {
        phone.startChanges(changeStarts[it].first)
    }
}

/** A few changed lines, which show the colours to the eye alone. */
@Composable
private fun ChangeSample() {
    val colors = LocalWhalesharkColors.current
    val shape = RoundedCornerShape(16.dp)
    val style = codeStyle()
    @Composable
    fun Line(sign: String, ground: ColorToken, ink: ColorToken, word: ColorToken, said: String) =
        Row(
            Modifier.fillMaxWidth()
                .background(colors[ground])
                .padding(horizontal = 12.dp, vertical = 2.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            Text(sign, color = colors[ink], style = style)
            Text(
                buildAnnotatedString {
                    append("say(")
                    withStyle(SpanStyle(background = colors[word])) { append(said) }
                    append(")")
                },
                color = colors[ColorTokens.textPrimary],
                style = style,
            )
        }
    Column(
        side
            .fillMaxWidth()
            .testTag("change-sample")
            .clearAndSetSemantics {}
            .clip(shape)
            .border(1.dp, colors[ColorTokens.borderSubtle], shape)
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            countGap,
        ) {
            Text(
                "greeting.ts",
                Modifier.weight(1f),
                color = colors[ColorTokens.textMuted],
                style = quietText,
            )
            ChangeCounts(LineCounts(12, 3))
        }
        with(ColorTokens) {
            Line("−", diffDelBg, diffDelFg, diffDelWord, "\"Hello\"")
            Line("+", diffAddBg, diffAddFg, diffAddWord, "\"Good morning\"")
        }
    }
}
