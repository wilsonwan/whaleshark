package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.GuestAudience
import io.github.wilsonwan.whaleshark.protocol.GuestWay
import io.github.wilsonwan.whaleshark.protocol.GuestsOutside
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors

private const val SETTINGS = "settings"
private val edge = 20.dp

internal fun GuestsOutside.status() = if (signedIn) "Signed in" else "Signed out"

@Composable
internal fun GuestSettings(
    owner: HubOwner,
    name: String,
    machines: List<Machine>,
    tailscale: Boolean,
    open: (String) -> Unit,
) {
    val desk = owner.desk
    val picture by desk.links.picture.collectAsState()
    val state =
        picture.atHub
            ?: return HubWords(
                if (picture.hub in picture.old) "Update the server on $name for guest links."
                else "Checking guest links on $name…"
            )
    val acts = retain { GuestActs(desk) }
    val rows = retain { GuestActs(desk) }
    var leaving by rememberSaveable { mutableStateOf(false) }
    val outside = state.outside
    if (tailscale) {
        if (outside == null) return HubWords("Update the server on $name for Tailscale.")
        Group("${outside.status()} on $name")
        HubWords(
            "Guest links and webhooks use this sign-in. Connections to computers use Tailscale separately."
        )
        acts.problem?.let { Said(it, MaterialTheme.colorScheme.error, "guests-problem") }
        if (!state.on) {
            NavRow("Guest links", "tailscale-guests", detail = "Off · Turn on to use Tailscale") {
                open("hub-guests")
            }
        } else if (!outside.signedIn && outside.to == GuestAudience.HERE) {
            var starting by rememberSaveable { mutableStateOf(false) }
            if (!starting)
                Action(
                    "Sign in to Tailscale",
                    "tailscale-sign-in",
                    Modifier.padding(horizontal = edge),
                    look = Look.FILLED,
                ) {
                    starting = true
                }
            else {
                HubWords("Guest links will open on your Tailscale network.")
                if (picture.guests.isNotEmpty()) HubWords("This ends the current guest links.")
                FirstJoin(name, GuestAudience.NETWORK) {
                    starting = false
                    acts.act(SETTINGS) { letIn(GuestAudience.NETWORK) }
                }
            }
        } else {
            Group("Guest links", opensFor(outside.to, name))
            Way(outside, enabled = true, { acts.act(SETTINGS) { lookAgain() } }) { to, confirm ->
                acts.act(SETTINGS) { letIn(to, confirm) }
            }
        }
        if (outside.signedIn)
            Action(
                "Sign out of Tailscale",
                "guests-sign-out",
                Modifier.padding(horizontal = edge, vertical = 4.dp),
            ) {
                leaving = true
            }
    } else
        Column(Modifier.testTag("guests")) {
            NavRow(
                "Tailscale",
                "guest-tailscale",
                LineIcons.globe,
                outside?.status() ?: "Update server",
            ) {
                open("hub-tailscale")
            }
            SwitchRow(
                "Guest links",
                "guests-on",
                state.on,
                state.closed ?: "Someone can watch a session in a browser, with a link you make",
                enabled = state.on || state.closed == null,
            ) { on ->
                acts.act(SETTINGS) { switchOn(on) }
            }
            acts.problem?.let { Said(it, MaterialTheme.colorScheme.error, "guests-problem") }
            if (state.on) {
                state.outside?.let {
                    Audience(
                        it,
                        name,
                        guests = picture.guests.isNotEmpty(),
                        retry = { acts.act(SETTINGS) { lookAgain() } },
                    ) { to, confirm ->
                        acts.act(SETTINGS) { letIn(to, confirm) }
                    }
                }
            }
            val guests = if (state.on) picture.guests else emptyList()
            if (guests.isNotEmpty() || rows.made != null)
                Column(Modifier.padding(horizontal = edge, vertical = 8.dp)) {
                    GuestRows(guests, rows) { guest ->
                        titleOf(machines, guest.at)
                            ?: "A session on ${owner.nameOf(guest.computer) ?: "another computer"}"
                    }
                }
            NavRow(
                "How guest links work",
                "guests-guide",
                LineIcons.info,
                onClick = guideLink(GuidePage.GUESTS),
            )
        }
    if (leaving) {
        val links = if (picture.guests.isEmpty()) "" else "Every guest link ends now. "
        Confirm(
            "Sign out of Tailscale?\n\n${links}Webhooks are switched off too. To open either from outside again, you sign in once more.",
            "Sign out",
            { leaving = false },
        ) {
            leaving = false
            acts.act(SETTINGS) { signOut() }
        }
    }
}

