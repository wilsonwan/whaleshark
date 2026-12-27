package io.github.wilsonwan.whaleshark

import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.connection.MachineState
import io.github.wilsonwan.whaleshark.hub.HubFollowing
import io.github.wilsonwan.whaleshark.hub.HubPicture
import io.github.wilsonwan.whaleshark.hub.JoinProblem
import io.github.wilsonwan.whaleshark.protocol.HubLink
import io.github.wilsonwan.whaleshark.protocol.HubMember
import io.github.wilsonwan.whaleshark.protocol.HubState
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.theme.LineIcons
import kotlinx.coroutines.launch

private const val MINUTE = 60_000L
private const val ANOTHER = "Another computer"
private const val EARLIER = "An earlier hub"

/** A computer that a person can choose as the hub, or why not yet. */
internal class HubCandidate(
    val connection: String,
    val computer: String?,
    val name: String,
    val state: HubState?,
    val detail: String,
    val old: Boolean = false,
) {
    val canBe
        get() = computer != null && state != null

    /** Whether it is a good choice, as far as its server can know. */
    val good
        get() = canBe && state?.closed == null && state?.stays == HubState.STAYS_ON
}

/** The computers of this phone, with those first that stay on. */
internal fun hubCandidates(
    machines: List<Machine>,
    states: Map<String, MachineState?>,
    picture: HubPicture,
): List<HubCandidate> =
    machines
        .map { machine ->
            val state = picture.states[machine.serverId]
            val detail =
                when {
                    state != null -> state.asHub()
                    machine.serverId in picture.old -> "Its server is too old"
                    states[machine.entry.id] is MachineState.Connected -> "Looking…"
                    else -> "Not connected"
                }
            HubCandidate(
                machine.entry.id,
                machine.serverId,
                machine.name,
                state,
                detail,
                old = state == null && machine.serverId in picture.old,
            )
        }
        .sortedByDescending { it.good }

private fun HubState.asHub(): String =
    closed?.let { "Works only for its own notices. $it" }
        ?: when (stays) {
            HubState.STAYS_ON -> "Stays on"
            HubState.SLEEPS ->
                "Likely to sleep or be turned off. Notices then wait until it is on again."
            else -> "Works while it is on"
        }

/** How a computer stands with the hub, in the words of the page. */
internal class HubPlace(
    val computer: NamedComputer,
    val text: String,
    val problem: JoinProblem? = null,
    val retry: Boolean = false,
    val member: Boolean = false,
    val old: Boolean = false,
)

/** Every computer of the person that is not the [hub] itself and was not removed from it. */
internal fun hubPlaces(
    hub: String,
    known: List<NamedComputer>,
    picture: HubPicture,
    now: Long,
): List<HubPlace> {
    val hubState = picture.states[hub]
    val members = hubState?.members.orEmpty().associateBy { it.computer }
    return hubNames(hub, known, hubState).map {
        place(it, hubState, members[it.computer], picture, now)
    }
}

internal fun hubNames(hub: String, known: List<NamedComputer>, state: HubState?) =
    (state?.members.orEmpty().associate { it.computer to it.name } +
            known.associate { it.computer to it.name })
        .filterKeys { id -> id != hub && state?.removed.orEmpty().none { it.computer == id } }
        .map { (computer, name) -> NamedComputer(computer, name) }
        .sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.name })

private const val WAITING_FOR_HUB =
    "Waiting for the hub. It takes no new connections for a moment, then this goes on by itself."

private fun place(
    computer: NamedComputer,
    hub: HubState?,
    member: HubMember?,
    picture: HubPicture,
    now: Long,
): HubPlace {
    val id = computer.computer
    val state = picture.states[id]
    val link = state?.link?.takeIf { state.hub == hub?.hub }
    val problem = picture.problems[id]
    val isMember = member != null
    return when {
        hub?.members == null -> HubPlace(computer, "Checking")
        id in picture.joining -> HubPlace(computer, "Joining…", member = isMember)
        problem != null ->
            HubPlace(computer, "Could not join", problem, retry = true, member = isMember)
        id in picture.waiting || (link?.state == HubLink.NEW && link.message != null) ->
            HubPlace(computer, WAITING_FOR_HUB, member = isMember)
        id in picture.old ->
            HubPlace(computer, "Its server is too old to join", member = isMember, old = true)
        link != null && link.state != HubLink.NEW && link.state != HubLink.REACHED ->
            HubPlace(
                computer,
                when {
                    member == null -> JOIN
                    member.lastAt == null -> "Member · Cannot reach the hub"
                    else -> member.lastHeard(now, failed = true)
                },
                link.message?.let { JoinProblem(it, link.command) },
                retry = true,
                member = isMember,
            )
        member == null -> HubPlace(computer, JOIN)
        link?.state == HubLink.REACHED && link.key == member.key ||
            id in hub.reach?.computers.orEmpty() ->
            HubPlace(computer, "Member · Reached", member = true)
        else -> HubPlace(computer, member.lastHeard(now), member = true)
    }
}

