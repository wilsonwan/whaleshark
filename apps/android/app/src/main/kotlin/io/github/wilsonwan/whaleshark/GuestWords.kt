package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.hub.Guest
import io.github.wilsonwan.whaleshark.hub.GuestPicture
import io.github.wilsonwan.whaleshark.hub.HubPicture
import io.github.wilsonwan.whaleshark.protocol.GuestAudience
import io.github.wilsonwan.whaleshark.protocol.GuestWay
import io.github.wilsonwan.whaleshark.protocol.HubLink

private const val HOUR_MINUTES = 60
private const val DAY_MINUTES = 24 * HOUR_MINUTES
private const val MINUTE_MS = 60_000L

/** Who can open a link, for the place where one is made. */
internal fun opensFor(to: GuestAudience, hub: String) =
    when (to) {
        GuestAudience.HERE -> "Opens on $hub only"
        GuestAudience.NETWORK -> "Opens for people in your Tailscale network"
        GuestAudience.ANYONE -> "Opens for anyone who has the link"
    }

/** How a guest stands, before when the link ends. */
internal fun Guest.standing(now: Long) =
    when {
        watching -> "Watching now"
        link == null -> "The hub is not connected to this app"
        openedAt == null -> "Not opened yet"
        else -> "Opened ${since(checkNotNull(openedAt), now)}"
    }

internal fun Guest.ending(now: Long): String {
    val minutes = (until - now + MINUTE_MS - 1) / MINUTE_MS
    return when {
        minutes <= 1 -> "Ends in a moment"
        minutes < HOUR_MINUTES -> "Ends in ${minutes}m"
        minutes < 2 * DAY_MINUTES -> "Ends in ${minutes / HOUR_MINUTES}h"
        else -> "Ends in ${minutes / DAY_MINUTES}d"
    }
}

/** What a person can do about something that stands in the way of a link. */
internal enum class GuestHelp(val label: String) {
    CHOOSE_HUB("Choose a hub"),
    CONNECT("Open Connections"),
    SWITCH_ON("Switch on"),
    GO_ON("Go on with it"),
    SEE_HUB("Open the hub"),
}

internal data class GuestObstacle(val text: String, val help: GuestHelp)

/** Whether a link to a session of [computer] can be offered, or something can be done for it. */
internal fun GuestPicture.canShare(computer: String?): Boolean {
    val own = computers[computer] ?: return false
    if (hub == null || hub == computer) return true
    return own.lends && hub !in old && computers[hub]?.lends != false
}

internal fun GuestPicture.obstacle(
    computer: String,
    hubs: HubPicture,
    nameOf: (String) -> String?,
): GuestObstacle? {
    val used =
        hub
            ?: return GuestObstacle(
                "Guest links come from your hub, one of your computers that is always on. You have not chosen one yet.",
                GuestHelp.CHOOSE_HUB,
            )
    val known = nameOf(used)
    val name = known ?: "Your hub"
    if (used !in computers) {
        val hub = if (known == null) "Your hub" else "$known is your hub and"
        return GuestObstacle(
            "$hub makes the links, but this app is not connected to it now.",
            GuestHelp.CONNECT,
        )
    }
    val state = atHub ?: return null
    val outside = state.outside
    val waits = outside?.way == GuestWay.STEP || outside?.way == GuestWay.STOPPED
    return when {
        state.closed != null -> GuestObstacle(state.closed.orEmpty(), GuestHelp.SEE_HUB)
        !state.on -> GuestObstacle("Guest links are switched off.", GuestHelp.SWITCH_ON)
        outside != null && outside.to != GuestAudience.HERE && waits ->
            GuestObstacle(
                outside.text ?: "The way in from outside waits for you.",
                GuestHelp.GO_ON,
            )
        computer != used && hubs.states[computer]?.link?.state != HubLink.REACHED ->
            GuestObstacle(
                "${nameOf(computer) ?: "The computer of this session"} does not reach your hub yet, so $name cannot show its sessions.",
                GuestHelp.SEE_HUB,
            )
        else -> null
    }
}
