package io.github.wilsonwan.whaleshark

import android.Manifest
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.RetainedEffect
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.scene.Scene
import androidx.navigation3.ui.NavDisplay
import androidx.navigationevent.NavigationEvent
import io.github.wilsonwan.whaleshark.connection.MachineEntry
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.protocol.CLI_CONVERSATIONS
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.EntityKey
import io.github.wilsonwan.whaleshark.protocol.ForgeTab
import io.github.wilsonwan.whaleshark.protocol.LinkedKind
import io.github.wilsonwan.whaleshark.protocol.NoticeAbout
import io.github.wilsonwan.whaleshark.protocol.NoticeSubject
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.MainScope

@Composable
internal fun Confirm(message: String, label: String, dismiss: () -> Unit, confirm: () -> Unit) =
    Confirm(message, label, dismiss, problem = null, confirm = confirm)

/** While there is a [problem], it is said and [confirm] is off. */
@Composable
internal fun Confirm(
    message: String,
    label: String,
    dismiss: () -> Unit,
    problem: String?,
    look: Look = Look.FILLED,
    cancel: String = "Cancel",
    confirm: () -> Unit,
) {
    CoverConversation()
    AlertDialog(
        onDismissRequest = dismiss,
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(message)
                if (problem != null) MessageLine(problem)
            }
        },
        confirmButton = {
            Action(
                label,
                "confirm",
                enabled = problem == null,
                look = look,
                onClick = confirm,
            )
        },
        dismissButton = { Action(cancel, "cancel", onClick = dismiss) },
    )
}

private const val NARROW_WINDOW = 600

/** From this width on the list of sessions stays beside a conversation and a device. */
private val listAndDevice = 1000.dp
private const val DEVICE_SHARE = 0.46f

/** The form for a computer of the list, by its id. */
private const val ADD_LISTED = "add/"

/** The page between sending the first message and the conversation. */
private const val STARTING = "starting"

private const val SETTINGS_LIST = "settings"

private const val NO_WAY_THERE =
    "This phone has no connection to that computer. Add one under Connections to open the session."

/** The pages over a conversation that belong to it. */
internal const val FILES = "files"
internal const val TERMINAL = "terminal"
internal const val BROWSER = "browser"
internal const val DEVICE = "device"
private const val TERMINAL_BROWSER = "terminal/browser"

private fun SaveableStateHolder.shellEntry(route: String, content: @Composable () -> Unit) =
    NavEntry(route, route) {
        if (route in tabRoots) SaveableStateProvider(route, content) else content()
    }

internal fun replacementSession(
    route: String,
    stack: List<String>,
    machine: String?,
    session: String?,
    wide: Boolean = false,
) = session?.takeIf {
    machine != null &&
        (route.startsWith("session/") || wide && route == "${Place.MISSIONS}") &&
        route !in stack &&
        stack.lastOrNull() == "session/$machine/$it"
}

/** The tab [route] belongs to: a tab's root route names it, and other routes sit on [fallback]. */
internal fun placeOfRoute(route: String, fallback: Place): Place =
    when (route) {
        "home" -> Place.SESSIONS
        else -> Place.entries.find { "$it" == route } ?: fallback
    }

/**
 * Whether the page at [route] sits above the tab bar on a narrow window. Settings and every page in
 * it cover the bar, and so do the page of a computer that was added and a session when
 * [fullScreenSessions].
 */
internal fun showsPlaces(route: String, fullScreenSessions: Boolean): Boolean =
    when {
        route.startsWith("page/$READY") -> false
        route == SETTINGS || route.startsWith(IN_SETTINGS) -> false
        route == STARTING || route.startsWith("session/") || route.startsWith(PROJECT_STARTING) ->
            !fullScreenSessions
        else -> true
    }

private const val BAR_IN = 150
private const val BAR_OUT = 100
private const val SETTINGS = "page/settings"
private const val IN_SETTINGS = "settings/"
private const val IN_AUTOMATIONS = "automation/"
private const val IN_FORM = "automation-form/"

/** The page of a connection that was added, before its id. */
private const val READY = "ready/"

private fun String.automationMachine() = substringBeforeLast('/')

private fun String.automationId() = substringAfterLast('/')

/** The form of a new automation has no id after the connection. */
private fun String.formKey() = AutomationKey(automationMachine(), automationId().ifEmpty { null })

/** Where the page of an automation and the form over it stand. */
private class AutomationPages(
    val back: (() -> Unit)?,
    val failed: Boolean,
    val page: (String?) -> Unit,
    val form: (String?) -> Unit,
    val gone: (String) -> Unit,
    val openSession: (Machine, String) -> Unit,
)

/** The pages about one connection, which close when it is gone. */
private val connectionPages = setOf("connection", "edit", "server", "help")

