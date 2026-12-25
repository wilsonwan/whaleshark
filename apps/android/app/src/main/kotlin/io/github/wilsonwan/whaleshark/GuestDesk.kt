package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import io.github.wilsonwan.whaleshark.hub.Guest
import io.github.wilsonwan.whaleshark.hub.GuestLinks
import io.github.wilsonwan.whaleshark.hub.GuestNames
import io.github.wilsonwan.whaleshark.hub.GuestPicture
import io.github.wilsonwan.whaleshark.hub.MadeLink
import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.GuestChoice
import io.github.wilsonwan.whaleshark.protocol.GuestScope
import io.github.wilsonwan.whaleshark.protocol.GuestTime
import io.github.wilsonwan.whaleshark.protocol.Guests
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** How long a pressed notice waits until the hub told who its guest is. */
private val HUB_LIMIT = 15.seconds

/** What is asked for about guests from any place of the app, and is shown over all of them. */
@Stable
internal class GuestDesk(
    val links: GuestLinks,
    val names: GuestNames,
    val scope: CoroutineScope,
) {
    /** The session that a link is made for in the sheet. */
    var sharing by mutableStateOf<SessionAt?>(null)

    /** The session whose guests are listed in the sheet. */
    var listing by mutableStateOf<SessionAt?>(null)

    /** The id of the link or loan that a pressed notice is about. */
    var asked by mutableStateOf<String?>(null)

    /** Whether the settings are to come into view on the page of the hub. */
    var seeksSettings by mutableStateOf(false)

    /** Leaves the open sheet for what a pressed notice is about, [guest] for one about a guest. */
    fun press(guest: String?) {
        sharing = null
        listing = null
        asked = guest
    }
}

/** The form in which a link is made, with the link once it is there. */
@Stable
internal class ShareForm(private val desk: GuestDesk) {
    var name by mutableStateOf("")
        private set

    var scope by mutableStateOf(GuestScope.NEW)
    var lasts by mutableStateOf(GuestTime.DAY)
    var made by mutableStateOf<MadeLink?>(null)
        private set

    var busy by mutableStateOf(false)
        private set

    var problem by mutableStateOf<String?>(null)
        private set

    var nameless by mutableStateOf(false)
        private set

    fun write(text: String) {
        nameless = false
        name = text.replace('\n', ' ').take(Guests.MAX_NAME_LENGTH)
    }

    private fun act(run: suspend () -> SessionResult<*>) {
        if (busy) return
        busy = true
        problem = null
        desk.scope.launch {
            try {
                (run() as? SessionResult.Failure)?.let { problem = it.message }
            } finally {
                busy = false
            }
        }
    }

    fun make(computer: String, session: String) {
        val given = Guests.nameOf(name)
        nameless = given == null
        if (given != null) act { make(computer, GuestChoice(session, given, scope, lasts)) }
    }

    private suspend fun make(computer: String, choice: GuestChoice) =
        desk.links.make(computer, choice).also { answer ->
            if (answer is SessionResult.Success) {
                desk.names.use(choice.name)
                made = answer.value
            }
        }

    fun switchOn() = act { desk.links.switchOn(true) }
}

/** What a person does to the guests in a list, and what came of it. */
@Stable
internal class GuestActs(private val desk: GuestDesk) {
    var made by mutableStateOf<MadeLink?>(null)
        private set

    var problem by mutableStateOf<String?>(null)
        private set

    private var busy by mutableStateOf<String?>(null)

    val idle
        get() = busy == null

    fun act(id: String, run: suspend GuestLinks.() -> SessionResult<*>) {
        busy = id
        problem = null
        made = null
        desk.scope.launch {
            try {
                (desk.links.run() as? SessionResult.Failure)?.let { problem = it.message }
            } finally {
                if (busy == id) busy = null
            }
        }
    }

    fun isBusy(guest: Guest) = busy == guest.id

    fun renew(guest: Guest) =
        act(guest.id) { renew(guest).also { made = (it as? SessionResult.Success)?.value } }

    fun takeBack(guest: Guest) = act(guest.id) { takeBack(guest) }
}

/** Whether the hub told enough to say who the guest of a notice is, or never will. */
private fun GuestPicture.settles(id: String) =
    hub == null || hub in old || atHub != null || guests.any { it.isOf(id) }

/**
 * Leads from a pressed notice to the guests of its session, or to the settings when its guest is
 * gone. It gives up when the person went on to something else, so that [free] is false.
 */
@Composable
internal fun AskedGuest(
    desk: GuestDesk,
    free: Boolean,
    open: (SessionAt) -> Unit,
    settings: () -> Unit,
) {
    val isFree by rememberUpdatedState(free)
    val toSession by rememberUpdatedState(open)
    val toSettings by rememberUpdatedState(settings)
    val asked = desk.asked
    LaunchedEffect(asked) {
        val id = asked ?: return@LaunchedEffect
        val picture = desk.links.picture
        withTimeoutOrNull(HUB_LIMIT) { picture.first { it.settles(id) } }
        desk.asked = null
        if (!isFree) return@LaunchedEffect
        val at = picture.value.guests.find { it.isOf(id) }?.at
        if (at == null) {
            desk.seeksSettings = true
            toSettings()
        } else {
            toSession(at)
            desk.listing = at
        }
    }
}

/** The guests of a session, or none in a preview without a hub. */
@Composable
internal fun guestsOf(at: SessionAt?): List<Guest> {
    val desk = LocalHub.current?.desk ?: return emptyList()
    val picture by desk.links.picture.collectAsState()
    return picture.guests.filter { at != null && it.at == at }
}

@Composable
internal fun isWatched(at: SessionAt): Boolean {
    val desk = LocalHub.current?.desk ?: return false
    val picture by desk.links.picture.collectAsState()
    return at in picture.watched
}

/** Lets someone watch the session, or null where no link to it can be made. */
@Composable
internal fun sharing(at: SessionAt): (() -> Unit)? {
    val owner = LocalHub.current ?: return null
    val picture by owner.desk.links.picture.collectAsState()
    if (!picture.canShare(owner.computerOf(at.connection))) return null
    return { owner.desk.sharing = at }
}