internal const val JOIN = "Not a member · Connect it and the hub to join"

internal fun HubMember.lastHeard(now: Long, failed: Boolean = false): String {
    val at = lastAt ?: return "Member · Checking"
    if (!failed && now - at < MINUTE) return "Member · Reached"
    return "Member · Not reached now · Last heard ${since(at, now)}"
}

internal fun HubPicture.reportedHub(): String? =
    states.entries.firstOrNull { (id, state) -> state.hub == id && state.members != null }?.key
        ?: states.values.firstNotNullOfOrNull { state ->
            state.hub?.takeIf {
                state.link?.state in listOf(HubLink.REACHED, "failed") && it !in states
            }
        }

@Composable
internal fun HubPage(
    owner: HubOwner,
    page: String,
    machines: List<Machine>,
    back: (() -> Unit)?,
    open: (String) -> Unit,
    connect: (Machine) -> Unit,
    showMcp: (Machine) -> Unit,
) {
    val chosen by owner.choice.state.collectAsState()
    val picture by owner.computers.picture.collectAsState()
    val left by owner.choice.left.collectAsState()
    val shared = LocalSharers.current.settings
    val sharing by shared.sharing.collectAsState()
    val listed by shared.computers.entries.collectAsState()
    val scope = rememberCoroutineScope()
    var changing by rememberSaveable { mutableStateOf(false) }
    var turningOff by rememberSaveable { mutableStateOf(false) }
    var replacing by rememberSaveable { mutableStateOf<Pair<String, String>?>(null) }
    val switches = remember(owner) { DeviceSwitches(owner) }
    val hub = chosen.computer ?: picture.reportedHub()?.takeUnless { it == owner.choice.earlier }
    val machine = machines.find { hub != null && it.serverId == hub }
    val activity = LocalActivity.current as? MainActivity
    val permissions = activity?.notifications
    var stopping by rememberSaveable { mutableStateOf(false) }
    var accepting by rememberSaveable { mutableStateOf(false) }
    val name = hub?.let { owner.nameOf(it, listed) } ?: ANOTHER
    val states = machines.associate { it.entry.id to key(it.entry.id) { it.state() } }
    val led = throughHub(machines)
    val replaced = endsWay(led, again = "get there again")
    val known =
        listed.map { NamedComputer(it.id, it.name) } +
            machines.mapNotNull { m -> m.serverId?.let { NamedComputer(it, m.name) } }
    fun choose(computer: String?) {
        changing = false
        if (computer != null && !chosen.here && permissions?.readyForHub == false)
            owner.choice.stay(false)
        scope.launch {
            val current = chosen.computer
            val members = picture.withDevices.keys.filter { it != current }
            val leaving = if (current == computer) emptyList() else members + listOfNotNull(current)
            switches.change(current, leaving, false) { owner.computers.choose(computer) }
        }
    }
    val title = settingsEntries.first { it.id == page }.title
    Page(title, back, Modifier.testTag(page)) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            if (page == "hub-privacy") {
                var explaining by rememberSaveable { mutableStateOf(false) }
                NavRow("How this works", "hub-how", LineIcons.info) { explaining = !explaining }
                if (explaining)
                    HubWords(
                        "Choose a computer that stays on. It collects notices while the app is closed and can help you connect to other computers."
                    )
                HubWords(
                    if (owner.devices == null)
                        "The hub sees the title, short text and sender of each notice. It cannot open your other computers or answer for you."
                    else "The hub sees the title, short text and sender of each notice."
                )
                HubWords(
                    "If you run MCP servers on the hub, the hub can see what your agents send to those servers and what the servers send back."
                )
                HubWords(
                    "When it leads to your computers: which device reaches which computer, when, and how much goes through. Never what it is, because only the two of them can read it."
                )
                HubWords(
                    "When your computers work for each other: which two are connected, when, and how much goes through. It cannot start, read or change anything there."
                )

                return@Column
            }
            if (!sharing) {
                HubWords("Your computers share the hub choice through shared settings.")
                ShareSwitch()
            } else {
                val main = page == "hub"
                if (main && hub != null) {
                    HubOverview(owner, hub, name, machine, picture, permissions, open) { on ->
                        if (!on) stopping = true
                        else if (chosen.reach.on) accepting = true else choose(hub)
                    }
                }
                if (main) HubRow("hub-privacy", open)
                if (main && hub != null) return@Column
                if (hub != null && !chosen.here) {
                    if (machine == null)
                        NavRow("Add a connection to $name", "hub-connections", LineIcons.server) {
                            open("connections")
                        }
                    else
                        NavRow("Use $name on this phone", "hub-confirm", LineIcons.router) {
                            if (chosen.reach.on) accepting = true else choose(hub)
                        }
                }
                if (hub != null && chosen.here) {
                    when (page) {
                        "hub-notices" -> {
                            NoticesSetup(owner, name, machine, connect)
                            Computers(owner, hub, machines, picture, known, switches)
                        }
                        "hub-computers" -> {
                            val devices = owner.devices
                            if (devices?.hub == hub && machine != null)
                                key(devices) { HubDeviceRows(devices, machine, picture, switches) }
                            if (machine != null && hub in picture.withMcp)
                                NavRow(
                                    "MCP servers on the hub",
                                    "hub-mcp-current",
                                    LineIcons.server,
                                ) {
                                    showMcp(machine)
                                }
                            Computers(owner, hub, machines, picture, known, switches)
                            Reaching(owner, hub, machines, picture, known)
                            WorkOnOthers(owner, NamedComputer(hub, name), picture, known)
                        }
                        else -> GuestSettings(owner, name, machines, page == "hub-tailscale", open)
                    }
                    if (page != "hub-computers") {
                        switches.problem?.let { HubProblem(it) }
                        return@Column
                    }
                }
                if (hub == null || changing || !chosen.here)
                    Candidates(hubCandidates(machines, states, picture), chosen.computer) {
                        if (replaced == null) choose(it) else replacing = it to replaced
                    }
                else
                    NavRow("Choose another computer", "hub-change", LineIcons.refreshCw) {
                        changing = true
                    }
            }
            switches.problem?.let { HubProblem(it) }
            picture.states
                .filterKeys { it != hub }
                .firstNotNullOfOrNull { (computer, state) ->
                    state.problem?.let { "${owner.nameOf(computer, listed) ?: ANOTHER}: $it" }
                }
                ?.let { HubProblem(it) }
            if (left.isNotEmpty())
                Left(left.map { it.name.ifEmpty { owner.nameOf(it.computer, listed) ?: EARLIER } })
            McpBefore(owner, hub.takeIf { chosen.here }, picture.states, machines, showMcp)
            if (chosen.computer != null)
                Action(
                    "Turn off the hub",
                    "hub-off",
                    Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                    look = Look.DANGER,
                ) {
                    turningOff = true
                }
        }
    }
    switches.preview?.let { KeepDevices(it) }

    if (stopping)
        Confirm(
            "Stop using $name on this phone?" + ending(endsWay(led), chosen.reach.used),
            "Stop using",
            { stopping = false },
        ) {
            stopping = false
            owner.choice.stopUsing()
        }
    if (accepting)
        Confirm(
            "Use $name and let this phone reach your computers through it?",
            "Use it",
            { accepting = false },
        ) {
            accepting = false
            choose(hub)
        }
    if (turningOff)
        Confirm(
            "Turn off the hub on all your devices?\n\nYour computers forget the way to $name, and $name lets them in no more. One that is not connected now does so when it is next connected." +
                ending(endsWay(led), chosen.reach.used),
            "Turn off",
            { turningOff = false },
        ) {
            turningOff = false
            choose(null)
        }
    replacing?.let { (computer, ends) ->
        Confirm(ends, "Choose", { replacing = null }) {
            replacing = null
            choose(computer)
        }
    }
}

