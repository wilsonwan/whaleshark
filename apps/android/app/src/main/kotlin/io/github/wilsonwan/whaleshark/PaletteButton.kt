package io.github.wilsonwan.whaleshark

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.theme.LineIcons

internal class PaletteActions(
    val onList: () -> Boolean = { true },
    val current: (String) -> MachineSessions? = { null },
    val starting: String? = null,
    val start: () -> Unit = {},
    val addConnection: () -> Unit = {},
    val settings: () -> Unit = {},
    val setting: (String) -> Unit = {},
    val machine: Machine? = null,
    val machines: List<Machine> = emptyList(),
)

internal fun sessionActions(selecting: Boolean, vararg buttons: HeaderAction?): List<HeaderAction> {
    if (selecting) return emptyList()
    val actions = buttons.filterNotNull()
    return listOf(
        HeaderAction("session-actions") {
            BoxWithConstraints {
                val across = (maxWidth / touchTarget).toInt().coerceAtLeast(1)
                Column(horizontalAlignment = Alignment.End) {
                    for (line in actions.chunked(across)) HeaderActions(line)
                }
            }
        }
    )
}

private fun HomeSource.currentDirectory(actions: PaletteActions): DirectorySnapshot? {
    val machine = sessions ?: return null
    if (actions.current(id) !== machine || machine.connection == null) return null
    val epoch = directory.cursor?.epoch ?: return null
    return machine.link.directory.snapshot.value.takeIf { it.cursor?.epoch == epoch }
}

internal const val PALETTE_TITLE = "Search and run commands"

@Composable
internal fun paletteButton(
    frame: Frame,
    sources: List<HomeSource>,
    view: HomeView,
    home: HomeActions,
): HeaderAction {
    val actions = home.palette
    val activity = LocalActivity.current as? MainActivity
    val lock = LocalAppLock.current
    val doors = LocalProjectDoors.current
    var open by remember { mutableStateOf(false) }
    var choosing by remember { mutableStateOf<PaletteTarget?>(null) }
    fun allowed(depth: Int) =
        lock?.locked != true &&
            !view.selection.selecting &&
            !frame.sheet.visible &&
            (activity?.covers ?: 0) <= depth &&
            actions.onList()

    fun show(): Boolean {
        if (open || choosing != null || !allowed(0)) return false
        open = true
        return true
    }
    val latest by rememberUpdatedState(::show)
    val keys = activity?.placeKeys
    DisposableEffect(keys) {
        val shortcut = { latest() }
        keys?.palette = shortcut
        onDispose { if (keys != null && keys.palette === shortcut) keys.palette = null }
    }
    fun source(id: String?) = sources.find { it.id == id }
    fun folderOn(folder: JoinedProject?, computer: HomeSource) {
        val id = computer.id
        val directory = computer.currentDirectory(actions) ?: return
        if (folder == null) doors?.addFolder?.invoke(id)
        else {
            val project = folder.on(id) ?: return
            val now = directory.project(project.id) ?: return
            if (now.withoutFolder || now.path != project.data.path) return
            doors?.project?.invoke(id, project.id)
        }
    }
    fun choose(item: PaletteItem) {
        if (!open || item.unavailable != null || !allowed(1)) return
        open = false
        when (val target = item.target) {
            is PaletteTarget.Session -> {
                val at = target.at
                val directory = source(at.connection)?.currentDirectory(actions) ?: return
                if (directory.session(at.session)?.data !is EntityData.Session) return
                home.open(at.connection, at.session, null)
            }
            is PaletteTarget.Folder -> {
                val one = target.folder.places.singleOrNull()
                if (one == null) choosing = target
                else source(one.machine)?.let { folderOn(target.folder, it) }
            }
            is PaletteTarget.Setting -> actions.setting(target.id)
            is PaletteTarget.Tab -> frame.go(target.place)
            PaletteTarget.Command.START ->
                if (source(actions.starting)?.currentDirectory(actions) != null) actions.start()
            PaletteTarget.Command.ADD_FOLDER -> {
                val one = sources.singleOrNull()
                if (one == null) choosing = target else folderOn(null, one)
            }
            PaletteTarget.Command.ADD_CONNECTION -> actions.addConnection()
            PaletteTarget.Command.SETTINGS -> actions.settings()
        }
    }
    if (open) {
        val places = frame.places()
        val keywords = settingsKeywords(actions.machine, actions.machines)
        val index =
            remember(sources, places, actions.starting, keywords) {
                CommandPalette(sources, places, actions.starting, keywords)
            }
        PaletteSheet(index, sources.any { it.paletteProblem != null }, { open = false }, ::choose)
    }
    choosing?.let { target ->
        val folder = (target as? PaletteTarget.Folder)?.folder
        val offered = remember { sources.associateBy { it.id } }
        val machines = remember {
            actions.machines.filter { folder == null || folder.on(it.entry.id) != null }
        }
        var used by remember { mutableStateOf(false) }
        ConnectionChoices(
            machines,
            { choosing = null },
            unavailable = { id ->
                val project = folder?.on(id)
                val here = source(id)
                when {
                    here == null || here.sessions !== offered[id]?.sessions ->
                        "Computer unavailable"
                    here.paletteProblem != null -> here.paletteProblem
                    here.directory.cursor?.epoch != offered[id]?.directory?.cursor?.epoch ->
                        "The list changed. Search again."
                    project != null &&
                        here.directory.project(project.id)?.path != project.data.path ->
                        "Folder unavailable"
                    else -> null
                }
            },
            detail = { folder?.on(it)?.data?.path?.marked() },
        ) {
            if (!used && allowed(1)) {
                used = true
                folderOn(folder, offered.getValue(it))
            }
        }
    }
    return HeaderAction(LineIcons.squareTerminal, PALETTE_TITLE, "command-palette") { show() }
}
