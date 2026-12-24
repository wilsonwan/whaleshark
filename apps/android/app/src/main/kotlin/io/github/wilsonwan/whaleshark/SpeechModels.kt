package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.DictationModel
import io.github.wilsonwan.whaleshark.protocol.ModelMeasures
import io.github.wilsonwan.whaleshark.theme.LineIcons
import java.util.Locale
import kotlin.math.log2

private const val NO_BREAK = '\u00A0'
private const val SPOKEN_SECONDS = 30

/** The size of a model as the desktop app and the pages of the models say it. */
internal fun modelSize(bytes: Long): String =
    if (bytes < 1_000_000_000) "${(bytes + 500_000) / 1_000_000} MB"
    else "%.2f GB".format(Locale.ROOT, bytes / 1e9)

private fun Double.short() = "%.1f".format(Locale.ROOT, this).removeSuffix(".0")

private val ModelMeasures.wordsRight
    get() = 100 - wordErrors

private fun ModelMeasures.speed(onGpu: Boolean) = if (onGpu) gpuSpeed else cpuSpeed

/** What there is to know about a model, in one line. */
internal fun DictationModel.facts(onGpu: Boolean): String =
    listOfNotNull(
            measured?.let { "${it.wordsRight.short()}% of words" },
            measured?.let {
                "$SPOKEN_SECONDS s in ${(SPOKEN_SECONDS / it.speed(onGpu)).short()} s"
            },
            modelSize(bytes),
            languages.oneLine(),
        )
        .joinToString(" · ") { it.replace(' ', NO_BREAK) }

/** The mark of the best models, by their id. A model gets one at most. */
internal fun modelMarks(models: List<DictationModel>, onGpu: Boolean): Map<String, String> {
    val measured = models.mapNotNull { model -> model.measured?.let { model.id to it } }
    val accurate = measured.maxByOrNull { (_, facts) -> facts.wordsRight } ?: return emptyMap()
    val fast = measured.maxBy { (_, facts) -> facts.speed(onGpu) }
    return mapOf(fast.first to "Fastest", accurate.first to "Most accurate")
}

private const val LEVELS = 5.0

/** Accuracy counts from 94% of words to 97%, and speed by each time it doubles. */
private fun ModelMeasures.worth(onGpu: Boolean) =
    (1 + (wordsRight - 94) / 3 * (LEVELS - 1)).coerceIn(1.0, LEVELS) +
        log2(speed(onGpu)).coerceIn(1.0, LEVELS)

/** The best for most people first, and those without measures last. */
internal fun suggestedModels(models: List<DictationModel>, onGpu: Boolean): List<DictationModel> =
    models.sortedByDescending {
        it.measured?.worth(onGpu) ?: 0.0
    }

private fun DictationModel.arrival(): String? =
    when (download.state) {
        "downloading" ->
            "Downloading, " +
                "${if (download.total > 0) download.received * 100 / download.total else 0}%"
        "failed" -> "The download failed: ${download.message.orEmpty().oneLine()}"
        else -> null
    }

/** What a row says about the model in use, or null when it is there. */
internal fun DictationModel.missing(): String? =
    if (download.state == "absent") "Not downloaded" else arrival()

@Composable
internal fun SpeechModelSheet(speech: SpeechOn, close: () -> Unit) {
    val state = speech.state ?: return
    val models = remember(state.models, state.onGpu) { suggestedModels(state.models, state.onGpu) }
    val marks = remember(state.models, state.onGpu) { modelMarks(state.models, state.onGpu) }
    Sheet("Speech model", close) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(top = 8.dp, bottom = 16.dp),
            Arrangement.spacedBy(12.dp),
        ) {
            speech.failure?.let { MessageLine(it) }
            SheetGroup(Modifier.selectableGroup().testTag("speech-models")) {
                for (model in models) ModelRow(
                    speech,
                    model,
                    model.id == state.model,
                    marks[model.id],
                )
            }
        }
    }
}

/** The facts have the whole width under the name, so that they stay in one line. */
@Composable
private fun ModelRow(speech: SpeechOn, model: DictationModel, chosen: Boolean, mark: String?) {
    val colors = MaterialTheme.colorScheme
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val focused by source.collectIsFocusedAsState()
    val touch = chooses(chosen) { if (!chosen) speech.change { useModel(it, model.id) } }
    val facts = model.facts(speech.state?.onGpu == true)
    Column(
        touch
            .modifier(Modifier.fillMaxWidth(), source)
            .testTag("speech-model-${model.id}")
            .rowFill(active = pressed || focused)
            .padding(horizontal = rowPadding)
            .padding(top = 4.dp, bottom = 10.dp)
    ) {
        Row(
            Modifier.fillMaxWidth(),
            Arrangement.spacedBy(12.dp),
            Alignment.CenterVertically,
        ) {
            FlowRow(Modifier.weight(1f), Arrangement.spacedBy(10.dp)) {
                Text(
                    model.name.oneLine(),
                    Modifier.alignByBaseline(),
                    color = if (chosen) colors.primary else colors.onSurface,
                    fontWeight = if (chosen) FontWeight.Medium else FontWeight.Normal,
                    style = MaterialTheme.typography.bodyLarge,
                )
                if (mark != null)
                    Text(
                        mark,
                        Modifier.alignByBaseline(),
                        color = colors.onSurfaceVariant,
                        style = MaterialTheme.typography.bodyMedium,
                    )
            }
            if (chosen)
                Icon(
                    LineIcons.check,
                    contentDescription = null,
                    Modifier.size(iconSize),
                    tint = colors.primary,
                )
            ModelAction(speech, model)
        }
        for (line in listOfNotNull(facts, model.arrival())) Text(
            line,
            color = colors.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
}

@Composable
private fun ModelAction(speech: SpeechOn, model: DictationModel) {
    val name = model.name.oneLine()
    val tag = "speech-get-${model.id}"
    when (model.download.state) {
        "downloading" ->
            Chip("Cancel", tag, label = "Cancel the download of $name") {
                speech.change { cancelDownload(it, model.id) }
            }
        "ready" ->
            Chip("Delete", tag, label = "Delete $name") {
                speech.change { deleteModel(it, model.id) }
            }
        else ->
            Chip("Download", tag, label = "Download $name") {
                speech.change { download(it, model.id) }
            }
    }
}
