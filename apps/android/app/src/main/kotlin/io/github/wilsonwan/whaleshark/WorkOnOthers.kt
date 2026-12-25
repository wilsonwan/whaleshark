package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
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
import io.github.wilsonwan.whaleshark.protocol.LinkSwitch
import io.github.wilsonwan.whaleshark.protocol.NamedComputer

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
                enabled = asked == null && (on || hears && closed == null),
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
    for (place in linkedPlaces(hub, others, picture)) key(place.computer.computer) {
        LinkedPlaceRows(
            place,
            updates = place.computer.computer !in computers.old,
            switch = owner.linked::switch,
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
        if (place.unconfirmed.isNotEmpty()) {
            Warning(
                "Switched on from another device. This phone does not link it before you say so.",
                "links-question-$id",
            )
            Action(
                "Use it on this phone",
                "links-confirm-$id",
                Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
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
