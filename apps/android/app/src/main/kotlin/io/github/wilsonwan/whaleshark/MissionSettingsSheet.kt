package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.MISSION_INDEX
import io.github.wilsonwan.whaleshark.protocol.MISSION_LIMITS
import io.github.wilsonwan.whaleshark.protocol.MISSION_NOTICES
import io.github.wilsonwan.whaleshark.protocol.MISSION_PAUSE
import io.github.wilsonwan.whaleshark.protocol.Mission
import io.github.wilsonwan.whaleshark.protocol.MissionColor
import io.github.wilsonwan.whaleshark.protocol.MissionLimits
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.launch

internal val LocalStartNotices = staticCompositionLocalOf<StartNotices?> { null }

internal const val NOT_REMOVED = "It was changed elsewhere, so it was not removed."
private const val PAUSE_WORDS = "What works now stops, and nothing new starts until you resume it."
private const val RESUME_WORDS = "What waits goes on. The app then says what the pause stopped."

private class Unsaved(val problem: String, val then: () -> Unit)

@Composable
internal fun MissionSettingsSheet(place: SettingsPlace, sources: List<HomeSource>) {
    val id = place.mission ?: return
    val source = sources.find { it.id == place.connection }
    val sessions = source?.sessions
    val known = source?.directory?.mission(id) != null
    val loaded = source?.connected != null && source.directory.cursor != null
    LaunchedEffect(source == null, sessions, known, loaded) {
        if (source == null || sessions != null && loaded && !known) place.close()
    }
    if (source == null || sessions == null) return
    val settings = remember(sessions, id) { sessions.missions.settings(id) }
    DisposableEffect(settings) {
        val leave = sessions.missions.open(id)
        onDispose {
            leave()
            if (place.mission != id) settings.closed()
        }
    }
    val mission = settings.mission
    val shown =
        remember(
            mission?.plan,
            mission?.notify,
            mission?.color,
            mission?.session,
            mission?.standIn,
            mission?.goneFolders,
            mission?.continueAfterLimit,
        ) {
            mission
        }
    val current = source.directory
    val project = current.mission(id)
    val chat = project?.session ?: mission?.session
    val coordinator = chat?.let(current::session)?.data as? EntityData.Session
    val folders =
        mission?.let { settings.folders.value(it) }.orEmpty() + settings.removedFolders.keys
    val shownSource =
        remember(
            settings,
            source.name,
            source.state,
            current.cursor?.epoch,
            project?.title,
            chat,
            coordinator?.agent,
            coordinator?.choice,
            coordinator?.mode,
            coordinator?.switchBlock(),
            coordinator?.pinnedAt,
            coordinator?.archivedAt,
            coordinator?.move,
            folders.map { current.project(it) },
            current.takeIf { settings.context.step != null },
        ) {
            source
        }
    SettingsContent(place, settings, shown, shownSource, sources.size > 1)
}

