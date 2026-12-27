package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.retain.retain
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.hub.Guest
import io.github.wilsonwan.whaleshark.hub.GuestPicture
import io.github.wilsonwan.whaleshark.hub.MadeLink
import io.github.wilsonwan.whaleshark.hub.SessionAt
import io.github.wilsonwan.whaleshark.protocol.GuestAudience
import io.github.wilsonwan.whaleshark.protocol.GuestScope
import io.github.wilsonwan.whaleshark.protocol.GuestTime
import io.github.wilsonwan.whaleshark.protocol.Guests
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalWhalesharkColors
import io.github.wilsonwan.whaleshark.theme.cardCorner

private const val CLOCK = 60_000L
private const val SUGGESTED = 4
private val side = 16.dp

/** The sheets about guests that were asked for. They lead to a [page] of the settings. */
@Composable
internal fun GuestSheets(owner: HubOwner, machines: List<Machine>, page: (String) -> Unit) {
    val desk = owner.desk
    val picture by desk.links.picture.collectAsState()
    desk.sharing?.let { at ->
        key(at) { ShareSheet(owner, picture, at, titleOf(machines, at), page) }
    }
    desk.listing?.let { at -> key(at) { GuestSheet(desk, picture.guests.filter { it.at == at }) } }
}

/** The title of a session of this phone, while it is known. */
@Composable
internal fun titleOf(machines: List<Machine>, at: SessionAt?): String? {
    val machine = machines.find { it.entry.id == at?.connection } ?: return null
    val directory = key(at) { machine.shownDirectory() }
    return directory.session(checkNotNull(at).session)?.let(directory::sessionRow)?.title
}

@Composable
private fun ShareSheet(
    owner: HubOwner,
    picture: GuestPicture,
    at: SessionAt,
    title: String?,
    page: (String) -> Unit,
) {
    val desk = owner.desk
    val form = retain { ShareForm(desk) }
    val hubs by owner.computers.picture.collectAsState()
    val computer = owner.computerOf(at.connection)
    val made = form.made
    val ended = made?.ended?.collectAsState()?.value == true
    val obstacle =
        if (made != null || computer == null) null
        else picture.obstacle(computer, hubs, owner::nameOf)
    val dismiss = { desk.sharing = null }
    fun leave(to: String) {
        dismiss()
        page(to)
    }
    Sheet(if (made == null) "Let someone watch" else "Link for ${made.name}", dismiss) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = side)
                .padding(bottom = 8.dp),
            Arrangement.spacedBy(16.dp),
        ) {
            if (title != null)
                Text(
                    revealHidden(title),
                    inlineContent = marks,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodyMedium,
                )
            when {
                ended -> Text("This link has ended.")
                made != null -> MadeLinkText(made)
                obstacle != null -> Text(obstacle.text, Modifier.testTag("share-obstacle"))
                else ->
                    ShareFields(
                        form,
                        desk.names.used - picture.guests.map { it.name }.toSet(),
                        picture.atHub?.outside?.to,
                        picture.hub?.let(owner::nameOf) ?: "your hub",
                        { leave("hub-guests") },
                    )
            }
            form.problem?.let { GuestProblem(it) }
        }
        Row(Modifier.padding(horizontal = side).padding(top = 4.dp, bottom = 16.dp)) {
            when {
                made != null -> if (!ended) GiveLink(made)
                obstacle != null ->
                    Action(
                        obstacle.help.label,
                        "share-help",
                        enabled = !form.busy,
                        look = Look.FILLED,
                    ) {
                        when (obstacle.help) {
                            GuestHelp.SWITCH_ON -> form.switchOn()
                            GuestHelp.CONNECT -> leave("connections")
                            GuestHelp.GO_ON -> leave("hub-guests")
                            GuestHelp.CHOOSE_HUB,
                            GuestHelp.SEE_HUB -> leave("hub")
                        }
                    }
                else ->
                    Action(
                        if (form.busy) "Making the link…" else "Make link",
                        "share-make",
                        enabled = !form.busy && computer != null,
                        look = Look.FILLED,
                    ) {
                        computer?.let { form.make(it, at.session) }
                    }
            }
        }
    }
}

