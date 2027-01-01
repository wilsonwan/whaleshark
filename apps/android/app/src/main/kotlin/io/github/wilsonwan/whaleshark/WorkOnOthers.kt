package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.hub.HubPicture
import io.github.wilsonwan.whaleshark.hub.JoinProblem
import io.github.wilsonwan.whaleshark.hub.LinkedPicture
import io.github.wilsonwan.whaleshark.hub.SwitchAt
import io.github.wilsonwan.whaleshark.protocol.ComputerLinkState
import io.github.wilsonwan.whaleshark.protocol.ComputerLinks
import io.github.wilsonwan.whaleshark.protocol.LinkSwitch
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.protocol.PermissionMode
import io.github.wilsonwan.whaleshark.protocol.ShareTurn
import io.github.wilsonwan.whaleshark.protocol.WorkSetting

private const val AWAY = "Not connected"
private const val AWAY_STILL_ON =
    "Not connected. It is switched off there once this phone is connected to it."

internal data class LinkSwitchRow(
    val at: SwitchAt,
    val on: Boolean,
    val enabled: Boolean,
    val detail: String? = null,
) {
    val label
        get() =
            when (at.switch) {
                LinkSwitch.USES -> "Its agents may use my other computers"
                LinkSwitch.TAKES -> "Takes work from my other computers"
            }

    val tag
        get() = "links-${at.switch.name.lowercase()}-${at.computer}"
}

/** The part of the page about one computer. */
internal data class LinkedPlace(
    val computer: NamedComputer,
    val text: String? = null,
    /** Empty where its server is too old. */
    val switches: List<LinkSwitchRow> = emptyList(),
    /** Those that this phone does not use before the person says so. */
    val unconfirmed: Set<SwitchAt> = emptySet(),
    val problems: List<JoinProblem> = emptyList(),
    val retry: Boolean = false,
    val sharing: ComputerLinkState? = null,
    val editable: Boolean = true,
)

internal fun linkedPlaces(
    hub: NamedComputer,
    others: List<NamedComputer>,
    picture: LinkedPicture,
): List<LinkedPlace> = (listOf(hub) + others).map { place(it, hub.computer, picture) }

private fun place(computer: NamedComputer, hub: String, picture: LinkedPicture): LinkedPlace {
    val id = computer.computer
    val both = LinkSwitch.entries.map { SwitchAt(id, it) }
    val state = picture.states[id]
    return when {
        id in picture.old -> LinkedPlace(computer, "Its server is too old")
        state != null -> connected(computer, hub, state, picture)
        id in picture.looking ->
            LinkedPlace(
                computer,
                "Looking…",
                both.map { LinkSwitchRow(it, it in picture.confirmed, enabled = false) },
            )
        else ->
            LinkedPlace(
                computer,
                if (both.any { it in picture.toSwitchOff }) AWAY_STILL_ON else AWAY,
                both.map { at ->
                    val known = at in picture.confirmed || picture.isListed(at)
                    val on = at !in picture.toSwitchOff && known
                    LinkSwitchRow(at, on, enabled = on)
                },
            )
    }
}

private fun connected(
    computer: NamedComputer,
    hub: String,
    state: ComputerLinkState,
    picture: LinkedPicture,
): LinkedPlace {
    val id = computer.computer
    val hears = state.hub == hub
    val switches =
        LinkSwitch.entries.map { switch ->
            val at = SwitchAt(id, switch)
            val asked = picture.changing[at]
            val on = asked ?: state.has(switch)
            val closed = state.closed.takeIf { switch == LinkSwitch.TAKES }
            LinkSwitchRow(
                at,
                on,
                enabled = id !in picture.saving && asked == null && (on || hears && closed == null),
                closed
                    ?: "Whoever controls the hub can then start work on your other computers."
                        .takeIf { id == hub && switch == LinkSwitch.USES },
            )
        }
    val failed = picture.failed[id].orEmpty()
    val told =
        listOfNotNull(picture.refused[id], state.problem) + state.to.mapNotNull { it.message }
    return LinkedPlace(
        computer,
        if (hears) null else "It does not know of the hub yet",
        switches,
        switches
            .filter { it.on && hears && it.at !in picture.changing }
            .map { it.at }
            .filter { it !in picture.confirmed && it !in picture.toSwitchOff }
            .toSet(),
        (failed + told.map { JoinProblem(it) }).distinct(),
        retry = failed.isNotEmpty(),
        sharing = state.takeIf { hears && it.offersSharing },
        editable = id !in picture.saving && picture.changing.keys.none { it.computer == id },
    )
}