@Composable
private fun HubOverview(
    owner: HubOwner,
    hub: String,
    name: String,
    machine: Machine?,
    picture: HubPicture,
    permissions: NotificationState?,
    open: (String) -> Unit,
    change: (Boolean) -> Unit,
) {
    val chosen by owner.choice.state.collectAsState()
    val guests by owner.desk.links.picture.collectAsState()
    val guest = guests.atHub
    val from = chosen.source?.let { owner.nameOf(it) ?: "another device" }
    val status =
        when {
            picture.states[hub]?.members != null || owner.following is HubFollowing.Connected ->
                "Reached"
            machine == null -> "No connection"
            machine.state() is MachineState.Connected -> "Checking"
            else -> "Not reached"
        }
    Group("$name · $status")
    SwitchRow(
        "Use on this phone",
        "hub-use",
        chosen.here,
        from?.let { "From $it · " + if (chosen.here) "Using $name" else "Off here" },
        enabled = chosen.here || machine != null,
    ) { on ->
        change(on)
    }
    val count = picture.states[hub]?.members?.size
    val notices =
        when {
            !chosen.here || !chosen.stay -> "Off"
            owner.stopped != null -> "Stopped"
            permissions?.readyForHub == false -> "Needs permission"
            owner.following is HubFollowing.Connected -> "On"
            else -> "Connecting"
        }
    val missing =
        when {
            !chosen.here -> "Off here"
            hub in guests.old -> "Update server"
            guest == null -> "Checking"
            else -> null
        }
    HubRow("hub-notices", open, notices)
    HubRow("hub-computers", open, count?.let { "$it joined" } ?: "Checking")
    HubRow("hub-guests", open, missing ?: if (guest?.on == true) "On" else "Off")
    HubRow("hub-tailscale", open, missing ?: guest?.outside?.status() ?: "Update server")
}