@Composable
private fun SettingsContent(
    place: SettingsPlace,
    settings: MissionSettings,
    mission: Mission?,
    source: HomeSource,
    several: Boolean,
) {
    val scope = rememberCoroutineScope()
    val page = place.page?.let { rememberPage(settings, place, it) }
    var unsaved by remember { mutableStateOf<Unsaved?>(null) }
    var busy by remember { mutableStateOf(false) }
    var note by remember(place.page) { mutableStateOf<String?>(null) }
    fun leave(closing: Boolean = false, then: () -> Unit) {
        if (busy) return
        if (place.typed == null && (!closing || place.name == null)) return then()
        busy = true
        scope.launch {
            val problem = page?.save()
            busy = false
            if (problem != null) {
                unsaved =
                    Unsaved(problem) {
                        place.typed = null
                        leave(closing, then)
                    }
                return@launch
            }
            if (place.typed != null) return@launch
            if (closing) {
                busy = true
                val reason = settings.saveName(place)
                busy = false
                if (reason != null) {
                    unsaved =
                        Unsaved(reason) {
                            place.name = null
                            then()
                        }
                    return@launch
                }
                if (place.name != null) return@launch
            }
            then()
        }
    }
    val close = { leave(closing = true, then = place::close) }
    val list = rememberLazyListState()
    val archived = settings.archived
    val able = source.connected != null && !archived
    Sheet(
        "Settings of the project",
        close,
        tall = true,
        heading = false,
        under = {
            SettingsBar(
                page?.title ?: "Settings",
                back = if (page == null) null else ({ leave { place.show(null) } }),
                remove =
                    if (
                        page == null ||
                            !page.isFile ||
                            page.key == MISSION_INDEX ||
                            page.gone ||
                            !settings.keepsFiles
                    )
                        null
                    else
                        ({
                            if (page.changedSinceOpening) note = NOT_REMOVED
                            else
                                leave {
                                    busy = true
                                    scope.launch {
                                        val result = page.remove()
                                        busy = false
                                        if (result is SessionResult.Failure)
                                            note =
                                                if (result.conflicts) NOT_REMOVED
                                                else result.missionMessage()
                                        else if (place.typed == null) place.show(null)
                                    }
                                }
                        }),
                able = able && !busy && page?.saved != null,
                close = close,
            )
        },
    ) {
        BackHandler(page != null) { leave { place.show(null) } }
        if (mission == null) {
            Box(Modifier.padding(horizontal = 20.dp, vertical = 12.dp)) {
                val failure = settings.desk.failure
                if (source.connected == null) ConnectionStatus(source.state)
                else if (failure == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                else
                    Column {
                        MessageLine(failure)
                        Action("Try again", "settings-again", onClick = settings.desk::retry)
                    }
            }
            val draft = place.typed ?: place.name
            if (draft != null)
                SelectionContainer {
                    Text(
                        draft.text,
                        Modifier.fillMaxWidth()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 20.dp, vertical = 8.dp)
                            .testTag("settings-draft"),
                    )
                }
            return@Sheet
        }
        TopLines(source, settings, archived)
        if (page == null) Sections(source, several, settings, mission, place, list, able)
        else {
            if (!busy) ReadPage(settings, page)
            MissionTextPage(
                page,
                able,
                busy,
                note,
                toRules = { leave { place.show(RULES_PAGE) } },
                save = { anew ->
                    busy = true
                    scope.launch {
                        note = page.save(anew)
                        busy = false
                    }
                },
                typed = { note = null },
            )
        }
    }
    unsaved?.let {
        KeepWriting(it.problem, { unsaved = null }) {
            unsaved = null
            it.then()
        }
    }
}

@Composable
private fun SettingsBar(
    title: String,
    back: (() -> Unit)?,
    remove: (() -> Unit)?,
    able: Boolean,
    close: () -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (back != null) IconAction(LineIcons.arrowLeft, "Back", "settings-back", onClick = back)
        Text(
            title,
            Modifier.weight(1f).padding(horizontal = 12.dp).semantics { heading() },
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.titleLarge,
        )
        if (remove != null)
            Box {
                IconAction(LineIcons.ellipsisVertical, "Menu", "file-menu") { open = true }
                RoundMenu(open, { open = false }) {
                    MenuItem("Remove", LineIcons.trash, "file-remove", enabled = able) {
                        open = false
                        remove()
                    }
                }
            }
        IconAction(LineIcons.x, "Close", "settings-close", onClick = close)
    }
}

@Composable
private fun TopLines(source: HomeSource, settings: MissionSettings, archived: Boolean) {
    if (source.connected == null)
        Text(
            "${source.name.oneLine()} is not connected, so nothing can be changed here now.",
            Modifier.fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 8.dp)
                .testTag("settings-away")
                .semantics { liveRegion = LiveRegionMode.Polite },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = MaterialTheme.typography.bodyMedium,
        )
    if (!archived) return
    Row(
        missionSide.fillMaxWidth().testTag("settings-archived"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(PROJECT_ARCHIVED_LINE, Modifier.weight(1f))
        Chip(
            "Bring back",
            "settings-bring-back",
            enabled = source.connected != null && !settings.archiving,
            filled = true,
        ) {
            settings.archive(false)
        }
    }
    SettingProblem(settings.archiveProblem)
}

private enum class SettingsPart {
    TOP,
    GENERAL,
    RULES,
    FOLDERS,
    MODELS,
    MEMORY,
    NOTIFICATIONS,
    LIMITS,
    END,
}

private val SettingsSection.part
    get() =
        when (this) {
            SettingsSection.GENERAL -> SettingsPart.GENERAL
            SettingsSection.RULES -> SettingsPart.RULES
            SettingsSection.FOLDERS -> SettingsPart.FOLDERS
            SettingsSection.MODELS -> SettingsPart.MODELS
            SettingsSection.MEMORY -> SettingsPart.MEMORY
            SettingsSection.NOTIFICATIONS -> SettingsPart.NOTIFICATIONS
            SettingsSection.PAUSE -> SettingsPart.END
        }