@Composable
internal fun WorkOnOthers(
    owner: HubOwner,
    hub: NamedComputer,
    computers: HubPicture,
    known: List<NamedComputer>,
) {
    val picture by owner.linked.picture.collectAsState()
    val others = hubNames(hub.computer, known, computers.states[hub.computer])
    Group("Work on other computers")
    val places = linkedPlaces(hub, others, picture)
    if (places.size > 1)
        key(hub.computer) {
            CompareWork(owner, hub.computer, places, computers, picture)
        }
    for (place in places) key(place.computer.computer) {
        LinkedPlaceRows(
            place,
            updates = place.computer.computer !in computers.old,
            switch = owner.linked::switch,
            change = { owner.linked.change(place.computer.computer, it) },
            confirm = { owner.linked.confirm(place.unconfirmed) },
            retry = { owner.linked.again(place.computer.computer) },
        )
    }
}

@Composable
private fun PlaceName(name: String, detail: String?) =
    Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp)) {
        Text(
            name,
            Modifier.semantics { heading() },
            fontWeight = FontWeight.SemiBold,
            style = MaterialTheme.typography.bodyLarge,
        )
        if (detail != null) Caption(detail)
    }

@Composable
private fun LinkedPlaceRows(
    place: LinkedPlace,
    updates: Boolean,
    switch: (SwitchAt, Boolean) -> Unit,
    change: (WorkSetting) -> Unit,
    confirm: () -> Unit,
    retry: () -> Unit,
) {
    val id = place.computer.computer
    Column(Modifier.testTag("links-$id")) {
        PlaceName(place.computer.name, place.text)
        if (place.switches.isEmpty() && updates)
            UpdateHere({ it.serverId == id }, Modifier.padding(horizontal = 20.dp))
        for (one in place.switches) key(one.at.switch) {
            SwitchRow(one.label, one.tag, one.on, one.detail, one.enabled) { switch(one.at, it) }
        }
        place.sharing?.let { SharingRows(id, it, place.editable, change) }
        if (place.unconfirmed.isNotEmpty()) {
            Warning(
                "Switched on from another device. This phone does not link it before you say so.",
                "links-question-$id",
            )
            Action(
                "Use it on this phone",
                "links-confirm-$id",
                Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                enabled = place.editable,
                onClick = confirm,
            )
        }
        place.problems.forEachIndexed { index, problem ->
            HubProblem(problem.message, "links-problem-$id-$index")
            problem.command?.let { HubCommand(it, "links-command-$id-$index") }
        }
        if (place.retry)
            Chip("Try again", "links-retry-$id", Modifier.padding(horizontal = 12.dp)) { retry() }
    }
}

@Composable
private fun SharingPick(
    title: String,
    tag: String,
    detail: String,
    picks: List<PickEntry>,
    selected: String,
    enabled: Boolean,
    choose: (String) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    NavRow(
        title,
        tag,
        detail,
        picks.first { it.id == selected }.name,
        enabled,
        detailLines = Int.MAX_VALUE,
    ) {
        open = true
    }
    if (open && enabled) PickSheet(title, tag, picks, selected, { open = false }, choose = choose)
}

