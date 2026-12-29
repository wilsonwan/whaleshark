package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp

internal const val OVERVIEW_TITLE = "Overview"

private val besideFrom = DpSize(720.dp, 480.dp)

/** From this width on the list of projects stays beside a chat and its overview. */
private val withListFrom = 1000.dp
private const val OVERVIEW_SHARE = 0.4f
private val overviewWidths = 288.dp..480.dp
private val conversationAtLeast = 340.dp
private val besideList = ListBeside(leaves = 648.dp, usual = 288.dp, taken = ::overviewWidth)
private val overList = besideList.copy(covered = true)

/** Whether a window has room for the overview of a project beside the conversation. */
internal fun DpSize.fitsOverviewBeside() = width >= besideFrom.width && height >= besideFrom.height

/** What the overview takes of the [room] that it shares with the conversation. */
internal fun overviewWidth(room: Dp): Dp = (room * OVERVIEW_SHARE).coerceIn(overviewWidths)

/** What the list has to respect in a [window] with an overview beside the conversation. */
internal fun listBesideOverview(window: Dp) = if (window < withListFrom) overList else besideList

internal data class OverviewRoom(val list: Dp, val conversation: Dp, val overview: Dp)

/**
 * How list, conversation and overview share a [window], or null when they cannot. The person gave
 * the list the width [stored], which is 0 until then.
 */
internal fun overviewRoom(window: DpSize, stored: Dp, hidden: Boolean): OverviewRoom? {
    if (!window.fitsOverviewBeside()) return null
    val beside = listBesideOverview(window.width)
    val list = if (hidden || beside.covered) 0.dp else beside.width(window.width, stored)
    val room = window.width - railWidth - list
    val overview = overviewWidth(room)
    return OverviewRoom(list, room - overview, overview)
}

/** Whether the overview is open in a window of the [width], also if the person never chose. */
internal fun KeptOverviews.shows(machine: String, project: String, width: Dp): Boolean =
    loaded && (open(machine, project) ?: (width >= withListFrom))

/** The project whose overview can stand beside one of its sessions. */
internal data class ChatOfProject(
    val connection: String,
    val mission: String,
    /** The session of the coordinator. */
    val chat: String,
    /** The session on the screen, or the one that it is a subagent of. */
    val session: String,
) {
    val key = "$connection/$mission"
}

/** The project of the [session], or null while it has no chat. */
internal fun HomeSource.projectOf(session: String): ChatOfProject? {
    val of = directory.missionOf(session) ?: return null
    val chat = directory.chatOf(of.mission) ?: return null
    return ChatOfProject(id, of.mission, chat, of.session)
}

/** What the button of the overview needs in a window with room for both. */
internal class OverviewSwitch(
    val focus: FocusRequester,
    /** Null while the overview is closed. */
    val close: (() -> Unit)?,
)

/** Null where the overview is a page of its own. */
internal val LocalOverviewSwitch = compositionLocalOf<OverviewSwitch?> { null }

/** The overview as it stands beside the [session], which is one of the project. */
internal class OverviewPane(val session: String, val close: () -> Unit)

/** Where the focus goes when the overview beside a conversation is closed. */
@Stable
internal class OverviewFocus {
    val button = FocusRequester()
    internal val conversation = FocusRequester()
    internal var takes by mutableStateOf(false)
    internal var had by mutableStateOf(false)

    /** The conversation has no button for the overview unless it is the [chat]. */
    fun leave(chat: Boolean) {
        if (chat) button.requestFocus() else takes = true
    }
}

/** The conversation can only take the focus while the overview gives it back. */
@Composable
internal fun Modifier.takesFocus(focus: OverviewFocus): Modifier {
    if (!focus.takes) return this
    LaunchedEffect(focus) { focus.conversation.requestFocus() }
    return onFocusChanged {
            if (it.isFocused) focus.had = true
            else if (focus.had) {
                focus.had = false
                focus.takes = false
            }
        }
        .focusRequester(focus.conversation)
        .focusable()
        .semantics { contentDescription = "Conversation" }
}

/** Makes a screen reader go through the parts of the window from the left while they are [on]. */
internal fun Modifier.readInOrder(place: Int, on: Boolean) =
    if (!on) this
    else
        semantics {
            isTraversalGroup = true
            traversalIndex = place.toFloat()
        }

/** Tells of each press before anything on the screen gets it. */
internal fun Modifier.onAnyPress(press: () -> Unit) =
    pointerInput(press) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, PointerEventPass.Initial)
            press()
        }
    }

/** Holds the overview at the right of the conversation, in the room that both share. */
@Composable
internal fun OverviewSide(
    modifier: Modifier,
    floating: FloatingPlace,
    content: @Composable () -> Unit,
) {
    Box(
        modifier
            .layout { child, constraints ->
                val width = overviewWidth(constraints.maxWidth.toDp()).roundToPx()
                val pane = child.measure(constraints.copy(minWidth = width, maxWidth = width))
                layout(width, pane.height) { pane.place(0, 0) }
            }
            .readInOrder(3, on = true)
            .semantics { paneTitle = OVERVIEW_TITLE }
            .testTag("overview-beside")
    ) {
        CompositionLocalProvider(
            LocalGround provides Ground.CARD,
            LocalFloatingPlace provides floating,
            content = content,
        )
    }
}

/** The overview of [project], or the [page] that is open in it. */
@Composable
internal fun OverviewOf(
    project: ChatOfProject,
    source: HomeSource,
    page: String?,
    pane: OverviewPane,
    actions: MissionActions,
    show: (String?) -> Unit,
) =
    key(source.id, source.sessions?.made, project.mission) {
        if (page != null) actions.automation(page)
        else
            OverChat(
                OVERVIEW,
                source,
                project.chat,
                back = null,
                { actions.openSession(source.id, it) },
                show,
                overviews = actions.overviews,
                openAutomation = actions.openAutomation,
                pane = pane,
            )
    }

/** Whether a page can stand at several places, one at a time, and keeps its state at each. */
internal val LocalPageMoves = staticCompositionLocalOf { false }

/**
 * Compose finds a saved value by its place in the tree, which counts from the nearest movable
 * content. So the values in [content] are found again when what is around it is different.
 */
@Composable
internal fun FoundAnywhere(content: @Composable () -> Unit) {
    val root = remember { movableContentOf<@Composable () -> Unit> { it() } }
    root(content)
}

/**
 * Keeps the state of what is shown at one of several places at a time. Where something is asked for
 * while another place still has it, it appears once that place has let it go.
 */
@Stable
private class OneAtATime(private val states: SaveableStateHolder) : SaveableStateHolder {
    private val there = mutableStateMapOf<Any, Any>()

    @Composable
    override fun SaveableStateProvider(key: Any, content: @Composable () -> Unit) {
        val place = remember(key) { Any() }
        val taken = there[key]
        if (taken != null && taken !== place) return
        DisposableEffect(key, place) {
            there[key] = place
            onDispose { if (there[key] === place) there.remove(key) }
        }
        states.SaveableStateProvider(key) {
            CompositionLocalProvider(LocalPageMoves provides true) { FoundAnywhere(content) }
        }
    }

    override fun removeState(key: Any) = states.removeState(key)
}

@Composable
internal fun rememberOverviewStates(): SaveableStateHolder {
    val states = rememberSaveableStateHolder()
    return remember(states) { OneAtATime(states) }
}