@Composable
private fun ColumnScope.Sections(
    source: HomeSource,
    several: Boolean,
    settings: MissionSettings,
    mission: Mission,
    place: SettingsPlace,
    list: LazyListState,
    able: Boolean,
) {
    val id = settings.id
    val row = source.directory.mission(id)
    val features = settings.machine.missions.features
    val chat = row?.session ?: mission.session
    val pause = settings.pause
    val archived = settings.archived
    val pauses = MISSION_PAUSE in features && !archived
    val parts =
        SettingsPart.entries.filter {
            when (it) {
                SettingsPart.NOTIFICATIONS -> MISSION_NOTICES in features && mission.notify != null
                SettingsPart.LIMITS ->
                    MISSION_LIMITS in features && mission.continueAfterLimit != null
                else -> true
            }
        }
    val wanted = place.section
    val headings = remember { SettingsPart.entries.associateWith { FocusRequester() } }
    LaunchedEffect(wanted) {
        if (wanted == null) return@LaunchedEffect
        val index =
            if (wanted == SettingsSection.PAUSE && !pauses) -1 else parts.indexOf(wanted.part)
        if (index >= 0) {
            list.scrollToItem(index)
            withFrameNanos {}
            if (list.layoutInfo.visibleItemsInfo.any { it.key == wanted.part.name })
                headings.getValue(wanted.part).requestFocus()
        } else list.scrollToItem(0)
        place.section = null
    }
    @Composable
    fun Heading(part: SettingsPart, title: String) =
        Box(Modifier.focusRequester(headings.getValue(part)).focusable()) { Group(title) }
    LazyColumn(
        Modifier.weight(1f).fillMaxWidth().testTag("settings-list"),
        list,
        contentPadding = PaddingValues(top = 8.dp, bottom = 24.dp),
    ) {
        items(parts, { it.name }, { it }) { part ->
            Column(Modifier.fillMaxWidth()) {
                when (part) {
                    SettingsPart.TOP -> Top(source, several, settings, mission, place, able)
                    SettingsPart.GENERAL -> {
                        Heading(part, "General")
                        General(source, settings, mission, place, chat, able)
                    }
                    SettingsPart.RULES -> {
                        Heading(part, "Rules")
                        NavRow(
                            "Rules",
                            "settings-rules",
                            detail = settings.rules.value(mission).preview("None yet"),
                        ) {
                            place.show(RULES_PAGE)
                        }
                    }
                    SettingsPart.FOLDERS -> {
                        Heading(part, "Works in")
                        val visible by
                            remember(list) {
                                derivedStateOf {
                                    list.layoutInfo.visibleItemsInfo.any { it.key == part.name }
                                }
                            }
                        MissionFolders(source, settings, mission, able, visible)
                    }
                    SettingsPart.MODELS -> {
                        Heading(part, "Models")
                        CoordinatorModel(
                            settings,
                            source.directory,
                            source.connected,
                            chat,
                            able,
                        )
                        ThreadsModel(source, settings, mission, able)
                        Stepper(
                            "Sessions at once",
                            settings.maxSessions.value(mission),
                            1..MissionLimits.SESSIONS,
                            able,
                            "settings-sessions",
                        ) {
                            settings.maxSessions.step(it)
                        }
                        SettingProblem(settings.maxSessions.problem)
                    }
                    SettingsPart.MEMORY -> {
                        Heading(part, "Memory")
                        Memory(settings, place, able)
                    }
                    SettingsPart.NOTIFICATIONS -> {
                        Heading(part, "Notifications")
                        Notifications(settings, mission, able)
                    }
                    SettingsPart.LIMITS -> {
                        Heading(part, "When a usage limit is reached")
                        SwitchRow(
                            "Go on by itself",
                            "settings-continue",
                            settings.continues.value(mission),
                            "Sessions that a limit stopped go on when it is over.",
                            able,
                        ) {
                            settings.continues.choose(it)
                        }
                        SettingProblem(settings.continues.problem)
                    }
                    SettingsPart.END -> {
                        Heading(part, if (pauses) "Pause and archive" else "Archive")
                        if (row != null)
                            Ending(
                                settings,
                                source.missionRow(id, row, several),
                                pause,
                                archived,
                                pauses,
                            )
                    }
                }
            }
        }
    }
}

private fun String.preview(none: String) =
    if (isBlank()) none else revealHidden(take(400).trim()).text