@Composable
internal fun ShellScreen(shell: Shell) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle.currentStateFlow
    val activity = LocalActivity.current as? MainActivity
    val window = LocalWindowInfo.current
    val machines by shell.machines.collectAsState()
    val message by shell.message.collectAsState()
    var place by rememberSaveable { mutableStateOf(Place.SESSIONS) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var session by rememberSaveable { mutableStateOf<String?>(null) }
    var over by rememberSaveable { mutableStateOf<String?>(null) }
    val settingsPlace = rememberSettingsPlace()
    var pages by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var subject by rememberSaveable { mutableStateOf<String?>(null) }
    val shownOnly =
        (activity?.application as? WhalesharkApp)?.shownOnly ?: retain { KeptShownOnly() }
    val only = shownOnly.filter.connection
    var composing by rememberSaveable { mutableStateOf(false) }
    var composingOn by rememberSaveable { mutableStateOf<String?>(null) }
    var refusal by rememberSaveable { mutableStateOf<Refusal?>(null) }
    var automation by rememberSaveable { mutableStateOf<String?>(null) }
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    var fromAutomation by rememberSaveable { mutableStateOf(false) }
    var fromSearch by rememberSaveable { mutableStateOf<String?>(null) }
    var failedRun by rememberSaveable { mutableStateOf(false) }
    val missions = rememberMissionPlace()
    var threadFrom by
        rememberSaveable(stateSaver = nameSaver(ThreadFrom.CHAT)) {
            mutableStateOf(ThreadFrom.CHAT)
        }
    var chatPlace by
        rememberSaveable(stateSaver = sessionPlaceSaver) { mutableStateOf<SessionPlace?>(null) }
    var inProject by
        rememberSaveable(stateSaver = ProjectAutomation.saver) {
            mutableStateOf<ProjectAutomation?>(null)
        }
    val missionList = rememberMissionListState()
    val homeView = rememberHomeView()
    val sheet = rememberSideSheet()
    val watch = activity?.watch
    val opening = watch?.opening?.collectAsState()?.value
    var pending by rememberSaveable { mutableStateOf<String?>(null) }
    val foreground by lifecycle.collectAsState()
    val currentMachine = machines?.find { it.entry.id == selected }
    val working =
        machines
            ?.filter { key(it.entry.id) { it.state() } is MachineState.Connected }
            ?.firstOrNull()
    val subjectMachine =
        machines?.find { it.entry.id == subject }
            ?: currentMachine
            ?: working
            ?: machines?.firstOrNull()
    val source = currentMachine?.sessions
    val fitsDevice by rememberUpdatedState(window.containerDpSize.fitsDeviceBeside())
    val deviceBeside = over == DEVICE && fitsDevice
    val fitsOverview by rememberUpdatedState(window.containerDpSize.fitsOverviewBeside())
    /** The project whose overview is on the screen beside a conversation. */
    var overviewBeside by remember { mutableStateOf<String?>(null) }
    /** Whether the overview was a page of its own in the last window without room for both. */
    var overviewWasPage by rememberSaveable { mutableStateOf(false) }
    fun bare() =
        (over == null || over == DEVICE && fitsDevice || over == OVERVIEW && fitsOverview) &&
            place == Place.SESSIONS &&
            pages.isEmpty() &&
            !composing
    val seen =
        window.isWindowFocused &&
            foreground == Lifecycle.State.RESUMED &&
            activity?.covers == 0 &&
            source?.visuals?.full == null
    val uncovered = seen && bare()
    fun shownInProject() = inProject?.takeIf {
        it.routes.isNotEmpty() &&
            when (place) {
                Place.SESSIONS ->
                    if (fitsOverview) it.mission == overviewBeside
                    else over == OVERVIEW && !it.behind
                Place.MISSIONS -> missions.showsOverview && missions.waiting == it.mission
                else -> false
            }
    }
    val shownAutomation =
        if (!seen || pages.isNotEmpty()) null
        else if (place == Place.AUTOMATIONS) automation?.takeIf { editing == null }
        else shownInProject()?.takeIf { it.form == null }?.page
    val automationScreen = shownAutomation?.let {
        NoticeDestination(
            it.automationMachine(),
            NoticeSubject(it.automationId(), NoticeAbout.AUTOMATION),
        )
    }
    val conversationScreen =
        if (uncovered && currentMachine != null)
            session?.let { NoticeDestination(currentMachine.entry.id, it) }
        else null
    val chat = source?.cards?.chat?.takeIf { uncovered && it.chat == session }
    val screens =
        setOfNotNull(automationScreen, conversationScreen) + chat?.requestsOnScreen().orEmpty()
    DisposableEffect(watch, screens, chat) {
        watch?.screen(*screens.toTypedArray()) { chat?.brings(it) == true }
        onDispose { watch?.screen() }
    }
    fun leaveLinks() = machines?.forEach { it.sessions?.links?.close() }
    fun openLink(machine: Machine, link: LinkVisit) {
        val sessions = machine.sessions ?: return
        val data = sessions.link.directory.snapshot.value.session(link.session)?.data
        val project = (data as? EntityData.Session)?.project ?: return
        val tab = if (link.kind == LinkedKind.PULL) ForgeTab.PULLS else ForgeTab.ISSUES
        val forge = sessions.forge
        pending = null
        subject = machine.entry.id
        pages = emptyList()
        place = Place.FORGE
        fun show() {
            forge.open(project, tab, "${link.number}", link.answer)
            sessions.links.visiting = true
        }
        forge.store?.leaving(::show) ?: show()
    }
    fun leaveDraft(form: String) =
        machines?.firstNotNullOfOrNull { it.sessions }?.drafts?.automations?.leave(form.formKey())
    fun leaveForm() {
        leaveDraft(editing ?: return)
        editing = null
    }
    fun leaveProjectAutomation() {
        inProject?.form?.let(::leaveDraft)
        inProject = null
    }
    fun automationIn(machine: Machine, mission: String) = inProject?.takeIf {
        it.mission == "${machine.entry.id}/$mission"
    }
    fun pageOn(machine: Machine): OpenedOn? {
        val id = session
        val shown = shownInProject()
        return when {
            pages.isNotEmpty() || composing -> null
            place == Place.SESSIONS && id != null && overviewBeside != null -> OpenedOn.Session(id)
            shown != null -> OpenedOn.Automation(shown.mission.substringAfterLast('/'))
            place == Place.MISSIONS ->
                missions.waiting
                    ?.takeIf { missions.showsOverview }
                    ?.takeIf { it.substringBeforeLast('/') == machine.entry.id }
                    ?.let { OpenedOn.Overview(it.substringAfterLast('/')) }
            place != Place.SESSIONS || id == null || selected != machine.entry.id -> null
            over == OVERVIEW ->
                machine.sessions?.shownDirectory()?.missionOf(id)?.let {
                    OpenedOn.Overview(it.mission)
                }
            else -> OpenedOn.Session(id)
        }
    }
    fun keepChatPlace() {
        val id = session ?: return
        val on = machines?.find { it.entry.id == selected }?.sessions ?: return
        val of = on.shownDirectory().missionOf(id) ?: return
        if (!of.isThread(id)) chatPlace = (on.place ?: on.reading)?.takeIf { it.session == id }
    }
    fun openFrom(on: OpenedOn?, machine: Machine, id: String) {
        homeView.selection.close()
        val alreadyShown = selected == machine.entry.id && session == id && bare()
        threadFrom =
            machine.sessions?.shownDirectory()?.threadFrom(id, on, threadFrom) ?: ThreadFrom.CHAT
        val of = machine.sessions?.shownDirectory()?.missionOf(id)
        val automationStays =
            overviewBeside != null &&
                overviewBeside == of?.let { automationIn(machine, it.mission) }?.mission
        if (!automationStays && (threadFrom == ThreadFrom.CHAT || on is OpenedOn.Overview))
            leaveProjectAutomation()
        inProject = inProject?.copy(behind = !automationStays || threadFrom == ThreadFrom.OVERVIEW)
        keepChatPlace()
        leaveLinks()
        fromAutomation = false
        fromSearch = null
        pending = null
        over = null
        composing = false
        pages = emptyList()
        place = Place.SESSIONS
        selected = machine.entry.id
        session = id
        machine.sessions
            ?.shownDirectory()
            ?.runOf(id)
            ?.takeUnless { it.kept || inProject != null }
            ?.let {
                leaveForm()
                automation = "${machine.entry.id}/${it.automation}"
                failedRun = false
                fromAutomation = true
            }
        for (other in machines.orEmpty()) other.sessions?.newSession?.leaveMade()
        machine.sessions?.let { sessions ->
            sessions.selected.value = id
            sessions.reads.open(id, alreadyShown) {
                sessions.visuals?.full == null &&
                    window.isWindowFocused &&
                    lifecycle.value == Lifecycle.State.RESUMED &&
                    activity?.covers == 0 &&
                    shell.machines.value.orEmpty().any { it.sessions === sessions } &&
                    selected == machine.entry.id &&
                    session == id &&
                    bare()
            }
        }
    }
    fun openSession(machine: Machine, id: String) = openFrom(pageOn(machine), machine, id)
    fun keepOverview(machine: Machine, mission: String, open: Boolean) =
        machine.sessions?.overviews?.keep(machine.entry.id, mission, open)
    fun openMission(machine: Machine, id: String, page: String? = null) {
        val chat = machine.sessions?.shownDirectory()?.chatOf(id)
        if (chat != null) {
            openSession(machine, chat)
            missions.forget()
            over = page.takeUnless { it == OVERVIEW && fitsOverview }
            if (page == OVERVIEW && fitsOverview) keepOverview(machine, id, open = true)
        } else {
            session = null
            over = null
            pages = emptyList()
            composing = false
            place = Place.MISSIONS
            leaveProjectAutomation()
            missions.open("${machine.entry.id}/$id")
        }
    }
    fun openPlace(machine: Machine, row: SessionRow, to: SessionView) {
        openSession(machine, row.id)
        over = machine.sessions?.visit(row, to)
    }
    fun go(next: Place) {
        homeView.selection.close()
        pending = null
        if (next == place && next == Place.SESSIONS && pages.isEmpty()) homeView.toTop()
        leaveLinks()
        fromAutomation = false
        fromSearch = null
        pages = emptyList()
        composing = false
        place = next
    }
    fun backToSearch() {
        session = null
        over = null
        missions.forget()
        fromSearch = null
        place = Place.SESSIONS
    }
    val usage = shell.usage
    fun openLimits() {
        usage.machine = null
        usage.choose(UsageMetric.LIMITS)
        go(Place.USAGE)
    }
    fun show(vararg next: String, connection: String? = null) {
        homeView.selection.close()
        pending = null
        if (connection != null) subject = connection
        composing = false
        pages = next.toList()
    }
    fun openProject(connection: String, project: String) {
        val sessions = machines?.find { it.entry.id == connection }?.sessions ?: return
        val epoch = sessions.link.directory.snapshot.value.cursor?.epoch ?: return
        sessions.projects.open(project, epoch, alone = true)
        show("projects", connection = connection)
    }
    fun machineOf(connection: String) = machines?.find { it.entry.id == connection }
    val lock = LocalAppLock.current
    fun answersPlaceKeys() =
        activity?.covers == 0 &&
            lock?.locked != true &&
            homeView.search == null &&
            !homeView.selection.selecting
    fun goToPlace(place: Int) {
        val at = homeView.places.getOrNull(place - 1)?.takeIf { answersPlaceKeys() } ?: return
        val machine = machineOf(at.connection) ?: return
        val sessions = machine.sessions ?: return
        val listed = sessions.shownDirectory().session(at.session)?.data as? EntityData.Session
        if (listed == null || listed.archivedAt != null) return
        if (selected == at.connection && session == at.session && bare()) return
        sessions.place = null
        openSession(machine, at.session)
    }
    DisposableEffect(activity) { onDispose { activity?.placeKeys?.go = {} } }
    SideEffect { activity?.placeKeys?.go = ::goToPlace }
    val numbered = numbersShown(answersPlaceKeys() && activity?.placeKeys?.held == true)
    LaunchedEffect(machines, subject, pages) {
        val saved = machines?.map { it.entry.id } ?: return@LaunchedEffect
        if (subject !in saved) pages = pages.takeWhile { it !in connectionPages }
        pages = pages.takeWhile { !it.startsWith(READY) || it.removePrefix(READY) in saved }
        if (selected != null && selected !in saved) {
            selected = null
            session = null
            over = null
            pending = null
        }
    }
    if (watch != null) {
        NotificationPermission(activity)
        LaunchedEffect(opening, machines) {
            val request = opening ?: return@LaunchedEffect
            val all = machines ?: return@LaunchedEffect
            if (!watch.opening.compareAndSet(request, null)) return@LaunchedEffect
            if (request.limits) {
                currentMachine?.sessions?.visuals?.closeFull()
                sheet.open = false
                openLimits()
                return@LaunchedEffect
            }
            val target = request.target
            val machine =
                target?.machine?.let { id ->
                    all.find { it.entry.id == id } ?: all.find { it.serverId == id }
                }
            val guest = target?.takeIf { it.subject.guest }?.id
            if (target != null && machine == null && guest == null)
                shell.message.value = NO_WAY_THERE
            (activity.application as WhalesharkApp).hub.desk.press(guest)
            if (machine != null && target.subject.automation) {
                currentMachine?.sessions?.visuals?.closeFull()
                show()
                sheet.open = false
                leaveForm()
                automation = "${machine.entry.id}/${target.id}"
                failedRun = true
                place = Place.AUTOMATIONS
                return@LaunchedEffect
            }
            machine?.sessions?.visuals?.closeFull()
            keepChatPlace()
            selected = machine?.entry?.id
            session = null
            pending = target?.takeIf { machine != null && !it.subject.spoken }?.id
            machine?.sessions?.cards?.unfolds = pending
            over = null
            composing = false
            pages = emptyList()
            sheet.open = false
            place = Place.SESSIONS
        }
    }
    if (pending != null && currentMachine != null && source != null) {
        val state by source.link.state.collectAsState()
        val activityState by source.link.directory.activity.collectAsState()
        val shown = currentMachine.shownDirectory()
        LaunchedEffect(source, state, activityState, shown, pending, uncovered) {
            val id = pending ?: return@LaunchedEffect
            if (!uncovered) return@LaunchedEffect
            val listed = EntityKey("session", id) in shown.entities
            val current = source.connection != null && activityState.current
            val refusal = state.refusal().takeUnless { state == MachineState.Idle }
            if (listed || current) openSession(currentMachine, id)
            else if (refusal != null) {
                pending = null
                shell.message.value =
                    "${refusal.about(currentMachine.name)}, so this session cannot be opened."
            }
        }
    }
    val permission =
        rememberLauncherForActivityResult(remember { RequestPermission() }) { granted ->
            if (!granted) shell.message.value = LAN_REFUSED
            shell.pendingPermission.value?.let(shell::connect)
            shell.pendingPermission.value = null
            activity?.refreshNotifications()
        }
    val connect: (MachineEntry) -> Unit = { entry ->
        if (Build.VERSION.SDK_INT >= 37 && shell.needsPermission(entry)) {
            shell.pendingPermission.value = entry.id
            permission.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
        } else shell.connect(entry.id)
    }
    val refreshing = rememberCoroutineScope()
    val homeRefresh = remember { HomeRefresh(refreshing) }
    val start = (activity?.application as? WhalesharkApp)?.start
    val addState by shell.addState.collectAsState()
    LaunchedEffect(addState) {
        val saved = addState as? AddState.Saved ?: return@LaunchedEffect
        if (shell.addState.compareAndSet(saved, AddState.Idle)) {
            pending = null
            pages = if (start?.finished == false) emptyList() else listOf(READY + saved.entry.id)
            place = Place.SESSIONS
            over = null
            composing = false
            session = null
            subject = saved.entry.id
            connect(saved.entry)
        }
    }
    fun openOverview(machine: Machine, mission: String, page: String?) {
        val read = chatPlace
        openMission(machine, mission, page)
        if (read != null && read.session == session) machine.sessions?.place = read
    }
    fun leaveSession(machine: Machine?, of: MissionOf?, left: String) {
        val behind = inProject.takeIf { threadFrom == ThreadFrom.OVERVIEW }
        val home = behind?.mission?.substringBeforeLast('/')?.let(::machineOf)
        if (fitsOverview && over == OVERVIEW) over = null
        when {
            behind != null && home != null -> {
                openOverview(home, behind.mission.substringAfterLast('/'), OVERVIEW)
                inProject = behind.copy(behind = false)
            }
            of == null || machine == null -> {
                session = null
                if (fromAutomation) go(Place.AUTOMATIONS)
            }
            of.isThread(left) ->
                openOverview(
                    machine,
                    of.mission,
                    OVERVIEW.takeIf { threadFrom == ThreadFrom.OVERVIEW && !fitsOverview },
                )
            else -> {
                session = null
                go(Place.MISSIONS)
            }
        }
    }
    fun openBeside(machine: Machine, id: String) {
        val from = session
        val of = from?.let { machine.sessions?.shownDirectory()?.missionOf(it) }
        openSession(machine, id)
        if (from == null || of?.isThread(from) != true || chatPlace?.session != id) return
        machine.sessions?.place = chatPlace
    }
    fun ofCurrent(id: String?) = id?.let { source?.shownDirectory()?.missionOf(it) }
    /** Leads from the overview to the chat with the coordinator, also from a thread beside it. */
    fun openChat() {
        over = null
        val id = session ?: return
        val of = ofCurrent(id) ?: return
        if (currentMachine != null && of.isThread(id))
            openOverview(currentMachine, of.mission, null)
    }
    fun closeOverview() {
        val machine = currentMachine ?: return
        over = null
        val mission = ofCurrent(session)?.mission ?: return
        keepOverview(machine, mission, open = false)
        val behind = automationIn(machine, mission)?.takeIf { it.behind } ?: return
        inProject = behind.copy(behind = false)
        threadFrom = ThreadFrom.CHAT
    }
    fun openPage(page: String) {
        val of = ofCurrent(session)
        if (page != OVERVIEW || !fitsOverview || currentMachine == null || of == null) over = page
        else {
            over = null
            if (
                currentMachine.sessions?.missions?.desk(of.mission)?.wantedTab != null &&
                    automationIn(currentMachine, of.mission) != null
            )
                leaveProjectAutomation()
            keepOverview(currentMachine, of.mission, open = true)
        }
    }
    fun keepInProject(left: ProjectAutomation?) {
        val behind = inProject?.behind == true
        inProject = left?.takeIf { it.routes.isNotEmpty() }
        if (inProject != null) return
        if (behind) threadFrom = ThreadFrom.CHAT
        if (fitsOverview && over == OVERVIEW) over = null
    }
    fun leaveAutomationPage() {
        inProject?.form?.let(::leaveDraft)
        keepInProject(inProject?.takeIf { it.form != null }?.copy(form = null))
    }
    val archived = machines?.find { it.sessions?.archives?.showing == true }
    val page = pages.lastOrNull()
    val visited = subjectMachine?.sessions?.takeIf { it.links.visiting }
    val back: () -> Unit = {
        pending = null
        when {
            homeView.selection.selecting -> homeView.selection.close()
            page == "projects" && subjectMachine?.sessions?.projects?.back() == true -> Unit
            page != null -> pages = pages.dropLast(1)
            shownInProject()?.run { form != null || !behind } == true -> leaveAutomationPage()
            place == Place.FORGE && visited?.forge?.onItem == true ->
                visited.forge.store?.leaving {
                    visited.links.visiting = false
                    place = Place.SESSIONS
                }
            place == Place.FORGE && subjectMachine?.sessions?.forge?.back() == true -> Unit
            place == Place.AUTOMATIONS && editing != null -> leaveForm()
            place == Place.AUTOMATIONS && automation != null -> automation = null
            place == Place.MISSIONS && fromSearch != null -> backToSearch()
            place == Place.MISSIONS && missions.back() -> Unit
            place != Place.SESSIONS -> {
                visited?.links?.visiting = false
                place = Place.SESSIONS
            }
            over == STARTING && currentMachine?.sessions?.newSession?.choosing != null ->
                currentMachine.sessions.newSession.stopWaiting()
            over == TERMINAL_BROWSER -> over = TERMINAL
            over != null && over == fromSearch -> backToSearch()
            over == OVERVIEW && !fitsOverview -> openChat()
            over != null && over != OVERVIEW -> over = null
            session != null && fromSearch != null -> backToSearch()
            session != null -> {
                val left = session.orEmpty()
                leaveSession(currentMachine, source?.shownDirectory()?.missionOf(left), left)
            }
            else -> archived?.sessions?.archives?.close()
        }
    }
    val backToSessions = start?.backToSessions == true
    LaunchedEffect(backToSessions) {
        if (backToSessions) {
            start.wentBackToSessions()
            go(Place.SESSIONS)
        }
    }
    val dialogs = retain { ServerDialogs() }
    var identified by rememberSaveable { mutableStateOf<String?>(null) }
    val all = machines
    val app = activity?.application as? WhalesharkApp
    val forgeOverview = app?.forge ?: retain { ForgeOverview(MainScope(), null) }
    val prompts = retain { PromptKeeper() }
    ReopenSettings(settingsPlace, currentMachine, selected, session, over) { over = it }
    CompositionLocalProvider(
        LocalPromptKeeper provides prompts,
        LocalPhoneSettings provides (app?.phone ?: LocalPhoneSettings.current),
        LocalReading provides (app?.reading ?: LocalReading.current),
        LocalVoice provides (app?.voice ?: LocalVoice.current),
        LocalReadAloud provides app?.readAloud,
        LocalStart provides (app?.start ?: LocalStart.current),
        LocalSharers provides
            (app?.let { Sharers(it.shared, machines.orEmpty().size > 1) } ?: LocalSharers.current),
        LocalHub provides app?.hub,
        LocalSettingsPlace provides settingsPlace,
        LocalStartNotices provides activity?.let { startNotices(it) },
        LocalServers provides machines.orEmpty(),
        LocalAgentDetails provides machines.orEmpty().agentDetails(currentMachine ?: working),
        LocalConnectSpeech provides
            { wanted ->
                val saved = machines.orEmpty().forSpeech(wanted)
                val listed = app?.others?.entries?.value?.find { it.id == wanted }
                fun openConnections(vararg inner: String) {
                    pending = null
                    pages = listOf("settings", "connections", *inner)
                }
                when {
                    saved == null && listed?.canConnect == true ->
                        openConnections("$ADD_LISTED$wanted")
                    saved == null -> openConnections()
                    offline(saved.name, saved.sessions?.link?.state?.value)?.away ==
                        Away.FAILED -> {
                        subject = saved.entry.id
                        openConnections("connection")
                    }
                    else -> connect(saved.entry)
                }
            },
        LocalOpenSettings provides
            {
                pending = null
                pages = listOf(it)
            },
        LocalProjectDoors provides
            ProjectDoors(
                ::openProject,
                { connection, id -> machineOf(connection)?.let { openSession(it, id) } },
                { connection, row, to -> machineOf(connection)?.let { openPlace(it, row, to) } },
                { connection ->
                    machineOf(connection)?.sessions?.projects?.add(opensSession = false)
                    show("projects", connection = connection)
                },
                { connection, id ->
                    machineOf(connection)
                        ?.takeIf { it.sessions?.shownDirectory()?.mission(id) != null }
                        ?.let { { openMission(it, id) } }
                },
            ),
        LocalOpenAgent provides { machine, agent -> show("agents/$agent", connection = machine) },
        LocalOpenLimits provides
            { machine, agent ->
                if (app?.reading?.places?.contains(Place.USAGE) != false) openLimits()
                else show("agents/$agent", connection = machine)
            },
    ) {
        prompts.Show()
        app?.hub?.let { hub ->
            AskedGuest(
                hub.desk,
                free = bare() && session == null,
                { at ->
                    selected = at.connection
                    pending = at.session
                },
            ) {
                show("settings", "hub-guests")
            }
            if (pending == null) GuestSheets(hub, machines.orEmpty()) { show("settings", it) }
        }
        Surface(Modifier.fillMaxSize()) {
            if (all != null)
                BoxWithConstraints(Modifier.fillMaxSize()) {
                    val wide by rememberUpdatedState(maxWidth >= NARROW_WINDOW.dp)
                    val everyMachine by rememberUpdatedState(all)
                    val machine by rememberUpdatedState(all.find { it.entry.id == selected })
                    val about by rememberUpdatedState(subjectMachine)
                    val chosen by rememberUpdatedState(all.find { it.entry.id == subject })
                    val sessions = machine?.sessions
                    val opened = if (machine != null) session else null
                    fun closeFiles() {
                        if (
                            (over == FILES || isThreadFile(over) || isPdfUpload(over)) &&
                                place == Place.SESSIONS &&
                                pages.isEmpty() &&
                                session == opened &&
                                machine?.sessions === sessions
                        )
                            back()
                    }
                    val sessionPages = remember { mutableStateListOf<String>() }
                    val removed = sessions?.removedWithProject
                    LaunchedEffect(removed) {
                        if (sessions == null || removed == null) return@LaunchedEffect
                        sessions.removedWithProject = null
                        if (session != removed.session) return@LaunchedEffect
                        session = null
                        shell.message.value =
                            "The folder ${removed.projectName.marked()} was removed from Whaleshark."
                    }
                    val left =
                        sessions?.rowActions?.done?.takeIf {
                            it.inside && it.action == RowAction.ARCHIVE
                        }
                    LaunchedEffect(left) {
                        if (left == null || session != left.row.id) return@LaunchedEffect
                        if (fromSearch != null) backToSearch()
                        else leaveSession(machine, left.row.owner as? MissionOf, left.row.id)
                    }
                    val held = opened ?: sessionPages.lastOrNull()
                    if (sessions != null && held != null) {
                        RetainedEffect(sessions, held) {
                            sessions.selected.value = held
                            onRetire { sessions.selected.compareAndSet(held, null) }
                        }
                    }
                    if (sessions != null && opened != null && place == Place.SESSIONS)
                        FollowDevices(sessions)
                    val started = sessions?.newSession
                    if (
                        over == STARTING &&
                            place == Place.SESSIONS &&
                            page == null &&
                            started != null
                    )
                        RetainedEffect(started) { onRetire { started.stopWaiting() } }
                    LaunchedEffect(started, started?.destination, started?.pending, over) {
                        if (over != null) sessions?.visuals?.closeFull()
                        if (over != STARTING || started == null || machine?.sessions !== sessions)
                            return@LaunchedEffect
                        val destination = started.destination
                        if (destination != null) {
                            threadFrom = ThreadFrom.CHAT
                            started.startingOn
                                ?.takeUnless { it === sessions }
                                ?.let { selected = it.machineId }
                            session = destination
                            over = null
                        } else if (started.pending == null) {
                            over = null
                            composing = true
                        }
                    }
                    val panel = chosen?.server
                    val probes =
                        page == "server" ||
                            page == "connection" && key(panel) { chosen?.state() }.needsServerCard()
                    if (panel != null && probes) {
                        RetainedEffect(panel) {
                            panel.send(ServerCommand.OPEN, panel.current())
                            onRetire {}
                        }
                    }
                    LaunchedEffect(panel, page) {
                        if (page == "server" && chosen != null && panel == null)
                            pages = pages.dropLast(1)
                    }
                    val drafting = all.find {
                        val form = it.sessions?.newSession
                        it.entry.id == composingOn &&
                            (composing ||
                                form?.draft?.empty == false ||
                                form?.waiting?.files?.isNotEmpty() == true ||
                                form?.made != null ||
                                it.sessions?.clones?.incoming != null)
                    }
                    val written = all.find {
                        composingOn == null && it.entry.id == it.sessions?.drafts?.newestStart()
                    }
                    val starting = drafting ?: written ?: startingMachine(all, only, selected)
                    StartWhereMade(all, starting) { composingOn = it.entry.id }
                    val showStart = bare() && opened == null && pending == null
                    val form = starting?.sessions?.newSession.takeIf { composing || showStart }
                    val filter = starting?.project?.collectAsState()?.value
                    var cli by retain(form) { mutableStateOf<CliPicker?>(null) }
                    if (form != null && starting != null) {
                        cli?.let { view ->
                            CliSheet(view, starting, { cli = null }) { openSession(starting, it) }
                        }
                        RetainedEffect(form, filter) {
                            if (showStart && !wide) form.open(filter, compact = true)
                            else form.restore(filter)
                            onRetire { form.close(starting = over == STARTING) }
                        }
                    }
                    fun compose(machine: Machine) {
                        archived?.sessions?.archives?.close()
                        pending = null
                        composingOn = machine.entry.id
                        pages = emptyList()
                        place = Place.SESSIONS
                        over = null
                        session = null
                        composing = true
                    }
                    val draftMachine = all.find { it.sessions?.clones?.openDraft == true }
                    LaunchedEffect(draftMachine) {
                        if (draftMachine != null) {
                            draftMachine.sessions?.clones?.openDraft = false
                            compose(draftMachine)
                            draftMachine.sessions?.newSession?.expand(refresh = true)
                        }
                    }
                    val sentHere = all.find { it.sessions?.clones?.startedHere == true }
                    LaunchedEffect(sentHere) {
                        if (sentHere == null) return@LaunchedEffect
                        sentHere.sessions?.clones?.startedHere = false
                        if (
                            sentHere == starting && composing && pages.isEmpty() && session == null
                        ) {
                            selected = sentHere.entry.id
                            composing = false
                            over = STARTING
                        }
                    }
                    val adding = all.find { it.sessions?.projects?.startsSession == true }
                    LaunchedEffect(adding) {
                        adding?.sessions?.projects?.startsSession = false
                        if (adding != null && page == "projects") compose(adding)
                    }
                    app?.let { ForgetUnusedProjects(all, it.toBring) }
                    if (activity != null)
                        TakeShared(
                            (activity.application as WhalesharkApp).sharing,
                            starting,
                            all,
                            ::compose,
                        )
                    val sources = all.map { key(it.entry.id) { it.source() } }
                    val reading = LocalReading.current
                    val connection = only?.takeIf { id -> sources.any { it.id == id } }
                    val folder = shownOnly.filter.project?.resolve(sources, connection)
                    val homeFilter = HomeFilter(connection, folder)
                    SideEffect {
                        if (sources.isNotEmpty()) shownOnly.follow(homeFilter)
                        for (choice in all) {
                            val id = choice.entry.id
                            choice.project.value =
                                if (connection == null || id == connection) folder?.places?.get(id)
                                else null
                        }
                    }
                    MovedDrafts(sources)
                    if (opened != null && sessions != null && bare() && pending == null)
                        key(sessions.machineId, opened) {
                            FollowMove(sessions, opened, sources, seen) { destination, id ->
                                if (session == opened && selected == sessions.machineId && bare())
                                    machineOf(destination)?.let { openSession(it, id) }
                            }
                        }
                    val floating = remember { FloatingPlace() }
                    val sessionsMenu =
                        rowMenu(sources, floating = floating) { id, row, to ->
                            all.find { it.entry.id == id }?.let { openPlace(it, row, to) }
                        }
                    val withOverview =
                        if (
                            !fitsOverview ||
                                opened == null ||
                                place != Place.SESSIONS ||
                                deviceBeside
                        )
                            null
                        else
                            sources
                                .find { it.id == selected }
                                ?.projectOf(opened)
                                ?.takeIf {
                                    over == OVERVIEW ||
                                        sessions
                                            ?.overviews
                                            ?.shows(it.connection, it.mission, maxWidth) == true
                                }
                    val besideOverview = withOverview?.takeIf {
                        pages.isEmpty() && (over == null || over == OVERVIEW)
                    }
                    SideEffect { overviewBeside = besideOverview?.key }
                    val automationAhead =
                        besideOverview != null &&
                            inProject?.run { !behind && mission == besideOverview.key } == true
                    LaunchedEffect(besideOverview?.key, automationAhead, over) {
                        if (!fitsOverview) overviewWasPage = over == OVERVIEW
                        val shown = besideOverview ?: return@LaunchedEffect
                        if (automationAhead) over = OVERVIEW
                        val kept = sessions?.overviews ?: return@LaunchedEffect
                        val opens =
                            overviewWasPage ||
                                !kept.shows(shown.connection, shown.mission, maxWidth)
                        if (over == OVERVIEW && opens)
                            kept.keep(shown.connection, shown.mission, open = true)
                        overviewWasPage = false
                    }
                    val overviewFocus = remember { OverviewFocus() }
                    val latestAhead = rememberUpdatedState(automationAhead)
                    val pressed = remember {
                        {
                            if (fitsOverview && over == OVERVIEW && !latestAhead.value) over = null
                        }
                    }
                    val split =
                        rememberSessionSplit(
                            maxWidth,
                            withOverview?.let { listBesideOverview(maxWidth) },
                        )
                    val nextRequest by
                        rememberUpdatedState(
                            if (opened == null && (!wide || !bare() || pending != null)) null
                            else
                                nextRequest(
                                    sources,
                                    currentMachine,
                                    opened,
                                    shell,
                                    compact = split.compact,
                                ) { target, id ->
                                    if (
                                        bare() &&
                                            pending == null &&
                                            selected == currentMachine?.entry?.id &&
                                            session == opened
                                    )
                                        openSession(target, id)
                                }
                        )
                    val half = this.maxWidth / 2 - railWidth + paneGap / 2
                    fun tab(next: Place) {
                        if (!wide)
                            when (next) {
                                Place.SESSIONS -> {
                                    session = null
                                    over = null
                                    archived?.sessions?.archives?.close()
                                }
                                Place.FORGE -> about?.sessions?.forge?.close()
                                Place.AUTOMATIONS -> {
                                    leaveForm()
                                    automation = null
                                }
                                Place.MISSIONS -> missions.close()
                                else -> Unit
                            }
                        go(next)
                    }
                    val directories = sources.map { it.directory }
                    val runs =
                        remember(directories) {
                            directories.mapNotNull { it.runsState() }.minOrNull()
                        }
                    val openRun = opened?.let { id ->
                        sources
                            .find { it.id == selected }
                            ?.directory
                            ?.runOf(id)
                            ?.takeUnless { it.kept }
                    }
                    val ofMission = opened?.let { id ->
                        sources.find { it.id == selected }?.directory?.missionOf(id)
                    }
                    val ledFrom =
                        inProject?.mission?.takeIf {
                            opened != null &&
                                (over == OVERVIEW || threadFrom == ThreadFrom.OVERVIEW)
                        }
                    val ofProject = ofMission?.let { "$selected/${it.mission}" }
                    fun frameAt(at: Place) =
                        Frame(
                            at,
                            half.takeIf { wide },
                            sheet,
                            sources.any { it.trouble != null },
                            when {
                                wide && pages.firstOrNull() == SETTINGS_LIST -> null
                                at == Place.SESSIONS && (ofMission != null || ledFrom != null) ->
                                    Place.MISSIONS
                                at == Place.SESSIONS && openRun != null -> Place.AUTOMATIONS
                                else -> at
                            },
                            runs,
                            sources.sumOf { it.directory.missionsWaiting() },
                            ::tab,
                        )
                    val frame = frameAt(place)
                    val latestFrame = rememberUpdatedState(frame)
                    val latestSources = rememberUpdatedState(sources)
                    val expansion by
                        messageMotion(
                            composing || form?.dictating == true,
                            form?.input?.focused == true,
                        )
                    val starter =
                        starting?.sessions?.let { own ->
                            fun open() {
                                if (!own.newSession.shown) own.newSession.open(filter)
                                else if (!wide && !composing) own.newSession.expand(refresh = true)
                                compose(starting)
                            }
                            fun collapse() {
                                own.newSession.conversation?.left()
                                composing = false
                            }
                            Starter(
                                composing,
                                { if (it) open() else collapse() },
                                expansion,
                            ) { room ->
                                key(own) {
                                    StartComposer(
                                        starting,
                                        own,
                                        all.filter { it.sessions != null },
                                        room,
                                        StartActions(
                                            { folder ->
                                                open()
                                                cli = CliPicker(own, folder).also { it.request() }
                                            },
                                            { other, project ->
                                                other.sessions
                                                    ?.newSession
                                                    ?.takeOver(
                                                        own.newSession,
                                                        starting.name,
                                                        project,
                                                    )
                                                compose(other)
                                            },
                                            {
                                                own.projects.add()
                                                show("projects", connection = starting.entry.id)
                                            },
                                            {
                                                selected = starting.entry.id
                                                session = null
                                                composingOn = starting.entry.id
                                                composing = false
                                                over = STARTING
                                            },
                                            ::collapse,
                                            ::open,
                                            {
                                                own.newSession.expand()
                                                compose(starting)
                                            },
                                        ),
                                        composing,
                                        wide,
                                        expansion,
                                    )
                                }
                            }
                        }
                    val latestStarter = rememberUpdatedState(starter)
                    val gettingStarted by rememberUpdatedState(showsGettingStarted(all))
                    val beforePage = pages.getOrNull(pages.size - 2)
                    val addsForPage =
                        page == "projects" &&
                            if (beforePage == null) gettingStarted else beforePage.startsWith(READY)
                    val addsProject = about?.sessions?.projects?.run { adder ?: editor } != null
                    LaunchedEffect(addsForPage, addsProject) {
                        if (addsForPage && !addsProject) pages = pages.dropLast(1)
                    }
                    val refreshAll =
                        Refresh(homeRefresh.going) {
                            homeRefresh.start(all) { connect(it.entry) }
                        }
                    var creating by remember { mutableStateOf<AutomationStart?>(null) }
                    fun openArchive() {
                        split.hidden = false
                        go(Place.SESSIONS)
                        sources
                            .filter { it.sessions != null }
                            .maxByOrNull { it.directory.archivedCount() ?: 0 }
                            ?.sessions
                            ?.archives
                            ?.open()
                    }
                    fun openSetting(next: String) {
                        refusal = null
                        when (next) {
                            "projects" -> {
                                for (one in all) one.sessions?.projects?.leaveAlone()
                                show(next)
                            }
                            "archived" -> {
                                pages = emptyList()
                                openArchive()
                            }
                            else -> show("settings", next)
                        }
                    }
                    val home: @Composable (Frame) -> Unit = { homeFrame ->
                        val showing = archived
                        val closingLine = @Composable { ClosingLine { show(WHY_CLOSED) } }
                        if (gettingStarted)
                            Column {
                                ListNotices(closingLine)
                                GettingStarted(all, activity?.let { startNotices(it) }, !wide) {
                                    page,
                                    connection ->
                                    show(page, connection = connection)
                                }
                            }
                        else if (all.isEmpty())
                            TabPage(homeFrame) {
                                ListNotices(closingLine)
                                StartScreen({ show("add") }, { show("scan") })
                            }
                        else if (showing?.sessions != null)
                            key(showing.sessions) {
                                ArchivePane(
                                    showing.source(),
                                    homeView,
                                    sources.across(),
                                    all.size > 1,
                                    opened.takeIf { selected == showing.entry.id },
                                    {
                                        ConnectionChip(
                                            all,
                                            showing,
                                            Modifier.padding(
                                                start = 16.dp,
                                                top = 8.dp,
                                                end = 16.dp,
                                            ),
                                        ) { id ->
                                            showing.sessions.archives.close()
                                            all.find { it.entry.id == id }
                                                ?.sessions
                                                ?.archives
                                                ?.open()
                                        }
                                    },
                                    sessionsMenu,
                                ) {
                                    openSession(showing, it)
                                }
                            }
                        else {
                            fun find(id: String) = all.find { it.entry.id == id }
                            fun searched(page: String? = null) {
                                if (homeView.search != null) fromSearch = page.orEmpty()
                            }
                            HomePane(
                                homeFrame,
                                sources,
                                homeFilter,
                                homeView,
                                opened?.let { "$selected/$it" },
                                HomeActions(
                                    open = { id, session, place ->
                                        find(id)?.let {
                                            it.sessions?.place = place?.run {
                                                SessionPlace(this.session, item, seq)
                                            }
                                            openSession(it, session)
                                            searched()
                                        }
                                    },
                                    menu = sessionsMenu,
                                    filter = shownOnly::choose,
                                    addProject = { show("projects", connection = it) },
                                    openConnection = { show("connection", connection = it) },
                                    start = starter.takeUnless { wide },
                                    openDraft = { id ->
                                        find(id)?.let { target ->
                                            if (target === starting && form != null)
                                                starter?.toggle(true)
                                            else compose(target)
                                        }
                                    },
                                    newSession =
                                        if (wide && opened != null && starter != null)
                                            ({ starter.toggle(true) })
                                        else null,
                                    palette =
                                        PaletteActions(
                                            onList = {
                                                place == Place.SESSIONS &&
                                                    pages.isEmpty() &&
                                                    over == null &&
                                                    if (wide) !split.hidden else session == null
                                            },
                                            current = { id ->
                                                shell.machines.value
                                                    ?.find { it.entry.id == id }
                                                    ?.sessions
                                            },
                                            starting = starting?.entry?.id,
                                            start = { starter?.toggle(true) },
                                            addConnection = { show("choose-add") },
                                            settings = { show("settings") },
                                            setting = ::openSetting,
                                            machine = about,
                                            machines = all,
                                        ),
                                    refresh = refreshAll,
                                    openMission = { id, mission, page ->
                                        find(id)?.let {
                                            openMission(it, mission, page)
                                            searched(page)
                                        }
                                    },
                                ),
                                opening = pending != null,
                                numbered = numbered,
                                notice = {
                                    closingLine()
                                    MeetingNotices(all)
                                    for (added in all) key(added.entry.id) {
                                        added.sessions?.let {
                                            CloneNotices(
                                                it,
                                                added.state() as? MachineState.Connected,
                                                Modifier.padding(
                                                    horizontal = 16.dp,
                                                    vertical = 8.dp,
                                                ),
                                                added.name.takeIf { all.size > 1 },
                                            )
                                            NotBrought(
                                                it,
                                                added.state() as? MachineState.Connected,
                                                Modifier.padding(
                                                    horizontal = 16.dp,
                                                    vertical = 8.dp,
                                                ),
                                            )
                                        }
                                        InstallNotice(
                                            added,
                                            dialogs,
                                            { connect(added.entry) },
                                        ) {
                                            show("connection", connection = added.entry.id)
                                        }
                                    }
                                    if (activity != null)
                                        SharedLine((activity.application as WhalesharkApp).sharing)
                                    if (activity != null)
                                        UpdateLine((activity.application as WhalesharkApp).updates)
                                    app?.hub?.let { hub ->
                                        HubLine(hub) { show("settings", "hub-computers") }
                                    }
                                    if (activity != null)
                                        RefusalLine(activity.watch) { event ->
                                            refusal = event
                                            show("notifications")
                                        }
                                },
                            )
                        }
                    }
                    fun beginDraft(machine: String, draft: AutomationDraft) {
                        val forms = sources.find { it.id == machine }?.sessions?.drafts?.automations
                        forms?.set(AutomationKey(machine, null), draft)
                    }
                    fun openForm(machine: String, draft: AutomationDraft? = null) {
                        if (draft != null) beginDraft(machine, draft)
                        editing = "$machine/"
                    }
                    fun makeAutomation(draft: AutomationDraft?) {
                        val forms =
                            sources.firstNotNullOfOrNull { it.sessions }?.drafts?.automations
                        val on =
                            if (draft == null) forms?.fresh?.machine
                            else
                                sources
                                    .find {
                                        it.connected != null &&
                                            it.sessions?.automations?.old == false
                                    }
                                    ?.id
                        if (on != null) openForm(on, draft)
                    }
                    val automationPage: @Composable (String, AutomationPages) -> Unit =
                        { shown, at ->
                            val owner = sources.find { it.id == shown.automationMachine() }
                            if (owner == null)
                                Page(null, at.back) {
                                    Quiet(
                                        LineIcons.calendarClock,
                                        AUTOMATION_REMOVED,
                                        Modifier.weight(1f),
                                    )
                                }
                            else
                                key(owner.sessions, shown) {
                                    AutomationPage(
                                        owner,
                                        shown.automationId(),
                                        all.size > 1,
                                        at.failed,
                                        at.back,
                                        { at.gone(shown) },
                                        { at.form(shown) },
                                        {
                                            beginDraft(owner.id, it)
                                            at.form("${owner.id}/")
                                        },
                                    ) { id ->
                                        machineOf(owner.id)?.let { at.openSession(it, id) }
                                    }
                                }
                        }
                    val automationForm: @Composable (String, AutomationPages) -> Unit =
                        { shown, at ->
                            val key = shown.formKey()
                            val owner = sources.find { it.id == key.machine }
                            val forms = owner?.sessions?.drafts?.automations
                            if (owner == null)
                                Page(null, at.back) {
                                    Quiet(
                                        LineIcons.calendarClock,
                                        AUTOMATION_REMOVED,
                                        Modifier.weight(1f),
                                    )
                                }
                            else
                                key(owner.sessions, shown) {
                                    AutomationForm(
                                        owner,
                                        sources,
                                        key,
                                        FormActions(
                                            back,
                                            discard = {
                                                forms?.drop(key)
                                                at.form(null)
                                            },
                                            recover = { draft ->
                                                forms?.drop(key)
                                                at.page(null)
                                                beginDraft(key.machine, draft)
                                                at.form("${key.machine}/")
                                            },
                                            saved = { id ->
                                                at.page("${key.machine}/$id")
                                                at.form(null)
                                            },
                                            move = { other ->
                                                forms?.move(key, other)
                                                at.form("$other/")
                                            },
                                            ask = { creating = it },
                                        ),
                                    )
                                }
                        }
                    val automatePages =
                        AutomationPages(
                            back.takeIf { !wide },
                            failedRun,
                            {
                                failedRun = false
                                automation = it
                            },
                            { editing = it },
                            { if (automation == it) automation = null },
                        ) { on, id ->
                            openSession(on, id)
                            fromAutomation = true
                        }
                    val projectPages =
                        AutomationPages(
                            ::leaveAutomationPage,
                            failed = false,
                            { inProject = inProject?.copy(page = it) },
                            { keepInProject(inProject?.copy(form = it, behind = false)) },
                            { gone ->
                                if (inProject?.page == gone)
                                    keepInProject(inProject?.copy(page = null))
                            },
                        ) { on, id ->
                            val shown = inProject?.mission?.substringAfterLast('/')
                            openFrom(shown?.let(OpenedOn::Automation), on, id)
                        }
                    val automations: @Composable (Frame, (@Composable () -> Unit)?) -> Unit =
                        { itsFrame, side ->
                            val shown = automation
                            val list: @Composable () -> Unit = {
                                AutomationsScreen(
                                    itsFrame,
                                    sources,
                                    shown.takeIf { itsFrame.wide },
                                    refreshAll,
                                    { connection, id ->
                                        leaveForm()
                                        failedRun = false
                                        automation = "$connection/$id"
                                    },
                                    { key ->
                                        leaveForm()
                                        automation = null
                                        editing = "${key.machine}/${key.id}"
                                    },
                                    ::makeAutomation,
                                    { connection, id ->
                                        machineOf(connection)?.let { openSession(it, id) }
                                    },
                                ) {
                                    creating = it
                                }
                            }
                            val pane = editing
                            Panes(
                                itsFrame.listWidth,
                                list,
                                side
                                    ?: pane
                                        ?.takeIf { itsFrame.wide }
                                        ?.let { ({ automationForm(it, automatePages) }) }
                                    ?: shown
                                        ?.takeIf { itsFrame.wide }
                                        ?.let { ({ automationPage(it, automatePages) }) },
                            ) {
                                Page(null, null) {
                                    Quiet(
                                        LineIcons.calendarClock,
                                        "Choose an automation",
                                        Modifier.fillMaxHeight(),
                                    )
                                }
                            }
                        }
                    val ownProject =
                        if (place == Place.MISSIONS) missions.waiting else ledFrom ?: ofProject
                    val leftProject = place == Place.MISSIONS && missions.waiting == null
                    val overviews = rememberOverviewStates()
                    var lastProject by rememberSaveable { mutableStateOf<String?>(null) }
                    LaunchedEffect(ownProject, leftProject) {
                        if (ownProject == lastProject || ownProject == null && !leftProject)
                            return@LaunchedEffect
                        lastProject?.let { left ->
                            overviews.removeState(left)
                            sourceOf(sources, left)
                                ?.sessions
                                ?.missions
                                ?.desk(left.substringAfterLast('/'))
                                ?.leave()
                        }
                        lastProject = ownProject
                        chatPlace = null
                    }
                    val missionDraft =
                        retain(missions.makes) {
                            MissionDraft(originalComputer = sources.find { it.takesMissions }?.id)
                        }
                    RetainedEffect(missionDraft) { onRetire { missionDraft.files.stop() } }
                    val missionActions =
                        MissionActions(
                            missionList,
                            missionDraft,
                            refreshAll,
                            back,
                            {
                                missions.make()
                                if (wide) {
                                    over = null
                                    session = null
                                    go(Place.MISSIONS)
                                }
                            },
                            { on, id ->
                                machineOf(on)?.let {
                                    leaveProjectAutomation()
                                    it.sessions?.place = null
                                    openMission(it, id)
                                }
                            },
                            { on, id -> machineOf(on)?.let { openSession(it, id) } },
                            overviews,
                            shownInProject()?.routes.orEmpty(),
                            { project, id ->
                                val on = project.substringBeforeLast('/')
                                inProject = ProjectAutomation(project, "$on/$id", null)
                            },
                        ) { route ->
                            overviews.SaveableStateProvider(route) {
                                if (route.startsWith(PAGE_IN_PROJECT))
                                    automationPage(
                                        route.removePrefix(PAGE_IN_PROJECT),
                                        projectPages,
                                    )
                                else
                                    automationForm(
                                        route.removePrefix(FORM_IN_PROJECT),
                                        projectPages,
                                    )
                            }
                        }
                    var lastPages by rememberSaveable { mutableStateOf(emptyList<String>()) }
                    val projectRoutes = inProject?.routes.orEmpty()
                    LaunchedEffect(projectRoutes) {
                        for (left in lastPages - projectRoutes.toSet()) overviews.removeState(left)
                        lastPages = projectRoutes
                    }
                    val latestMissions = rememberUpdatedState(missionActions)
                    fun projectAt() =
                        if (place == Place.MISSIONS)
                            missions.waiting?.let {
                                ProjectAt(
                                    it.substringBeforeLast('/'),
                                    null,
                                    it.substringAfterLast('/'),
                                )
                            }
                        else
                            selected?.let { on ->
                                session?.let { ProjectAt(on, it, null) }
                            }
                    OpenWhenStarted(
                        missions,
                        sources,
                        place == Place.MISSIONS,
                        pages.isEmpty(),
                    ) { on, id, page ->
                        val shown = shownInProject()
                        machineOf(on)?.let {
                            val open = shown != null || fitsOverview && missions.showsOverview
                            openMission(it, id, page ?: OVERVIEW.takeIf { open })
                            inProject = shown?.copy(behind = false)
                        }
                    }
                    for (one in all) key(one.entry.id) {
                        one.sessions?.let {
                            OpenMovedIn(it.projectMoves) { session ->
                                openSession(one, session)
                                threadFrom = ThreadFrom.OVERVIEW
                            }
                        }
                    }
                    creating?.let { start ->
                        CreateWithAgent(start, sources, { creating = null }) { id ->
                            start.form?.let { left ->
                                sources
                                    .find { it.id == left.machine }
                                    ?.sessions
                                    ?.drafts
                                    ?.automations
                                    ?.drop(left)
                                if (editing?.formKey() == left) editing = null
                                inProject = null
                            }
                            all.find { it.entry.id == id }?.let(::compose)
                        }
                    }
                    val inSettings = pages.firstOrNull() == SETTINGS_LIST
                    val settingsList: @Composable () -> Unit = {
                        SettingsScreen(
                            pages.getOrNull(1),
                            about,
                            all,
                            activity?.notifications?.allowed,
                            { pages = emptyList() },
                            ::openSetting,
                        )
                    }
                    val starts = place == Place.MISSIONS && missions.starts
                    val listOutside = wide && (place == Place.SESSIONS || starts || inSettings)
                    val withDevice =
                        deviceBeside && place == Place.SESSIONS && pages.isEmpty() && opened != null
                    val listCovered = withDevice && maxWidth < listAndDevice
                    val overviewCovers =
                        withOverview != null && listBesideOverview(maxWidth).covered
                    val sessionList = listOutside && !inSettings && !listCovered && !overviewCovers
                    val listToggle: @Composable () -> Unit = {
                        val listGone = split.hidden || listCovered || overviewCovers
                        RoundAction(
                            if (listGone) LineIcons.panelLeftOpen else LineIcons.panelLeftClose,
                            if (listGone) "Show session list" else "Hide session list",
                            "toggle-session-list",
                        ) {
                            if (overviewCovers) {
                                closeOverview()
                                split.hidden = false
                            } else if (listCovered) {
                                over = null
                                split.hidden = false
                            } else split.hidden = !split.hidden
                        }
                    }
                    val beside = wide && !listOutside
                    val tabs = rememberSaveableStateHolder()
                    val stack: List<String> =
                        listOfNotNull(
                            "home",
                            archived?.let { "archive/${it.entry.id}" },
                            opened?.takeIf { wide || !composing }?.let { "session/$selected/$it" },
                            TERMINAL.takeIf { over == TERMINAL_BROWSER },
                            over.takeIf { !deviceBeside && !(it == OVERVIEW && fitsOverview) },
                        ) +
                            inProject
                                ?.takeIf { over == OVERVIEW && !it.behind && !fitsOverview }
                                ?.routes
                                .orEmpty() +
                            listOfNotNull(
                                "$place".takeIf { place != Place.SESSIONS },
                                automation
                                    ?.takeIf { !wide && place == Place.AUTOMATIONS }
                                    ?.let { "$IN_AUTOMATIONS$it" },
                                editing
                                    ?.takeIf { !wide && place == Place.AUTOMATIONS }
                                    ?.let { "$IN_FORM$it" },
                            ) +
                            (if (place == Place.MISSIONS)
                                missions.routes(wide).let {
                                    if (it.isEmpty()) it else it + missionActions.automations
                                }
                            else emptyList()) +
                            if (beside) emptyList()
                            else
                                pages.mapIndexed { index, it ->
                                    if (inSettings && index > 0) "$IN_SETTINGS$it" else "page/$it"
                                }
                    val latestStack = rememberUpdatedState(stack)
                    val motion = remember { PageMotion() }
                    val fullScreenSessions = LocalPhoneSettings.current.fullScreenSessions
                    fun hasBar(route: String) =
                        !wide &&
                            showsPlaces(route, fullScreenSessions) &&
                            !(route == DEVICE && source?.devices?.isTakenBy(session) == true) &&
                            !gettingStarted &&
                            !(all.size == 1 && pages.firstOrNull()?.startsWith(READY) == true) &&
                            !(all.isEmpty() &&
                                route in setOf("page/add", "page/scan", "page/choose-add"))
                    fun barShare(route: String) =
                        when {
                            route == "home" || route.startsWith("archive/") -> 1f - expansion
                            route.startsWith("session/") ->
                                1f - (sessions?.composer?.expansion?.value ?: 0f)
                            else -> 1f
                        }
                    @Composable
                    fun groundOf(route: String) =
                        if (gettingStarted && !wide && route == "home")
                            MaterialTheme.colorScheme.surfaceBright
                        else MaterialTheme.colorScheme.surfaceDim
                    var barHeight by remember { mutableStateOf(0.dp) }
                    val density = LocalDensity.current
                    fun pageKey(scene: Scene<String>) = scene.entries.last().contentKey
                    fun move(from: Scene<String>, to: Scene<String>, forward: Boolean) =
                        motion.start(pageKey(from), pageKey(to), forward, wide)
                    val pageOf: @Composable (String) -> Unit = { route ->
                        val subjected = if (route in connectionPages) chosen else about
                        if (route == "settings")
                            if (wide)
                                Page(null, null) {
                                    Quiet(
                                        LineIcons.settings,
                                        "Choose a setting.",
                                        Modifier.weight(1f),
                                    )
                                }
                            else settingsList()
                        else
                            SettingsPage(
                                ::openSession,
                                route,
                                shell,
                                all,
                                subjected,
                                dialogs,
                                back.takeIf { !wide || !inSettings || pages.size > 2 },
                                back,
                                { subject = it },
                                connect,
                                { identified = it },
                                { pages = pages + it },
                                {
                                    subject = it
                                    pages = pages.dropLast(1) + "connection"
                                },
                                { pages = pages.dropLast(1) },
                                { leaveConnections ->
                                    ConnectionsPage(
                                        sources,
                                        all,
                                        dialogs,
                                        leaveConnections,
                                        ConnectionActions(
                                            {
                                                subject = it
                                                pages = pages + "connection"
                                            },
                                            { pages = pages + "choose-add" },
                                        ) { id ->
                                            all.find { it.entry.id == id }
                                                ?.let { connect(it.entry) }
                                        },
                                        app?.others,
                                        shell,
                                        { pages = pages + "key" },
                                    ) {
                                        pages = pages + "$ADD_LISTED${it.id}"
                                    }
                                },
                                app?.hub,
                                {
                                    NotificationScreen(
                                        checkNotNull(activity),
                                        refusal,
                                        back.takeIf { !wide || !inSettings },
                                    )
                                },
                                {
                                    DiagnosticsPage(
                                        all,
                                        back.takeIf { !wide || !inSettings || pages.size > 2 },
                                        ::compose,
                                        ::openSession,
                                    ) {
                                        pages = pages + WHY_CLOSED
                                    }
                                },
                                { id ->
                                    all.find { it.entry.id == id }
                                        ?.let { added ->
                                            ComputerReady(
                                                added,
                                                all,
                                                activity?.let { startNotices(it) },
                                                {
                                                    subject = id
                                                    pages = pages + it
                                                },
                                            ) {
                                                pages = pages.dropLast(1)
                                            }
                                        }
                                },
                            )
                    }
                    SideSheet(
                        sheet,
                        wide,
                        {
                            SideMenu(
                                sources,
                                all,
                                SideMenuActions(
                                    {
                                        sheet.open = false
                                        show(it)
                                    },
                                    {
                                        sheet.open = false
                                        openArchive()
                                    },
                                    {
                                        sheet.open = false
                                        show("choose-add")
                                    },
                                ),
                            )
                        },
                    ) {
                        Column(
                            Modifier.fillMaxSize()
                                .background(groundOf(stack.last()))
                                .windowInsetsPadding(
                                    WindowInsets.safeDrawing.only(
                                        WindowInsetsSides.Top + WindowInsetsSides.Horizontal
                                    )
                                )
                        ) {
                            for (choice in all) choice.sessions?.watching?.let { WatchFailure(it) }
                            message?.let { text ->
                                Row(
                                    Modifier.padding(start = 16.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text,
                                        Modifier.weight(1f),
                                        color = MaterialTheme.colorScheme.error,
                                    )
                                    IconAction(LineIcons.x, "Dismiss", "dismiss") {
                                        shell.message.value = null
                                    }
                                }
                            }
                            app?.let {
                                ReadAloudBar(it.readAloud) { read ->
                                    it.watch.tap(
                                        Opening(NoticeDestination(read.machine, read.session))
                                    )
                                }
                            }
                            Box(Modifier.weight(1f)) {
                                Row(Modifier.fillMaxSize()) {
                                    if (wide) PlaceRail(frame)
                                    if (sessionList && split.mounted)
                                        Box(
                                            Modifier.sessionListPane(split)
                                                .opens(sheet) { split.hidden = true }
                                                .readInOrder(1, besideOverview != null)
                                        ) {
                                            CompositionLocalProvider(
                                                LocalFloatingPlace provides floating
                                            ) {
                                                ListGround {
                                                    val listed =
                                                        if (starts) ownProject
                                                        else ofProject ?: ledFrom
                                                    if (listed == null) home(frame)
                                                    else
                                                        MissionsScreen(
                                                            frameAt(Place.MISSIONS),
                                                            sources,
                                                            listed,
                                                            missionList,
                                                            missionActions.refresh,
                                                            { row ->
                                                                missionActions.open(
                                                                    row.connection,
                                                                    row.id,
                                                                )
                                                            },
                                                            missionActions.create,
                                                        )
                                                }
                                            }
                                        }
                                    else if (wide && inSettings)
                                        ListGround(Modifier.width(half)) { settingsList() }
                                    CompositionLocalProvider(
                                        LocalGround provides
                                            if (wide) Ground.CARD else Ground.SHEET,
                                        LocalPageMotion provides motion,
                                        LocalAfterSend provides
                                            if (opened == null || currentMachine == null) null
                                            else {
                                                {
                                                    if (
                                                        bare() &&
                                                            pending == null &&
                                                            selected == currentMachine.entry.id &&
                                                            session == opened
                                                    )
                                                        shell.openAfterSend(
                                                            currentMachine,
                                                            opened,
                                                            sources.pinOrder(
                                                                reading.sessionPinOrder
                                                            ),
                                                            ::openSession,
                                                        )
                                                }
                                            },
                                        LocalFloatingPlace provides floating,
                                        LocalOverviewSwitch provides
                                            if (!fitsOverview || ofMission == null) null
                                            else
                                                OverviewSwitch(
                                                    overviewFocus.button,
                                                    if (besideOverview == null) null
                                                    else ::closeOverview,
                                                ),
                                    ) {
                                        NavDisplay(
                                            backStack = stack,
                                            onBack = back,
                                            modifier =
                                                Modifier.weight(1f)
                                                    .clipToBounds()
                                                    .then(
                                                        if (sessionList)
                                                            Modifier.listEdgeSwipe(split)
                                                        else Modifier
                                                    )
                                                    .onAnyPress(pressed)
                                                    .takesFocus(overviewFocus)
                                                    .readInOrder(2, besideOverview != null),
                                            transitionSpec = {
                                                move(initialState, targetState, true)
                                            },
                                            popTransitionSpec = {
                                                move(initialState, targetState, false)
                                            },
                                            predictivePopTransitionSpec = { edge ->
                                                motion.follow(
                                                    pageKey(initialState),
                                                    pageKey(targetState),
                                                    edge == NavigationEvent.EDGE_RIGHT,
                                                )
                                            },
                                        ) { route ->
                                            tabs.shellEntry(route) {
                                                val base = latestFrame.value
                                                val routeFrame =
                                                    Frame(
                                                        placeOfRoute(route, base.place),
                                                        base.listWidth,
                                                        base.sheet,
                                                        base.attention,
                                                        run = base.run,
                                                        waiting = base.waiting,
                                                        go = base.go,
                                                    )
                                                val currentStack = latestStack.value
                                                val inset = barHeight * barShare(route)
                                                Box(
                                                    Modifier.fillMaxSize()
                                                        .background(groundOf(route))
                                                        .then(
                                                            if (hasBar(route))
                                                                Modifier.padding(bottom = inset)
                                                                    .consumeWindowInsets(
                                                                        PaddingValues(
                                                                            bottom = inset
                                                                        )
                                                                    )
                                                            else Modifier
                                                        )
                                                ) {
                                                    if (route.startsWith("session/"))
                                                        BackHandler(latestAhead.value) { back() }
                                                    val current = machine
                                                    val currentStarter = latestStarter.value
                                                    val toggle = listToggle.takeIf { wide }
                                                    val subjected = about
                                                    val conversation =
                                                        if (route.startsWith("session/"))
                                                            remember(route) { opened }
                                                        else opened
                                                    if (
                                                        route.startsWith("session/") &&
                                                            conversation != null
                                                    )
                                                        DisposableEffect(route) {
                                                            sessionPages += conversation
                                                            onDispose {
                                                                sessionPages -= conversation
                                                            }
                                                        }
                                                    val side: (@Composable () -> Unit)? =
                                                        if (beside)
                                                            pages.lastOrNull()?.let { next ->
                                                                { pageOf(next) }
                                                            }
                                                        else null
                                                    val replacement =
                                                        replacementSession(
                                                            route,
                                                            currentStack,
                                                            current?.entry?.id,
                                                            session,
                                                            wide,
                                                        )
                                                    val startingProject =
                                                        route.takeIf {
                                                            it.startsWith(PROJECT_STARTING)
                                                        }
                                                            ?: currentStack.last().takeIf {
                                                                wide &&
                                                                    route == "${Place.MISSIONS}" &&
                                                                    it.startsWith(PROJECT_STARTING)
                                                            }
                                                    val opening: (@Composable () -> Unit)? =
                                                        when {
                                                            replacement != null &&
                                                                current != null -> {
                                                                {
                                                                    OpeningSession(
                                                                        current,
                                                                        replacement,
                                                                        !wide,
                                                                        current.name.takeIf {
                                                                            all.size > 1
                                                                        },
                                                                        toggle,
                                                                    )
                                                                }
                                                            }
                                                            startingProject != null -> {
                                                                {
                                                                    StartingProject(
                                                                        startingProject,
                                                                        missions,
                                                                        latestSources.value,
                                                                        back.takeIf { !wide },
                                                                        toggle,
                                                                    )
                                                                }
                                                            }
                                                            else -> null
                                                        }
                                                    when {
                                                        route == "${Place.MISSIONS}" -> {
                                                            Box(
                                                                if (opening == null) Modifier
                                                                else Modifier.unplaced()
                                                            ) {
                                                                MissionsPlace(
                                                                    routeFrame,
                                                                    missions,
                                                                    latestSources.value,
                                                                    latestMissions.value,
                                                                    side,
                                                                )
                                                            }
                                                            opening?.invoke()
                                                        }
                                                        opening != null -> opening()
                                                        route == "home" ||
                                                            route.startsWith("archive/") ->
                                                            if (
                                                                wide &&
                                                                    currentStarter != null &&
                                                                    !homeView.selection.selecting &&
                                                                    pending == null
                                                            )
                                                                StartPane(
                                                                    currentStarter,
                                                                    nextRequest?.action,
                                                                    toggle,
                                                                )
                                                            else if (wide)
                                                                HomeHint(
                                                                    everyMachine.isEmpty(),
                                                                    nextRequest?.action?.takeIf {
                                                                        session == null
                                                                    },
                                                                    toggle,
                                                                )
                                                            else home(routeFrame)
                                                        route.startsWith("page/") ->
                                                            pageOf(route.removePrefix("page/"))
                                                        route.startsWith(IN_SETTINGS) ->
                                                            pageOf(route.removePrefix(IN_SETTINGS))
                                                        route == "${Place.USAGE}" -> {
                                                            val sources =
                                                                remember(everyMachine) {
                                                                    everyMachine.mapNotNull { m ->
                                                                        m.sessions?.let {
                                                                            UsageSource(
                                                                                m.entry.id,
                                                                                m.name,
                                                                                it,
                                                                            )
                                                                        }
                                                                    }
                                                                }
                                                            if (side == null)
                                                                UsageScreen(
                                                                    routeFrame,
                                                                    usage,
                                                                    sources,
                                                                )
                                                            else
                                                                Panes(
                                                                    routeFrame.listWidth,
                                                                    {
                                                                        UsageScreen(
                                                                            routeFrame,
                                                                            usage,
                                                                            sources,
                                                                        )
                                                                    },
                                                                    side,
                                                                )
                                                        }
                                                        route == "${Place.AUTOMATIONS}" ->
                                                            automations(routeFrame, side)
                                                        route.startsWith(IN_FORM) ->
                                                            automationForm(
                                                                remember(route) {
                                                                    route.removePrefix(IN_FORM)
                                                                },
                                                                automatePages,
                                                            )
                                                        route.startsWith(IN_AUTOMATIONS) ->
                                                            automationPage(
                                                                remember(route) {
                                                                    route.removePrefix(
                                                                        IN_AUTOMATIONS
                                                                    )
                                                                },
                                                                automatePages,
                                                            )
                                                        route == OVERVIEW ->
                                                            ShownProject(
                                                                route,
                                                                projectAt().takeIf {
                                                                    route in currentStack
                                                                },
                                                                latestSources.value,
                                                                latestMissions.value,
                                                            ) {
                                                                if (it == null) openChat()
                                                                else over = it
                                                            }
                                                        isMissionRoute(route) ->
                                                            MissionRoute(
                                                                route,
                                                                wide,
                                                                missions,
                                                                latestSources.value,
                                                                latestMissions.value,
                                                            )
                                                        route == "${Place.BOTS}" ->
                                                            BotsPage(
                                                                routeFrame,
                                                                side,
                                                            )
                                                        route == "${Place.FORGE}" ->
                                                            key(forgeOverview) {
                                                                ForgeScreen(
                                                                    routeFrame,
                                                                    all,
                                                                    subjected,
                                                                    forgeOverview,
                                                                    { on ->
                                                                        on.sessions?.projects?.add()
                                                                        show(
                                                                            "projects",
                                                                            connection =
                                                                                on.entry.id,
                                                                        )
                                                                    },
                                                                    {
                                                                        pages = emptyList()
                                                                        if (
                                                                            it.entry.id !=
                                                                                subjected?.entry?.id
                                                                        ) {
                                                                            subjected
                                                                                ?.sessions
                                                                                ?.forge
                                                                                ?.close()
                                                                            subject = it.entry.id
                                                                        }
                                                                    },
                                                                    back,
                                                                    {
                                                                        place == Place.FORGE &&
                                                                            subjected != null &&
                                                                            shell.machines.value
                                                                                .orEmpty()
                                                                                .any {
                                                                                    it.sessions ===
                                                                                        subjected
                                                                                            .sessions
                                                                                } &&
                                                                            about?.entry?.id ==
                                                                                subjected.entry.id
                                                                    },
                                                                    {
                                                                        subjected?.let {
                                                                            compose(it)
                                                                        }
                                                                    },
                                                                    { id ->
                                                                        subjected?.let {
                                                                            openSession(it, id)
                                                                        }
                                                                    },
                                                                    subjected
                                                                        ?.sessions
                                                                        ?.links
                                                                        ?.visiting == true,
                                                                    side,
                                                                )
                                                            }
                                                        current?.sessions == null ->
                                                            if (
                                                                current != null &&
                                                                    conversation != null
                                                            )
                                                                ConversationPane(
                                                                    current,
                                                                    conversation,
                                                                    back.takeIf { !wide },
                                                                    nextRequest,
                                                                    toggle,
                                                                    all.size > 1,
                                                                    { openBeside(current, it) },
                                                                ) {
                                                                    openPage(it)
                                                                }
                                                        else ->
                                                            key(
                                                                current.entry.id,
                                                                current.sessions.made,
                                                            ) {
                                                                when {
                                                                    route == STARTING ->
                                                                        StartingPane(
                                                                            current,
                                                                            current.sessions,
                                                                            back,
                                                                        )
                                                                    route == FILES ->
                                                                        if (opened != null)
                                                                            FilesRoute(
                                                                                current,
                                                                                current.sessions,
                                                                                opened,
                                                                                over == route &&
                                                                                    place ==
                                                                                        Place
                                                                                            .SESSIONS,
                                                                                ::closeFiles,
                                                                            )
                                                                    isPdfUpload(route) ->
                                                                        PdfUploadPage(
                                                                            route,
                                                                            current.sessions,
                                                                            ::closeFiles,
                                                                        )
                                                                    isThreadFile(route) ->
                                                                        if (opened != null)
                                                                            ThreadFileRoute(
                                                                                route,
                                                                                current,
                                                                                opened,
                                                                                over == route &&
                                                                                    place ==
                                                                                        Place
                                                                                            .SESSIONS,
                                                                                {
                                                                                    openSession(
                                                                                        current,
                                                                                        it,
                                                                                    )
                                                                                },
                                                                                ::closeFiles,
                                                                            )
                                                                    route == TERMINAL ->
                                                                        if (opened != null)
                                                                            TerminalRoute(
                                                                                current,
                                                                                current.sessions,
                                                                                opened,
                                                                                over == route &&
                                                                                    place ==
                                                                                        Place
                                                                                            .SESSIONS,
                                                                                {
                                                                                    over =
                                                                                        TERMINAL_BROWSER
                                                                                },
                                                                                back,
                                                                            )
                                                                    route == BROWSER ||
                                                                        route == TERMINAL_BROWSER ->
                                                                        if (opened != null)
                                                                            BrowserRoute(
                                                                                current.sessions,
                                                                                opened,
                                                                                over == route &&
                                                                                    place ==
                                                                                        Place
                                                                                            .SESSIONS,
                                                                                back,
                                                                                { over = null },
                                                                            )
                                                                    route == DEVICE ->
                                                                        if (opened != null)
                                                                            DeviceRoute(
                                                                                current,
                                                                                current.sessions,
                                                                                opened,
                                                                                over == route &&
                                                                                    place ==
                                                                                        Place
                                                                                            .SESSIONS,
                                                                                beside = false,
                                                                                back,
                                                                            )
                                                                    conversation != null ->
                                                                        ConversationPane(
                                                                            current,
                                                                            conversation,
                                                                            back.takeIf { !wide },
                                                                            nextRequest,
                                                                            toggle,
                                                                            all.size > 1,
                                                                            {
                                                                                openBeside(
                                                                                    current,
                                                                                    it,
                                                                                )
                                                                            },
                                                                        ) {
                                                                            openPage(it)
                                                                        }
                                                                }
                                                            }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    val projectSource = sources.find {
                                        it.id == besideOverview?.connection
                                    }
                                    if (besideOverview != null && projectSource != null)
                                        OverviewSide(Modifier.onAnyPress(pressed), floating) {
                                            OverviewOf(
                                                besideOverview,
                                                projectSource,
                                                inProject
                                                    ?.takeIf { it.mission == besideOverview.key }
                                                    ?.routes
                                                    ?.lastOrNull(),
                                                OverviewPane(besideOverview.session) {
                                                    val inChat = opened == besideOverview.chat
                                                    closeOverview()
                                                    overviewFocus.leave(inChat)
                                                },
                                                missionActions,
                                            ) {
                                                if (it == null) openChat() else over = it
                                            }
                                        }
                                    val current = machine
                                    if (withDevice && current != null && sessions != null)
                                        Box(
                                            Modifier.width(
                                                (this@BoxWithConstraints.maxWidth -
                                                    if (sessionList) split.offset()
                                                    else railWidth) * DEVICE_SHARE
                                            )
                                        ) {
                                            CompositionLocalProvider(
                                                LocalGround provides Ground.CARD
                                            ) {
                                                key(sessions, opened) {
                                                    DeviceRoute(
                                                        current,
                                                        sessions,
                                                        opened,
                                                        active = true,
                                                        beside = true,
                                                    ) {
                                                        over = null
                                                    }
                                                }
                                            }
                                        }
                                }
                                if (sessionList && split.mounted) SessionGrip(split)
                                val barShown = hasBar(stack.last())
                                val share = barShare(stack.last())
                                val barAlpha =
                                    animateFloatAsState(
                                        if (barShown) 1f else 0f,
                                        tween(if (barShown) BAR_IN else BAR_OUT),
                                    )
                                val barDrawn by remember { derivedStateOf { barAlpha.value > 0f } }
                                if (share > 0f && (barShown || barDrawn && !wide))
                                    PlaceBar(
                                        frame,
                                        Modifier.align(Alignment.BottomCenter)
                                            .graphicsLayer {
                                                alpha = barAlpha.value * share
                                                translationY = size.height * (1f - share)
                                            }
                                            .then(
                                                if (stack.last() in tabRoots) Modifier.opens(sheet)
                                                else Modifier
                                            )
                                            .then(
                                                if (barShown) Modifier
                                                else Modifier.clearAndSetSemantics {}
                                            )
                                            .onSizeChanged {
                                                barHeight = with(density) { it.height.toDp() }
                                            },
                                    )
                                FloatingLines(floating, if (barShown) barHeight * share else 0.dp) {
                                    UndoLines(all.mapNotNull { it.sessions }, homeView)
                                }
                            }
                        }
                    }
                }
            if (all != null) dialogs.Show(shell, all)
            val conversation = session
            if (currentMachine != null && conversation != null && bare())
                SessionLinks(currentMachine, conversation) { openLink(currentMachine, it) }
            if (settingsPlace.mission != null && all != null)
                MissionSettingsSheet(
                    settingsPlace,
                    all.map { key(it.entry.id) { it.source() } },
                )
            all?.find { it.entry.id == identified }?.let { IdentitySheet(it) { identified = null } }
            for (machine in all.orEmpty()) key(machine.entry.id) {
                machine.sessions?.let {
                    GitHubSignInDialog(it.gitHub, machine.name)
                    McpKeySheet(it)
                    McpSignInDialog(it)
                }
                machine.sessions?.pictures?.let { store ->
                    store.viewing?.let { key(it) { PictureViewer(store, it) } }
                }
            }
            PromptDialogs(shell.prompts, shell::expected) { computer ->
                val saved = shell.connectionTo(computer.id)
                if (saved == null) {
                    shell.reviewing = computer
                    show("settings", "connections", "$ADD_LISTED${computer.id}")
                } else show("settings", "connections", "connection", "edit", connection = saved)
            }
            val asked by shell.prompts.pending.collectAsState()
            if (asked.isEmpty()) app?.others?.let { AccessDialog(it.answering) }
        }
    }
}

@Composable
private fun StartPane(starter: Starter, next: HeaderAction?, toggle: (@Composable () -> Unit)?) {
    Page(
        "New session",
        null,
        actions = listOfNotNull(next),
        leading = toggle,
        bottom = starter.open,
    ) {}
}

@Composable
private fun HomeHint(empty: Boolean, next: HeaderAction?, toggle: (@Composable () -> Unit)?) {
    Page(null, null, leading = toggle) {
        Column(
            Modifier.fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 12.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Quiet(
                LineIcons.messagesSquare,
                if (empty) "Your sessions appear here once a connection works."
                else "Choose a session to read it here.",
            )
            if (next != null) key(next.key) { next.button(CircleShape) }
        }
    }
}

@Composable
private fun SettingsPage(
    openSession: (Machine, String) -> Unit,
    page: String,
    shell: Shell,
    machines: List<Machine>,
    machine: Machine?,
    dialogs: ServerDialogs,
    back: (() -> Unit)?,
    leave: () -> Unit,
    pick: (String) -> Unit,
    connect: (MachineEntry) -> Unit,
    identify: (String) -> Unit,
    open: (String) -> Unit,
    show: (String) -> Unit,
    edited: () -> Unit,
    connections: @Composable (back: (() -> Unit)?) -> Unit,
    hub: HubOwner?,
    notifications: @Composable () -> Unit,
    diagnostics: @Composable () -> Unit,
    ready: @Composable (String) -> Unit,
) {
    when (page) {
        "notifications" -> notifications()
        "diagnostics" -> diagnostics()
        "connections" -> connections(back)
        "hub",
        "hub-notices",
        "hub-computers",
        "hub-guests",
        "hub-tailscale",
        "hub-privacy" ->
            hub?.let { owner ->
                HubPage(owner, page, machines, back, open, { connect(it.entry) }) {
                    pick(it.entry.id)
                    open("mcp")
                }
            }
        "key" -> PhoneKeyScreen(shell.keys, back)
        "appearance" -> AppearancePage(back)
        "new-sessions" -> NewSessionsPage(machine, machines, pick, back)
        "worktrees" -> WorktreesPage(machine, machines, pick, back)
        "commits" -> GitTextPage(machine, machines, pick, back)
        "mcp" -> McpPage(machine, machines, pick, back, open)
        "projects" -> if (machine != null) ProjectsScreen(machine, machines, pick, back, leave)
        "about" -> AboutPage(machines, back, open)
        NOTES -> WhatsNewPage(leave)
        REPORT -> ReportPage(machines, leave)
        WHY_CLOSED -> ClosingPage(leave, open)
        LICENCES -> LicencesPage(leave, open)
        "lock" -> AppLockScreen(back)
        "storage" -> StoragePage(shell, machines, back)
        "speech" -> SpeechPage(machine, machines, back, open)
        "dictation" -> DictationPage(machine, machines, back)
        "word-list" -> WordListPage(machine, machines, back)
        "conversation" -> VoiceConversationPage(back)
        "read-aloud" -> ReadAloudPage(machines, back)
        "choose-add" -> AddConnection(back, open)
        "add",
        "scan" ->
            MachineForm(
                shell,
                machines,
                null,
                back,
                { show(it.id) },
                scan = page == "scan",
                onEdited = edited,
            )
        else ->
            if (page.startsWith(READY)) ready(page.removePrefix(READY))
            else if (page.startsWith(LICENCE)) LicencePage(page.removePrefix(LICENCE), leave)
            else if (page.startsWith(ADD_LISTED))
                ListedForm(page.removePrefix(ADD_LISTED), shell, machines, back) { show(it.id) }
            else if (page.substringBefore('/') == "agents" && machines.isNotEmpty())
                AgentsScreen(machines, back, page.substringAfter('/', "").ifEmpty { null })
            else if (machine != null)
                key(machine.entry.id) {
                    when (page.substringBefore('/')) {
                        "connection" ->
                            ConnectionPage(
                                { openSession(machine, it) },
                                machine,
                                dialogs,
                                back,
                                { connect(machine.entry) },
                                { identify(machine.entry.id) },
                                open,
                                shell.keys,
                            )
                        "edit" ->
                            MachineForm(
                                shell,
                                machines,
                                machine,
                                back,
                                { show(it.id) },
                                onEdited = edited,
                            )
                        "server" -> ServerScreen(machine, dialogs, back)
                        MCP_ADD -> McpFormPage(machine, machines, null, back, leave)
                        MCP_IMPORT -> McpImportPage(machine, machines, back, leave, open)
                        MCP_EDIT ->
                            McpFormPage(machine, machines, page.substringAfter('/'), back, leave)
                        MCP_SERVER ->
                            McpServerPage(
                                machine,
                                machines,
                                page.substringAfter('/'),
                                back,
                                leave,
                                open,
                            )
                        MCP_HUB ->
                            McpOnHubPage(machine, machines, page.substringAfter('/'), back) {
                                leave()
                                pick(it.entry.id)
                                open("$MCP_SERVER/${page.substringAfter('/')}")
                            }
                        MCP_TO_HUB ->
                            McpToHubPage(machine, machines, page.substringAfter('/'), back, leave)
                        "help" ->
                            ConnectionHelpPage(machine, dialogs, back) { connect(machine.entry) }
                    }
                }
            else if (page == "agents")
                Page("Agents", back) {
                    Quiet(LineIcons.bot, "Add a connection to see its agents.")
                }
    }
}

/** Moves the message box to the connection where a project was just made, with its text. */
@Composable
private fun StartWhereMade(machines: List<Machine>, starting: Machine?, move: (Machine) -> Unit) {
    val current by rememberUpdatedState(starting)
    for (machine in machines) key(machine.entry.id) {
        val form = machine.sessions?.newSession
        LaunchedEffect(form, form?.made) {
            if (form?.made == null) return@LaunchedEffect
            val before = current?.takeIf { it.entry.id != machine.entry.id }
            for (other in machines) if (other !== machine) other.sessions?.newSession?.leaveMade()
            before?.sessions?.newSession?.let {
                if (!it.draft.empty || it.waiting.files.isNotEmpty())
                    form.exchangeText(it, before.name)
            }
            move(machine)
        }
    }
}

/** The connection a new session starts on until the person chooses another. */
@Composable
private fun startingMachine(machines: List<Machine>, only: String?, selected: String?): Machine? {
    val able = machines.mapNotNull { machine ->
        val directory = key(machine.entry.id) { machine.directory() }
        (machine to directory).takeIf {
            directory.entities.values.any { it.data is EntityData.Project } ||
                CLI_CONVERSATIONS in
                    (machine.state() as? MachineState.Connected)?.features.orEmpty()
        }
    }
    fun find(id: String?) = able.find { it.first.entry.id == id }
    val chosen = able.find { (machine) ->
        key(machine.entry.id) { machine.project.collectAsState().value } != null
    }
    return (chosen
            ?: find(only)
            ?: find(selected)
            ?: able.maxByOrNull { (_, directory) ->
                directory.entities.values.maxOfOrNull {
                    (it.data as? EntityData.Session)?.lastActivity ?: 0
                } ?: 0
            })
        ?.first
}

@Composable
internal fun NotificationPermission(activity: MainActivity) {
    val watch = activity.watch
    val request =
        rememberLauncherForActivityResult(remember { RequestPermission() }) {
            activity.refreshNotifications()
        }
    val explain by watch.explain.collectAsState()
    if (!explain) return
    CoverConversation()
    val dismiss = { watch.explain.value = false }
    AlertDialog(
        onDismissRequest = dismiss,
        text = {
            Text(
                "Whaleshark can tell you when a session needs you or finishes, while the app is closed. Allow notifications?"
            )
        },
        confirmButton = {
            Action("Continue", "allow-notifications", look = Look.FILLED) {
                dismiss()
                watch.requested()
                request.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        },
        dismissButton = { Action("Not now", "skip-notifications", onClick = dismiss) },
    )
}