@Composable
private fun ShareFields(
    form: ShareForm,
    names: List<String>,
    to: GuestAudience?,
    hub: String,
    change: () -> Unit,
) {
    val keyboard = LocalSoftwareKeyboardController.current
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        OutlinedTextField(
            form.name,
            form::write,
            Modifier.fillMaxWidth().testTag("share-name"),
            enabled = !form.busy,
            label = { Text("Who is it for?") },
            placeholder = { Text("A name, for you alone") },
            isError = form.nameless,
            supportingText =
                if (!form.nameless) null
                else ({ Text("Give a name, so that you know later whose link it is.") }),
            singleLine = true,
            keyboardOptions =
                KeyboardOptions(KeyboardCapitalization.Words, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions { keyboard?.hide() },
        )
        val fitting = names.filter { it != form.name && it.startsWith(form.name.trim(), true) }
        if (fitting.isNotEmpty())
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (name in fitting.take(SUGGESTED)) Chip(
                    name,
                    "share-name-$name",
                    enabled = !form.busy,
                ) {
                    form.write(name)
                    keyboard?.hide()
                }
            }
    }
    Choice(
        "They see",
        GuestScope.entries,
        form.scope,
        !form.busy,
        {
            when (it) {
                GuestScope.NEW -> "From now on"
                GuestScope.ALL -> "The whole conversation"
            }
        },
    ) {
        form.scope = it
    }
    Choice(
        "For",
        GuestTime.entries,
        form.lasts,
        !form.busy,
        {
            when (it) {
                GuestTime.HOUR -> "An hour"
                GuestTime.DAY -> "A day"
                GuestTime.WEEK -> "A week"
            }
        },
    ) {
        form.lasts = it
    }
    FlowRow(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Text(opensFor(to ?: GuestAudience.HERE, hub), Modifier.testTag("share-opens"))
        if (to != null)
            Chip("Change", "share-change", label = "Change who can open it", onClick = change)
    }
    Quietly(
        "They can read along in a browser: what you write, the answers, and a line for each step. They cannot write, answer or open files."
    )
    Quietly(Guests.HIDING)
    Chip("More about guests", "share-guide", onClick = guideLink(GuidePage.GUESTS))
}

@Composable
private fun <T : Enum<T>> Choice(
    label: String,
    all: List<T>,
    chosen: T,
    enabled: Boolean,
    words: (T) -> String,
    choose: (T) -> Unit,
) =
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Quietly(label)
        Segments(
            all.map { Segment(words(it), "share-${it.name}") },
            chosen.ordinal,
            enabled = enabled,
            fit = true,
            stacks = true,
        ) {
            choose(all[it])
        }
    }

@Composable
internal fun Quietly(text: String, modifier: Modifier = Modifier) =
    Text(
        text,
        modifier,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun GuestProblem(text: String) =
    Text(
        text,
        Modifier.testTag("guest-problem").semantics { liveRegion = LiveRegionMode.Polite },
        color = MaterialTheme.colorScheme.error,
        style = MaterialTheme.typography.bodyMedium,
    )

@Composable
private fun MadeLinkText(made: MadeLink, listed: Boolean = false) {
    SelectionContainer {
        Text(
            made.address,
            Modifier.fillMaxWidth()
                .background(fillColor(), RoundedCornerShape(cardCorner))
                .padding(16.dp)
                .testTag("made-link"),
            fontFamily = FontFamily.Monospace,
            style = MaterialTheme.typography.bodyMedium,
        )
    }
    Quietly(
        "It is shown only now, and works in the first browser that opens it. If it gets lost, " +
            if (listed) "tap New link again."
            else "tap the eye at the top of the session and choose New link."
    )
}

@Composable
private fun GiveLink(made: MadeLink) {
    val context = LocalContext.current
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Action("Share", "made-share", look = Look.FILLED) { context.shareText(made.address) }
        Action("Copy", "made-copy") { context.copyText(made.address) }
    }
}