@Composable
private fun HubRow(page: String, open: (String) -> Unit, value: String? = null) {
    val entry = settingsEntries.first { it.id == page }
    NavRow(entry.title, "${entry.parent}-$page", entry.icon, value) { open(page) }
}

private fun ending(here: String?, reached: Boolean) =
    when {
        here != null -> "\n\n$here"
        reached -> " Connections through the hub end."
        else -> ""
    }

@Composable
internal fun HubWords(text: String, tag: String? = null) =
    Text(
        text,
        Modifier.padding(horizontal = 20.dp, vertical = 8.dp).let {
            if (tag == null) it
            else it.testTag(tag).semantics { liveRegion = LiveRegionMode.Polite }
        },
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
internal fun HubProblem(text: String, tag: String = "hub-problem") =
    Text(
        text,
        Modifier.padding(horizontal = 20.dp, vertical = 4.dp).testTag(tag),
        color = MaterialTheme.colorScheme.error,
        style = MaterialTheme.typography.bodyMedium,
    )

private val NotificationState.readyForHub
    get() = allowed && exempt

@Composable
private fun NoticesSetup(
    owner: HubOwner,
    name: String,
    machine: Machine?,
    connect: (Machine) -> Unit,
) {
    val stay = owner.choice.state.collectAsState().value.stay
    val activity = LocalActivity.current as? MainActivity ?: return
    val state = activity.notifications
    var continuing by rememberSaveable { mutableStateOf(false) }
    val request =
        rememberLauncherForActivityResult(RequestPermission()) {
            activity.refreshNotifications()
            if (!activity.notifications.allowed) continuing = false
        }
    fun ask() {
        if (!state.allowed) {
            if (activity.watch.flags == null) return
            continuing = !state.exempt
            if (state.granted || !state.rationale && activity.watch.flags?.asked == true)
                SettingsPage.Notifications.open(activity.packageName, activity.launchSettings)
            else {
                activity.watch.requested()
                request.launch(android.Manifest.permission.POST_NOTIFICATIONS)
            }
        } else if (!state.exempt)
            SettingsPage.Battery.open(activity.packageName, activity.launchSettings)
    }
    LaunchedEffect(continuing, state.allowed, stay) {
        if (continuing && state.allowed && stay) {
            continuing = false
            ask()
        }
    }
    val missing = !state.readyForHub
    SwitchRow(
        "Get notices on this phone",
        "hub-stay",
        stay,
        if (missing)
            "Android needs permission to show notices and stay connected while this phone sleeps."
        else "Android shows a quiet notification while connected.",
    ) { on ->
        owner.choice.stay(on)
        continuing = false
        if (on) ask()
    }
    if (!stay) return
    if (missing) {
        if (!state.allowed)
            NavRow("Allow notifications", "hub-notifications", LineIcons.bell) { ask() }
        else NavRow("Allow background use", "hub-background", LineIcons.bell) { ask() }
        return
    }
    if (machine == null)
        return HubProblem("This phone has no connection to $name any more.", "hub-standing")
    val stopped = owner.stopped
    if (stopped != null) {
        HubProblem(stopped.why.words(name), "hub-standing")
        Row(Modifier.padding(horizontal = 20.dp), Arrangement.spacedBy(8.dp)) {
            Action("Try again", "hub-again") {
                connect(machine)
                owner.again()
            }
        }
    } else
        HubWords(
            when (owner.following) {
                is HubFollowing.Connected -> "Connected to $name"
                is HubFollowing.Waiting -> "$name cannot be reached. This phone tries again."
                HubFollowing.Connecting,
                null -> "Connecting to $name…"
            },
            "hub-standing",
        )
}

@Composable
private fun Candidates(
    candidates: List<HubCandidate>,
    hub: String?,
    choose: (String) -> Unit,
) {
    Group(
        if (hub == null) "Choose the hub" else "Choose another computer",
        "Best is one that is never turned off, such as a small server at home. With a single computer, choose that one.",
    )
    if (candidates.isEmpty()) return Quiet(LineIcons.server, "Add a connection first.")
    val best = candidates.first().takeIf { it.good && hub == null }
    Column(Modifier.selectableGroup()) {
        for (one in candidates) key(one.connection) {
            Option(
                one.name,
                "hub-choose-${one.connection}",
                one.computer != null && one.computer == hub,
                one.canBe && one.computer != hub,
                mark = if (one === best) "Suggested" else null,
                detail = one.detail,
            ) {
                one.computer?.let(choose)
            }
            if (one.old)
                UpdateHere(
                    { it.entry.id == one.connection },
                    Modifier.padding(horizontal = 16.dp),
                )
        }
    }
}

@Composable
private fun Computers(
    owner: HubOwner,
    hub: String,
    machines: List<Machine>,
    picture: HubPicture,
    known: List<NamedComputer>,
    switches: DeviceSwitches,
) {
    val now = clock(MINUTE)
    val scope = rememberCoroutineScope()
    var removing by remember { mutableStateOf<NamedComputer?>(null) }
    val places = hubPlaces(hub, known, picture, now)
    val connected = picture.states[hub] != null
    picture.states[hub]?.closed?.let { HubProblem(it, "hub-closed") }
    picture.states[hub]?.problem?.let { HubProblem(it) }
    Group("Computers that send their notices")
    if (places.isEmpty()) HubWords("No other computer. The hub tells you of its own sessions.")
    for (place in places) key(place.computer.computer) {
        PlaceRow(
            place,
            retry = { owner.computers.join(place.computer.computer, again = false) },
            remove = { removing = place.computer }.takeIf { connected && place.member },
        )
    }
    val removed = picture.states[hub]?.removed.orEmpty()
    if (removed.isNotEmpty()) {
        Group("Removed", "These send nothing to the hub.")
        for (one in removed) key(one.computer) {
            val here = one.computer in picture.states
            HubSide(owner.nameOf(one.computer) ?: one.name, if (here) null else "Not connected") {
                Action(
                    "Add",
                    "hub-add-${one.computer}",
                    enabled = here && one.computer !in picture.joining,
                    look = Look.TONAL,
                ) {
                    owner.computers.join(one.computer, again = true)
                }
            }
        }
    }
    removing?.let { computer ->
        Confirm(
            "Remove ${computer.name} from the hub?\n\nIts notices then reach this phone only while it is connected to ${computer.name} itself." +
                ending(
                    endsWay(throughHub(machines, computer.computer), again = "add it again"),
                    owner.choice.state.collectAsState().value.reach.used,
                ),
            "Remove",
            { removing = null },
        ) {
            removing = null
            scope.launch {
                switches.change(hub, listOf(computer.computer), false) {
                    owner.linked.remove(computer)
                }
            }
        }
    }
}

@Composable
internal fun HubSide(
    name: String,
    detail: String?,
    modifier: Modifier = Modifier,
    end: @Composable () -> Unit,
) =
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .padding(start = 20.dp, top = 8.dp, end = 8.dp, bottom = 8.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(name, style = MaterialTheme.typography.bodyLarge)
            if (detail != null)
                Text(
                    detail,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = MaterialTheme.typography.bodyMedium,
                )
        }
        end()
    }