@Composable
private fun Top(
    source: HomeSource,
    several: Boolean,
    settings: MissionSettings,
    mission: Mission,
    place: SettingsPlace,
    able: Boolean,
) {
    var looks by remember { mutableStateOf(false) }
    val current = settings.look.value(mission)
    val colors = settings.machine.missions.looks
    val shownColor = current.color.takeIf { colors }
    val focus = LocalFocusManager.current
    var focused by remember { mutableStateOf(false) }
    val name = place.name?.text ?: mission.plan.title
    val elsewhere =
        place.name?.let {
            it.original != mission.plan.title && it.text.trim() != mission.plan.title
        } == true
    val long = name.trim().points() > MissionLimits.TITLE
    fun save() {
        if (place.name != null && able) settings.later { settings.saveName(place) }
    }
    Row(
        Modifier.fillMaxWidth().padding(start = 12.dp, end = 20.dp),
        Arrangement.spacedBy(4.dp),
        Alignment.CenterVertically,
    ) {
        Box(
            Modifier.sizeIn(touchTarget, touchTarget)
                .clip(MaterialTheme.shapes.small)
                .clickable(enabled = able, role = Role.Button) { looks = true }
                .testTag("settings-look")
                .semantics { contentDescription = if (colors) ICON_AND_COLOR else "Icon" },
            Alignment.Center,
        ) {
            MissionIcon(current.icon, shownColor)
        }
        OutlinedTextField(
            name,
            { settings.typeName(place, it) },
            Modifier.weight(1f)
                .testTag("settings-name")
                .onFocusChanged {
                    if (focused && !it.isFocused) save()
                    focused = it.isFocused
                }
                .semantics { contentDescription = "Name" },
            enabled = able,
            isError = long,
            keyboardOptions =
                KeyboardOptions(
                    capitalization = KeyboardCapitalization.Sentences,
                    imeAction = ImeAction.Done,
                ),
            keyboardActions =
                KeyboardActions {
                    if (!focused) save()
                    focus.clearFocus()
                },
            singleLine = true,
        )
    }
    if (long) SettingProblem(NAME_LONG)
    if (elsewhere) {
        SettingNote(
            "This was changed elsewhere. It is now called “${revealHidden(mission.plan.title).text}”.",
            "name-elsewhere",
        )
        FlowRow(missionSide) {
            Chip("Save mine", "name-mine", enabled = able && !long) {
                settings.later { settings.saveName(place, overwrite = true) }
            }
            Chip("Discard", "name-discard") { settings.typeName(place, mission.plan.title) }
        }
    } else SettingProblem(settings.nameProblem)
    SettingProblem(settings.look.problem)
    if (several) Caption(source.name.oneLine(), Modifier.padding(start = 64.dp, top = 4.dp))
    if (!looks) return
    MissionLook(
        MissionLooks(current.icon, shownColor),
        colors,
        if (able) settings.look.problem else "Not connected",
        able,
        { change ->
            settings.look.edit { before ->
                MissionLooks(
                    change.icon ?: before.icon,
                    if (change.color == null) before.color
                    else MissionColor.entries.find { it.wire == change.color },
                )
            }
        },
    ) {
        looks = false
    }
}

@Composable
private fun General(
    source: HomeSource,
    settings: MissionSettings,
    mission: Mission,
    place: SettingsPlace,
    chat: String?,
    able: Boolean,
) {
    NavRow(
        "Goal",
        "settings-goal",
        detail = settings.goal.value(mission).preview("No goal yet"),
    ) {
        place.show(GOAL_PAGE)
    }
    SwitchRow(
        "Has no end",
        "settings-endless",
        settings.endless.value(mission),
        "It goes on until you archive it",
        able,
    ) {
        settings.endless.choose(it)
    }
    SettingProblem(settings.endless.problem)
    val session = chat?.let { source.directory.session(it)?.data as? EntityData.Session }
    SwitchRow(
        "Pin",
        "settings-pin",
        settings.pinned(session),
        "It stands at the top of the list",
        able && session != null,
    ) {
        if (chat != null) settings.pin(chat, it)
    }
    SettingProblem(settings.pinProblem)
    MessagesSwitch(settings, able)
}