@Composable
private fun GuestSheet(desk: GuestDesk, guests: List<Guest>) {
    val acts = retain { GuestActs(desk) }
    Sheet("Who can look in", { desk.listing = null }) {
        Column(
            Modifier.weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = side)
                .padding(top = 8.dp, bottom = 20.dp)
        ) {
            if (guests.isEmpty()) Quietly("Nobody can look in now.")
            GuestRows(guests, acts)
        }
    }
}

/** People who can look in, each with the way to take that back. A [title] names their session. */
@Composable
internal fun GuestRows(
    guests: List<Guest>,
    acts: GuestActs,
    title: (@Composable (Guest) -> String)? = null,
) {
    val now = clock(CLOCK)
    acts.made?.let {
        Column(Modifier.padding(bottom = 12.dp), Arrangement.spacedBy(12.dp)) {
            Text("Link for ${it.name}", style = MaterialTheme.typography.bodyLarge)
            if (it.ended.collectAsState().value) Text("This link has ended.")
            else {
                MadeLinkText(it, listed = true)
                GiveLink(it)
            }
        }
    }
    acts.problem?.let { GuestProblem(it) }
    for (guest in guests) key(guest.id) { GuestRow(guest, acts, title?.invoke(guest), now) }
}

@Composable
private fun GuestRow(guest: Guest, acts: GuestActs, title: String?, now: Long) {
    val colors = LocalWhalesharkColors.current
    FlowRow(
        Modifier.fillMaxWidth()
            .heightIn(min = 56.dp)
            .padding(vertical = 8.dp)
            .testTag("guest-${guest.id}"),
        Arrangement.SpaceBetween,
        itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.padding(end = 16.dp).semantics(mergeDescendants = true) {}) {
            Text(guest.name, style = MaterialTheme.typography.bodyLarge)
            if (title != null) Text(revealHidden(title), inlineContent = marks, style = small())
            Text(
                guest.standing(now),
                color =
                    if (guest.watching) colors[ColorTokens.statusWorking]
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodyMedium,
            )
            Quietly(guest.ending(now))
            guest.problem?.let {
                Text(
                    it,
                    color = colors[ColorTokens.statusApprBadgeFg],
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (guest.link != null)
                Chip(
                    "New link",
                    "guest-renew-${guest.id}",
                    label = "New link for ${guest.name}",
                    enabled = acts.idle,
                ) {
                    acts.renew(guest)
                }
            Chip(
                "Take back",
                "guest-take-${guest.id}",
                label = "Take back the link of ${guest.name}",
                enabled = !acts.isBusy(guest),
            ) {
                acts.takeBack(guest)
            }
        }
    }
}

@Composable
private fun small() =
    MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurfaceVariant)

/** Stands in the head of a session while somebody can look in, with how many they are. */
internal fun guestAction(guests: List<Guest>, open: () -> Unit) =
    HeaderAction("guests") { shape -> GuestEye(guests, shape, open) }

@Composable
private fun GuestEye(guests: List<Guest>, shape: Shape, open: () -> Unit) {
    val count = guests.size
    val watched = guests.any { it.watching }
    val label =
        (if (count == 1) "1 guest" else "$count guests") +
            " can look in" +
            if (watched) ", watching now" else ""
    HeaderSurface(
        open,
        Modifier.height(touchTarget).widthIn(min = touchTarget),
        Modifier.testTag("session-guests").semantics {
            contentDescription = label
            role = Role.Button
        },
        enabled = true,
        shape,
        fillColor(),
        if (watched) LocalWhalesharkColors.current[ColorTokens.statusWorking]
        else MaterialTheme.colorScheme.onSurfaceVariant,
    ) {
        Row(
            Modifier.padding(horizontal = 12.dp),
            Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
            Alignment.CenterVertically,
        ) {
            Icon(LineIcons.eye, contentDescription = null, Modifier.size(iconSize))
            Text("$count", style = MaterialTheme.typography.labelLarge)
        }
    }
}

/** Marks the row of a session while somebody watches it. */
@Composable
internal fun WatchedMark(modifier: Modifier = Modifier) =
    Icon(
        LineIcons.eye,
        contentDescription = null,
        modifier.size(16.dp).testTag("row-watched"),
        tint = LocalWhalesharkColors.current[ColorTokens.statusWorking],
    )