@Composable
private fun PlaceRow(place: HubPlace, retry: () -> Unit, remove: (() -> Unit)?) {
    val id = place.computer.computer
    Column(Modifier.testTag("hub-place-$id")) {
        if (remove == null) HubSide(place.computer.name, place.text) {}
        else NavRow(place.computer.name, "hub-remove-$id", detail = place.text, onClick = remove)
        if (place.old) UpdateHere({ it.serverId == id }, Modifier.padding(horizontal = 20.dp))
        place.problem?.let { problem ->
            HubProblem(problem.message, "hub-problem-$id")
            problem.command?.let { HubCommand(it, "hub-command-$id") }
        }
        if (place.retry)
            Chip("Try again", "hub-retry-$id", Modifier.padding(horizontal = 12.dp)) { retry() }
    }
}

@Composable
internal fun HubCommand(command: String, tag: String) =
    Column(Modifier.padding(horizontal = 20.dp, vertical = 4.dp)) {
        SelectionContainer {
            Text(
                command,
                fontFamily = FontFamily.Monospace,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        CopyButton("Copy command", tag, command)
    }

/** The MCP servers that an earlier hub ran for the others. Nothing sets them up on the next one. */
@Composable
private fun McpBefore(
    owner: HubOwner,
    used: String?,
    states: Map<String, HubState>,
    machines: List<Machine>,
    show: (Machine) -> Unit,
) {
    for ((computer, state) in states) {
        val count = state.mcpBefore.size
        if (computer == used || count == 0) continue
        val name = owner.nameOf(computer) ?: ANOTHER
        val (what, them) =
            if (count == 1) "An MCP server ran there for your other computers and is" to "it"
            else "$count MCP servers ran there for your other computers and are" to "them"
        val next =
            if (used == null) "" else " Set $them up on the new hub if the others need $them."
        Group("MCP servers on $name")
        HubWords("$what only for $name now.$next")
        machines
            .find { it.serverId == computer }
            ?.let {
                Action(
                    "Show them",
                    "hub-mcp-$computer",
                    Modifier.padding(horizontal = 20.dp),
                ) {
                    show(it)
                }
            }
    }
}

@Composable
private fun Left(names: List<String>) {
    Group("Still to clean up")
    HubWords(
        "${names.joinToString(", ")}: the earlier hub is not taken off there yet. That happens when this phone is next connected to it.",
        "hub-left",
    )
}

@Composable
internal fun HubLine(owner: HubOwner, open: () -> Unit) {
    val chosen by owner.choice.state.collectAsState()
    val picture by owner.computers.picture.collectAsState()
    val shared = LocalSharers.current.settings
    val sharing by shared.sharing.collectAsState()
    val reported = picture.reportedHub()
    val computer = chosen.computer ?: reported ?: return
    if (
        !(chosen.replacement || reported == computer) ||
            chosen.here ||
            chosen.setAside ||
            chosen.dismissed == computer ||
            owner.choice.earlier == computer
    )
        return
    val listed by shared.computers.entries.collectAsState()
    val name = owner.nameOf(computer, listed) ?: ANOTHER
    val scope = rememberCoroutineScope()
    val permissions = (LocalActivity.current as? MainActivity)?.notifications
    val from = chosen.source?.let { owner.nameOf(it, listed) ?: "another device" }
    HubSide("$name is the hub", from?.let { "From $it · Off here" }) {
        Chip("Use it", "hub-question") {
            if (!sharing || !owner.hasConnection(computer) || chosen.reach.on) open()
            else {
                if (permissions?.readyForHub == false) owner.choice.stay(false)
                scope.launch { owner.computers.choose(computer) }
            }
        }
        Chip("Not now", "hub-question-dismiss") { owner.choice.setAside(computer) }
    }
}