@Composable
internal fun Audience(
    outside: GuestsOutside,
    name: String,
    guests: Boolean = false,
    webhooks: Boolean = false,
    enabled: Boolean = true,
    retry: () -> Unit,
    select: (GuestAudience, String?) -> Unit,
) {
    var asked by rememberSaveable { mutableStateOf<GuestAudience?>(null) }
    val joined = outside.signedIn || outside.name != null || outside.to != GuestAudience.HERE
    fun choose(to: GuestAudience) {
        if (to != GuestAudience.HERE && !joined) {
            asked = to
            return
        }
        asked = null
        if (to != outside.to) select(to, null)
    }
    Group(if (webhooks) "Who can send deliveries" else "Who can open them")
    Column(Modifier.selectableGroup()) {
        for (to in GuestAudience.entries) Option(
            when (to) {
                GuestAudience.HERE -> "On $name"
                GuestAudience.NETWORK -> "My Tailscale network"
                GuestAudience.ANYONE ->
                    if (webhooks) "Anyone with the address" else "Anyone with the link"
            },
            "guests-to-${to.wire}",
            enabled = enabled,
            selected = to == (asked ?: outside.to),
        ) {
            choose(to)
        }
    }
    val wanted = asked
    if (wanted == null) {
        if (guests) HubWords("Another choice ends the links below.")
        Way(outside, enabled, retry, select)
        return
    }
    FirstJoin(name, wanted, webhooks, enabled) {
        asked = null
        select(wanted, null)
    }
}

@Composable
private fun FirstJoin(
    name: String,
    wanted: GuestAudience,
    webhooks: Boolean = false,
    enabled: Boolean = true,
    proceed: () -> Unit,
) {
    val shown = remember { BringIntoViewRequester() }
    LaunchedEffect(wanted) {
        withFrameNanos {}
        shown.bringIntoView()
    }
    Column(Modifier.bringIntoViewRequester(shown)) {
        HubWords(
            if (webhooks)
                "A small program joins your Tailscale network on $name. It listens only while webhooks and at least one webhook are on."
            else
                "A small program of about 7 MB is then fetched to $name. It joins your own Tailscale network as a device of its own, and is open only while a guest link lives." +
                    if (wanted == GuestAudience.ANYONE)
                        " Strangers can then reach the door of the page, but they see nothing without a link."
                    else "",
            "guests-first",
        )
        Action(
            "Go on",
            "guests-go-on",
            Modifier.padding(horizontal = edge, vertical = 4.dp),
            enabled = enabled,
            look = Look.FILLED,
            onClick = proceed,
        )
    }
}

@Composable
private fun Said(text: String, color: Color, tag: String) =
    Text(
        text,
        Modifier.padding(horizontal = edge, vertical = 8.dp).testTag(tag).semantics {
            liveRegion = LiveRegionMode.Polite
        },
        color = color,
        style = MaterialTheme.typography.bodyMedium,
    )

/** How the way in from outside stands, with the one thing that the person can do for it. */
@Composable
private fun Way(
    outside: GuestsOutside,
    enabled: Boolean,
    retry: () -> Unit,
    select: (GuestAudience, String?) -> Unit,
) {
    val context = LocalContext.current
    val colors = LocalWhalesharkColors.current
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    val amber = colors[ColorTokens.statusApprBadgeFg]
    val way = outside.way
    val said =
        if (way == GuestWay.ON && outside.name != null) "Open at ${outside.name}" else outside.text
    val color =
        when (way) {
            GuestWay.STEP -> amber
            GuestWay.ON -> colors[ColorTokens.statusDone]
            GuestWay.STOPPED -> MaterialTheme.colorScheme.error
            else -> quiet
        }
    said?.let { Said(it, color, "guests-way") }
    val confirm = outside.confirm
    if (way == GuestWay.STEP && confirm != null && outside.to != GuestAudience.HERE) {
        SelectionContainer {
            Text(
                confirm,
                Modifier.padding(horizontal = edge, vertical = 4.dp).testTag("guests-name"),
                fontFamily = FontFamily.Monospace,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        FlowRow(
            Modifier.padding(horizontal = edge, vertical = 4.dp),
            Arrangement.spacedBy(8.dp),
        ) {
            Action("Use this name", "guests-use-name", enabled = enabled, look = Look.FILLED) {
                select(outside.to, confirm)
            }
            Action("Not now", "guests-not-now", enabled = enabled) {
                select(GuestAudience.HERE, null)
            }
        }
    }
    val below = Modifier.padding(horizontal = edge, vertical = 4.dp)
    if (way == GuestWay.STEP)
        outside.link?.let {
            Action("Open Tailscale", "guests-step", below, enabled, look = Look.FILLED) {
                context.openPage(it)
            }
        }
    if (way == GuestWay.STOPPED)
        Action("Try again", "guests-again", below, enabled, onClick = retry)
    for (note in outside.notes) Said(note.text, if (note.act) amber else quiet, "guests-note")
}
