package io.github.wilsonwan.whaleshark

import androidx.activity.compose.LocalActivity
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
    ago: (Long) -> String,
): List<HubPlace> {
    val hubState = picture.states[hub]
    val members = hubState?.members.orEmpty().associateBy { it.computer }
    return hubNames(hub, known, hubState).map {
        place(it, hubState, members[it.computer], picture, ago)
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
    ago: (Long) -> String,
): HubPlace {
    val id = computer.computer
    val state = picture.states[id]
    val link = state?.link
    val problem = picture.problems[id]
    val isMember = member != null
    return when {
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
                "Cannot reach the hub",
                link.message?.let { JoinProblem(it, link.command) },
                retry = hub != null,
                member = isMember,
            )
        member != null && (link?.state == HubLink.REACHED || state == null) ->
            HubPlace(
                computer,
                if (link?.state == HubLink.REACHED) "Reaches the hub"
                else member.lastAt?.let { "Last heard ${ago(it)}" } ?: "Joined",
                member = true,
            )
        state == null -> HubPlace(computer, "Joins when it is connected")
        hub == null -> HubPlace(computer, "Joins when the hub is connected")
        else -> HubPlace(computer, "Joining…", member = isMember)
    }
}

@Composable
internal fun HubPage(
    owner: HubOwner,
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
    val hub = chosen.computer
    val name = hub?.let { owner.nameOf(it, listed) } ?: ANOTHER
    val states = machines.associate { it.entry.id to key(it.entry.id) { it.state() } }
    val led = throughHub(machines)
    val replaced = endsWay(led, again = "get there again")
    val known =
        listed.map { NamedComputer(it.id, it.name) } +
            machines.mapNotNull { m -> m.serverId?.let { NamedComputer(it, m.name) } }
    fun choose(computer: String?) {
        changing = false
        scope.launch {
            val members = picture.withDevices.keys.filter { it != hub }
            val leaving = if (hub == computer) emptyList() else members + listOfNotNull(hub)
            switches.change(hub, leaving, false) { owner.computers.choose(computer) }
        }
    }
    Page("Hub", back, Modifier.testTag("hub")) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 8.dp)) {
            HubWords(
                "A hub is one of your computers that is always on. It collects the notices of the others, so that this phone gets them also when the app is closed and nothing is working. It can also lead this phone to a computer that it cannot reach directly."
            )
            if (!sharing) {
                HubWords("Your computers hear which one is the hub through your shared settings.")
                ShareSwitch()
            } else {
                if (hub != null && !chosen.here)
                    ChosenElsewhere(
                        name,
                        machines.any { it.serverId == hub },
                        chosen.reach.on,
                        open,
                    ) {
                        owner.choice.confirm()
                    }
                if (hub != null && chosen.here)
                    Used(owner, name, machines.find { it.serverId == hub }, connect)
                if (hub != null && chosen.here) {
                    val devices = owner.devices
                    val machine = machines.find { it.serverId == hub }
                    if (devices?.hub == hub && machine != null)
                        key(devices) {
                            HubDeviceRows(devices, machine, picture, switches)
                        }
                    Computers(owner, hub, machines, picture, known, switches)
                    Reaching(owner, hub, machines, picture, known)
                    WorkOnOthers(owner, NamedComputer(hub, name), picture, known)
                    GuestSettings(owner, name, machines)
                }
                if (hub == null || changing || !chosen.here)
                    Candidates(hubCandidates(machines, states, picture), hub) {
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
            Group("What the hub can see")
            HubWords(
                if (owner.devices == null)
                    "The titles and short texts of these notices, and which computer sent them. It cannot open your other computers or answer for you."
                else "The titles and short texts of notices, and which computer sent them."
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
            if (hub != null)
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

@Composable
private fun ChosenElsewhere(
    name: String,
    reachable: Boolean,
    leads: Boolean,
    open: (String) -> Unit,
    confirm: () -> Unit,
) {
    Group("$name is chosen as the hub")
    HubWords(
        if (reachable) "It was chosen on another of your devices. This phone does not use it yet."
        else
            "It was chosen on another of your devices. This phone has no connection to it. Add one to use it here."
    )
    if (leads)
        HubWords(
            "It also leads your devices to your computers: the SSH server of each can then be reached from the hub."
        )
    if (reachable)
        Action(
            "Use it on this phone",
            "hub-confirm",
            Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
            look = Look.FILLED,
            onClick = confirm,
        )
    else NavRow("Connections", "hub-connections", LineIcons.server) { open("connections") }
}

@Composable
private fun Used(owner: HubOwner, name: String, machine: Machine?, connect: (Machine) -> Unit) {
    val stay = owner.choice.state.collectAsState().value.stay
    Group("$name is the hub")
    SwitchRow(
        "Get notices on this phone",
        "hub-stay",
        stay,
        "Keeps one quiet connection to $name. Android shows a small lasting notification for it.",
    ) {
        owner.choice.stay(it)
    }
    if (!stay) return
    if (machine == null)
        return HubProblem("This phone has no connection to $name any more.", "hub-standing")
    if (showsMissing()) return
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

/** Says what Android does not allow yet, with the way there. True when something is missing. */
@Composable
private fun showsMissing(): Boolean {
    val activity = LocalActivity.current as? MainActivity ?: return false
    val state = activity.notifications
    if (!state.allowed) {
        HubProblem("Notifications are off for Whaleshark.", "hub-standing")
        Action(
            "Allow notifications",
            "hub-notifications",
            Modifier.padding(horizontal = 20.dp),
            look = Look.FILLED,
        ) {
            if (state.granted || !state.rationale && activity.watch.flags?.asked == true)
                SettingsPage.Notifications.open(activity.packageName, activity.launchSettings)
            else activity.watch.explain.value = true
        }
        return true
    }
    if (!state.exempt) {
        HubProblem(
            "Android cuts connections while the phone sleeps. Allow background use to get notices then.",
            "hub-standing",
        )
        Action(
            "Allow background use",
            "hub-background",
            Modifier.padding(horizontal = 20.dp),
            look = Look.FILLED,
        ) {
            SettingsPage.Battery.open(activity.packageName, activity.launchSettings)
        }
        return true
    }
    return false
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
    val places = hubPlaces(hub, known, picture) { since(it, now) }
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
        HubSide(place.computer.name, place.text) {
            if (remove != null)
                IconAction(
                    LineIcons.x,
                    "Remove ${place.computer.name} from the hub",
                    "hub-remove-$id",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    onClick = remove,
                )
        }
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

/** Asks on the start page about a hub that another device chose. */
@Composable
internal fun HubLine(owner: HubOwner, open: () -> Unit) {
    val chosen by owner.choice.state.collectAsState()
    val computer = chosen.computer ?: return
    if (!chosen.replacement || chosen.here || chosen.setAside) return
    val listed by LocalSharers.current.settings.computers.entries.collectAsState()
    SlimLine(
        "${owner.nameOf(computer, listed) ?: ANOTHER} is chosen as the hub on another device.",
        "Details",
        "hub-question",
        LineIcons.router,
        dismiss = owner.choice::setAside,
        dismissTag = "hub-question-dismiss",
        onClick = open,
    )
}