@Composable
private fun SharingRows(
    id: String,
    state: ComputerLinkState,
    enabled: Boolean,
    change: (WorkSetting) -> Unit,
) {
    val shares = state.shares ?: return
    val turn = state.turn ?: return
    val limit = state.atOnce ?: return
    if (state.takes) {
        SharingPick(
            "Permissions of that work",
            "links-most-$id",
            "Inherit the requesting agent’s permissions or set a cap. A cap can only restrict access. Lowering it also affects running work.",
            listOf(PickEntry("inherit", "Inherit")) +
                PermissionMode.entries.map { PickEntry(it.wire, it.wire.modeName()) },
            state.most?.wire ?: "inherit",
            enabled,
        ) { wire ->
            change(WorkSetting.Most(PermissionMode.entries.find { it.wire == wire }))
        }
    }
    if (state.uses) {
        SwitchRow(
            "Share the work",
            "links-shares-$id",
            shares,
            "When no computer is named, work goes to the computer with the most room. That may be this one.",
            enabled,
        ) {
            change(WorkSetting.Shares(it))
        }
    }
    if (!state.takes && !(state.uses && shares)) return
    SharingPick(
        "Gets shared work",
        "links-turn-$id",
        "You can always choose this computer by name.",
        ShareTurn.entries.map { PickEntry(it.wire, it.label()) },
        turn.wire,
        enabled,
    ) { wire ->
        change(WorkSetting.Turn(ShareTurn.entries.first { it.wire == wire }))
    }
    if (turn == ShareTurn.NEVER) return
    Stepper(
        "Agents at once",
        limit.chosen ?: limit.bySize,
        ComputerLinks.agentRange,
        enabled,
        "links-limit-$id",
    ) {
        change(WorkSetting.AtOnce(it))
    }
    Column(Modifier.padding(horizontal = 20.dp)) {
        Caption(
            if (limit.chosen == null) "Based on size. A full computer gets no more shared work."
            else "Chosen. A full computer gets no more shared work."
        )
        if (limit.chosen != null)
            Action("Reset to ${limit.bySize} based on size", "links-reset-$id", enabled = enabled) {
                change(WorkSetting.AtOnce(null))
            }
    }
}

private fun ShareTurn.label() =
    when (this) {
        ShareTurn.PREFER -> "Preferred"
        ShareTurn.NORMAL -> "Normal"
        ShareTurn.LESS -> "Less often"
        ShareTurn.NEVER -> "Never chosen automatically"
    }

@Composable
private fun CompareWork(
    owner: HubOwner,
    hub: String,
    places: List<LinkedPlace>,
    computers: HubPicture,
    picture: LinkedPicture,
) {
    fun <T : Any> compare(
        ineligible: String,
        value: (ComputerLinkState) -> T?,
        change: (T) -> WorkSetting,
        detail: (ComputerLinkState) -> String? = { null },
    ): List<ComparedComputer<T>> = places.map { place ->
        val (id, name) = place.computer
        val state = place.sharing
        val reason =
            when {
                place.text != null -> place.text
                state == null -> "Server too old"
                computers.states[id]?.hub != hub -> "Waiting to join the hub"
                computers.states[hub]?.members?.none { it.computer == id } == true && id != hub ->
                    "Waiting to join the hub"
                picture.changing.keys.any { it.computer == id } ||
                    picture.toSwitchOff.any { it.computer == id } -> "Work settings are changing"
                else -> null
            }
        if (reason != null || state == null)
            return@map ComparedComputer(name, reason ?: "Unavailable")
        val current = value(state) ?: return@map ComparedComputer(name, ineligible)
        ComparedComputer(name, current, detail(state), saving = id in picture.saving) { wanted ->
            owner.linked.copySetting(id, state, change(wanted))
        }
    }
    fun takesWork(state: ComputerLinkState) = state.takes || (state.uses && state.shares == true)
    CompareSetting(
        "Share the work",
        "compare-shares",
        compare<Boolean>(
            "Cannot use other computers",
            { if (it.uses) it.shares else null },
            WorkSetting::Shares,
        ),
        show = ::onOff,
    )
    CompareSetting(
        "Gets shared work",
        "compare-turn",
        compare<ShareTurn>(
            "Does not take shared work",
            { if (takesWork(it)) it.turn else null },
            WorkSetting::Turn,
        ),
    ) {
        it.label()
    }
    CompareSetting(
        "Agents at once",
        "compare-limit",
        compare<Int>(
            "Not chosen for shared work",
            { state ->
                state.atOnce
                    ?.takeIf { takesWork(state) && state.turn != ShareTurn.NEVER }
                    ?.let { it.chosen ?: it.bySize }
            },
            WorkSetting::AtOnce,
        ) { state ->
            val limit = checkNotNull(state.atOnce)
            if (limit.chosen == null) "Based on size" else "Chosen · ${limit.bySize} based on size"
        },
    ) {
        it.toString()
    }
}
