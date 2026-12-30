package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.FollowedSetting
import io.github.wilsonwan.whaleshark.protocol.SettingsChange
import io.github.wilsonwan.whaleshark.protocol.titleInstructionsValue
import io.github.wilsonwan.whaleshark.protocol.validGitTextRules

private const val EXAMPLE = "Use short German titles without a full stop."
private const val LIMIT =
    "Use at most 2,000 UTF-8 bytes. Only line breaks and tabs may be control characters."

@Composable
internal fun TitleInstructionsSetting(targets: SettingsTargets, older: List<SettingsTarget>) {
    val setting = FollowedSetting.TITLE_INSTRUCTIONS
    val sharing = targets.sharing(setting)
    key(targets.all, sharing.map { it.machine.entry.id }) {
        TitleInstructionsEditor(
            "title-instructions",
            "These apply to new sessions and when you choose “Suggest a new name”. If your agent can’t follow them, choose a title writer for that computer.",
            sharing.map { it.machine.name to it.settings.titleInstructions.orEmpty() },
            targets.enabled(setting),
        ) {
            targets.save(SettingsChange(titleInstructions = it))
        }
    }
    targets.Apart(setting) { it.settings.titleInstructions.orEmpty().ifEmpty { "No instructions" } }
    for (target in older) Caption(
        "The server on ${target.machine.name} is too old for title instructions, so it is left out.",
        Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
    )
}

@Composable
internal fun ProjectTitleInstructions(
    places: List<StartPlace>,
    several: Boolean,
    enabled: Boolean,
) {
    key(places.map { it.machine.entry.id to it.project.id }) {
        val failures = remember { mutableStateListOf<String>() }
        TitleInstructionsEditor(
            "project-title-instructions",
            "These replace the computer’s instructions for new sessions and when you ask for a new title. Leave blank to follow the computer.",
            places.map { it.machine.name to it.project.data.titleInstructions.orEmpty() },
            enabled,
        ) { text ->
            failures.clear()
            for (place in places) {
                place.projects.setTitleInstructions(place.project.id, text) {
                    failures += if (several) "${place.machine.name} did not change: $it" else it
                }
            }
        }
        if (failures.isNotEmpty())
            Box(Modifier.padding(horizontal = 20.dp, vertical = 4.dp)) {
                MessageLine(failures.joinToString("\n"))
            }
    }
}

@Composable
private fun TitleInstructionsEditor(
    tag: String,
    help: String,
    choices: List<Pair<String, String>>,
    enabled: Boolean,
    save: (String) -> Unit,
) {
    val values = choices.map { it.second }.distinct()
    val mixed = values.size > 1
    val saved = values.singleOrNull().orEmpty()
    var draft by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(saved, mixed) {
        if (!mixed && draft?.takeIf(::validGitTextRules)?.titleInstructionsValue() == saved)
            draft = null
    }
    val typed = draft ?: saved
    val valid = validGitTextRules(typed)
    if (mixed)
        Caption(
            choices.joinToString("\n") { (name, text) ->
                "$name: ${text.ifEmpty { "No instructions" }}"
            },
            Modifier.padding(horizontal = 20.dp),
        )
    TypedSetting(
        "Title instructions",
        tag,
        typed,
        saved,
        if (valid) help else LIMIT,
        enabled,
        { draft = it.takeUnless { it == saved } },
        lines = 4,
        refused = !valid,
        placeholder = if (mixed && draft == null) "Mixed" else EXAMPLE,
        edited = draft != null,
    ) { text ->
        val value = text.titleInstructionsValue()
        if (!mixed && value == saved) draft = null else save(value)
    }
}