@Composable
private fun Memory(settings: MissionSettings, place: SettingsPlace, able: Boolean) {
    val files = settings.files.associateBy { it.name }
    val now = clock(60_000)
    val names =
        listOf(MISSION_INDEX) +
            (files.keys + settings.removedFiles.keys - MISSION_INDEX).sortedBy(::memoryName)
    for (name in names) {
        val file = files[name]
        if (file == null && name in settings.removedFiles) {
            RemovedRow(memoryName(name), "file-undo-$name", able) { settings.returnFile(name) }
            SettingProblem(settings.fileProblems[name])
        } else
            NavRow(
                memoryName(name),
                "settings-file-$name",
                detail = "Nothing yet".takeIf { file == null },
                value = file?.let { ago(it.updatedAt, now) },
            ) {
                place.show(name, file?.updatedAt)
            }
    }
}

@Composable
private fun Notifications(settings: MissionSettings, mission: Mission, able: Boolean) {
    var open by remember { mutableStateOf(false) }
    val level = settings.notices.value(mission)
    val phone = LocalStartNotices.current
    NavRow(
        "Notifications",
        "settings-notices",
        detail = "Off on this phone".takeIf { phone?.allowed == false },
        value = noticeLevels.find { it.id == level }?.name,
        enabled = able,
    ) {
        open = true
    }
    SettingProblem(settings.notices.problem)
    if (open) NoticesSheet(level, able, { open = false }) { settings.notices.choose(it.wire) }
}

@Composable
private fun Ending(
    settings: MissionSettings,
    row: MissionRow,
    pause: ProjectPause,
    archived: Boolean,
    pauses: Boolean,
) {
    val paused = pause.standing?.paused == true
    val connected = settings.reachable
    var asks by remember { mutableStateOf(false) }
    if (asks)
        Confirm(
            archiveQuestion(listOf(row)),
            "Archive",
            { asks = false },
            "Not connected".takeIf { !connected },
        ) {
            asks = false
            settings.archive(true)
        }
    if (pauses && !archived) {
        NavRow(
            if (paused) "Resume" else "Pause this project",
            "settings-pause",
            detail = if (paused) RESUME_WORDS else PAUSE_WORDS,
            enabled = connected && !pause.busy,
            detailLines = Int.MAX_VALUE,
            leading = { RowEnd(if (paused) LineIcons.play else LineIcons.pause) },
        ) {
            pause.set(!paused)
        }
        SettingProblem(pause.problem)
        if (pause.problem != null && paused)
            Action(
                "Try again",
                "settings-pause-again",
                Modifier.padding(horizontal = 20.dp),
                enabled = connected && !pause.busy,
            ) {
                pause.retry()
            }
    }
    NavRow(
        if (archived) "Bring back" else "Archive",
        "settings-archive",
        detail =
            if (archived) "It stands in the list again and can go on."
            else "Its work stops. You can bring it back at any time.",
        enabled = connected && !settings.archiving,
        detailLines = Int.MAX_VALUE,
        leading = { RowEnd(LineIcons.archive) },
    ) {
        if (archived) settings.archive(false) else asks = true
    }
    if (!archived) SettingProblem(settings.archiveProblem)
}

@Composable
internal fun SettingProblem(problem: String?) {
    if (problem != null)
        Box(Modifier.padding(horizontal = 20.dp, vertical = 4.dp).testTag("setting-problem")) {
            MessageLine(problem)
        }
}

@Composable
internal fun SettingNote(words: String, tag: String) =
    Text(
        words,
        Modifier.padding(horizontal = 20.dp, vertical = 4.dp).testTag(tag).semantics {
            liveRegion = LiveRegionMode.Polite
        },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

/** A question between two ways to go on. To [stay] has the focus, and going back means it too. */
@Composable
internal fun Question(
    text: @Composable () -> Unit,
    stay: String,
    go: String,
    dismiss: () -> Unit,
    danger: Boolean = false,
    act: () -> Unit,
) {
    CoverConversation()
    val focus = remember { FocusRequester() }
    AlertDialog(
        onDismissRequest = dismiss,
        text = { ScrollingText { text() } },
        confirmButton = {
            Action(stay, "question-stay", Modifier.focusRequester(focus), look = Look.FILLED) {
                dismiss()
            }
            LaunchedEffect(focus) { focus.requestFocus() }
        },
        dismissButton = {
            Action(go, "question-go", look = if (danger) Look.DANGER else Look.OUTLINED) { act() }
        },
    )
}

@Composable
private fun ScrollingText(content: @Composable () -> Unit) =
    Column(
        Modifier.verticalScroll(rememberScrollState()),
        content = { content() },
    )
