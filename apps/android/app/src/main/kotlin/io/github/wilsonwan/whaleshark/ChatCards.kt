package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableStateSetOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.runtime.staticCompositionLocalOf
import io.github.wilsonwan.whaleshark.connection.MachineState.Connected
import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot
import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.ErrorCodes
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MissionAsk
import io.github.wilsonwan.whaleshark.protocol.Missions
import io.github.wilsonwan.whaleshark.protocol.RequestDetails
import io.github.wilsonwan.whaleshark.protocol.RequestOutcome
import io.github.wilsonwan.whaleshark.protocol.SessionRequest
import io.github.wilsonwan.whaleshark.protocol.ThreadMention
import io.github.wilsonwan.whaleshark.sessions.SessionResult
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

/** How long a card takes to fade away. */
internal const val CARD_FADE = 160

/** The project counts what waits a moment after a session began or ended to wait. */
private const val COUNT_SETTLES = 250L
private const val MOST_READS = 4
private const val TRIES = 3
private const val TRY_AGAIN = 1_000L

internal enum class CardStage {
    OPEN,
    /** Put away here by the person. */
    LATER,
    /** A question that is over. */
    DONE,
    /** Over, and gone in a moment. */
    LEAVING,
}

/** What a card is about and how it stands. */
@Immutable
internal data class CardFace(
    val place: CardPlace,
    val stage: CardStage,
    /** The thread it is about, with its own session. */
    val thread: ThreadMention?,
    /** The session that asks, or for an ask the one that it is about. */
    val session: String?,
    /** The title of that session. */
    val title: String?,
    val request: SessionRequest? = null,
    val ask: MissionAsk? = null,
    val kept: KeptCard? = null,
) {
    val subagent
        get() = request != null && thread != null && session != thread.session

    val waits
        get() = stage == CardStage.OPEN || stage == CardStage.LATER
}

/** What the person answered to an ask of the coordinator, until it is taken. */
@Immutable
internal class AskAnswer(
    val pressed: String?,
    val failure: String?,
    /** What was pressed and could not be sent. */
    val unsent: String? = null,
)

/** What the cards of all chats of one connection share while the app runs. */
internal class CardBook(private val machine: MachineSessions, val kept: KeptCards) {
    /** The questions that are over, by the key of their card. */
    val records = mutableStateMapOf<String, ItemContent.Request>()

    /** What open requests ask for, as last read. Never that of a secret. */
    val known = mutableStateMapOf<String, RequestDetails>()

    /** The answered cards that the person opened. */
    val opened = mutableStateSetOf<String>()
    private val slots = Semaphore(MOST_READS)
    private val reading = mutableSetOf<String>()

    /** The cards of the chat that is open. */
    var chat by mutableStateOf<ChatCards?>(null)

    /**
     * The chat that a notice led to, where what asks for a folder is shown even if it was put away.
     */
    var unfolds by mutableStateOf<String?>(null)

    fun learn(key: String, details: RequestDetails) {
        if (details !is RequestDetails.Secret) known[key] = details
    }

    /** Reads how the question of [card] ended, once. [gone] is called when nothing says so. */
    fun read(card: KeptCard, gone: () -> Unit) {
        val key = card.key
        val session = card.session ?: return
        val connection = machine.connection ?: return
        if (key in records || !reading.add(key)) return
        machine.scope.launch {
            try {
                slots.withPermit { read(card, session, connection, gone) }
            } finally {
                reading -= key
            }
        }
    }

    private suspend fun read(
        card: KeptCard,
        session: String,
        connection: Connected,
        gone: () -> Unit,
    ) {
        repeat(TRIES) { tried ->
            val page =
                when (val read = machine.actions.timelinePage(connection, session, card.seq + 1)) {
                    is SessionResult.Success -> read.value
                    is SessionResult.Failure -> {
                        if (read.code == ErrorCodes.NOT_FOUND) gone()
                        return
                    }
                }
            val content = page.items.lastOrNull { it.seq == card.seq }?.content
            if (content == ItemContent.Unknown) return
            val record =
                (content as? ItemContent.Request)?.takeIf {
                    it.request == card.id && it.details is RequestDetails.Questions
                } ?: return gone()
            if (record.outcome != RequestOutcome.OPEN || tried == TRIES - 1) {
                records[card.key] = record
                known -= card.key
                return
            }
            delay(TRY_AGAIN)
        }
    }
}

/**
 * What waits for the person in the chat of the project [mission], and the questions that waited
 * there. Each card reads only its own state, and the rows read only the [places].
 */
@Stable
internal class ChatCards(
    val machine: MachineSessions,
    val chat: String,
    val mission: String,
    val open: (String) -> Unit,
) {
    val book = machine.cards
    val desk
        get() = machine.missions.desk(mission)

    private val faces = LinkedHashMap<String, MutableState<CardFace>>()
    private val rests = mutableMapOf<String, CardRest>()
    private val held = mutableMapOf<String, Pair<ComposerState, () -> Unit>>()
    private val answered = mutableSetOf<String>()
    val answers = mutableStateMapOf<String, AskAnswer>()

    var places by mutableStateOf(emptyList<CardPlace>())
        private set

    /** What asks for a folder, which stands above the message box. The longest waiting is first. */
    var folders by mutableStateOf(emptyList<CardFace>())
        private set

    var connection by mutableStateOf(machine.connection)
        private set

    /** The connection for reading, even while a pause leaves no [connection] for answers. */
    var reading by mutableStateOf(machine.connection)
        private set

    var epoch by mutableStateOf<String?>(null)
        private set

    /** Whether the directory says that the coordinator asks for something. */
    var mayHaveAsks by mutableStateOf(false)
        private set

    /** Whether the project is read for what the coordinator asks. */
    var readsAsks by mutableStateOf(false)

    /** The sessions whose open card is on the page now. */
    var onScreen by mutableStateOf(emptySet<String>())

    /** Whether the end of the chat is on the screen, where a new card comes. */
    var atEnd: () -> Boolean = { false }

    /** Whether the person moves the page now. */
    var scrolls: () -> Boolean = { false }

    /** Takes how much a card grew and where its top was before. */
    var sized: (key: String, grown: Int, from: Float) -> Unit = { _, _, _ -> }

    /** Hears that a card is about to change its height as a whole, before the page is laid out. */
    var turns: (key: String) -> Unit = {}

    /** How high the part of the page is that the chat has. */
    var room: () -> Int = { 0 }

    /** The card that the person writes in. */
    var writing by mutableStateOf<String?>(null)

    /** The cards that were there when the chat was opened are not told as new. */
    private var before: Set<String>? = null

    fun face(key: String): State<CardFace>? = faces[key]

    fun rest(key: String) = rests.getOrPut(key) { CardRest() }

    /**
     * Whether a screen reader should hear of the card, which is asked once for each. One [inChat]
     * has to be on the screen for that.
     */
    fun announces(key: String, inChat: Boolean = true): Boolean {
        val known = before ?: return false
        if (key in known || inChat && !atEnd()) return false
        before = known + key
        return true
    }

    /** Keeps the request of the card answerable until the card or the chat is gone. */
    fun hold(key: String, controls: ComposerState) {
        val before = held[key]
        if (before?.first === controls) return
        held[key] = controls to controls.showBeside()
        before?.second?.invoke()
    }

    fun release() {
        held.keys.toList().forEach(::letGo)
        onScreen = emptySet()
        writing = null
    }

    private fun letGo(key: String) {
        held.remove(key)?.second?.invoke()
    }

    fun requestsOnScreen() = onScreen.map { NoticeDestination(machine.machineId, it) }

    /** Whether the request that a notice is about has a card here in a moment. */
    fun brings(notice: NoticeDestination) =
        notice == NoticeDestination(machine.machineId, notice.id) && comes(notice.id)

    private fun comes(id: String): Boolean {
        val directory = machine.link.directory.snapshot.value
        val request = directory.session(id)?.let { it.data as? EntityData.Session }?.request
        return request != null &&
            id != chat &&
            cardKey(id, request.id) !in faces &&
            directory.missionOf(id)?.mission == mission &&
            directory.mission(mission)?.archivedAt == null &&
            atEnd()
    }

    private fun mention(
        directory: DirectorySnapshot,
        part: String?,
        title: String? = null,
    ): ThreadMention? {
        if (part == null) return null
        val thread = directory.threadOf(mission, part)
        return ThreadMention(part, thread?.session, thread?.title ?: title.orEmpty())
    }

    fun observe() {
        if (!book.kept.ready) return
        val directory = machine.shownDirectory()
        val live = machine.link.directory.snapshot.value.cursor != null
        val row = directory.mission(mission)
        reading = machine.connection
        connection = reading.takeIf { row?.pausedAt == null }
        epoch = machine.link.directory.snapshot.value.cursor?.epoch
        val waiting = directory.waitingIn(mission)
        val active = row != null && row.archivedAt == null
        mayHaveAsks = row != null && active && (row.hasAsks || row.needsYou > waiting.size)
        val detail = desk.detail
        val asks = detail?.asks.orEmpty()
        if (book.unfolds == chat && detail != null && readsAsks) {
            book.unfolds = null
            val wanted = asks.filter { it.folder != null }.map { cardKey(null, it.id) }
            val rest = book.kept.on(machine.machineId, chat).filter { it.key !in wanted }
            book.kept.keep(machine.machineId, chat, rest)
        }
        val kept = book.kept.on(machine.machineId, chat)
        val away = kept.filter { it.away }.mapTo(HashSet()) { it.key }
        val next = LinkedHashMap<String, CardFace>()
        val asking = HashSet<String>()
        for ((id, session, of) in waiting) {
            val request = session.request
            if (id == chat || request == null) continue
            val key = cardKey(id, request.id)
            asking += key
            if (!active) continue
            val part = session.mission?.part ?: of.part
            next[key] =
                CardFace(
                    CardPlace(key, request.at, part),
                    if (key in away) CardStage.LATER else CardStage.OPEN,
                    mention(directory, part, session.title),
                    id,
                    session.title,
                    request,
                )
        }
        if (detail != null && active && readsAsks) {
            val parts = if (asks.isEmpty()) emptyMap() else detail.partsAsked(directory)
            for (ask in asks) {
                if (ask.id in answered) continue
                val key = cardKey(null, ask.id)
                val thread = mention(directory, parts[ask.id])
                val about =
                    ask.session?.takeIf { directory.session(it) != null }
                        ?: thread?.session?.takeIf { directory.session(it) != null }
                next[key] =
                    CardFace(
                        CardPlace(key, ask.at, thread?.id, ask = true),
                        if (key in away) CardStage.LATER else CardStage.OPEN,
                        thread,
                        about,
                        null,
                        ask = ask,
                    )
            }
        }
        for (card in kept) if (card.question && card.key !in asking)
            next[card.key] =
                CardFace(
                    CardPlace(card.key, card.at, card.thread, open = false, told = card.told),
                    if (!live && card.away) CardStage.LATER else CardStage.DONE,
                    mention(directory, card.thread),
                    card.session,
                    card.session?.let { directory.session(it)?.data as? EntityData.Session }?.title,
                    kept = card,
                )
        remember(kept, next, asking, live, asks.takeIf { readsAsks && detail != null }, row)
        leave(next, active)
        show(next)
        if (before == null && live) before = next.keys.toSet()
    }

    /** Keeps the questions that have a card now, and of what was put away only what still waits. */
    private fun remember(
        kept: List<KeptCard>,
        next: Map<String, CardFace>,
        asking: Set<String>,
        live: Boolean,
        asks: List<MissionAsk>?,
        row: EntityData.Mission?,
    ) {
        if (!live) return
        val none = row?.needsYou == 0L && !mayHaveAsks
        val open = asks?.map { it.id } ?: if (none) emptyList() else null
        val stays = kept.filter { card ->
            when {
                card.question -> true
                card.session != null -> card.key in asking
                else -> open == null || card.id in open
            }
        }
        val known = kept.mapTo(HashSet()) { it.key }
        val new = next.values.filter { it.request?.kind == "question" && it.place.key !in known }
        book.kept.keep(machine.machineId, chat, stays + new.map { it.toKeep() })
    }

    /** Keeps what gave each open question its place in the [rows], where it stays once answered. */
    fun keepPlaces(rows: List<ConversationRow>) {
        val places = rows.filter { it.card?.open == true }.associate { it.key to it.stand?.told }
        book.kept.keepPlaces(machine.machineId, chat, places)
    }

    private fun CardFace.toKeep() =
        if (request != null)
            KeptCard(
                request.id,
                session,
                request.at,
                request.seq,
                place.thread,
                question = request.kind == "question",
            )
        else KeptCard(checkNotNull(ask).id, null, place.at, thread = place.thread)

    private fun leave(next: MutableMap<String, CardFace>, active: Boolean) {
        for ((key, state) in faces) {
            val face = state.value
            if (key in next) continue
            if (active && face.stage == CardStage.OPEN) {
                next[key] = face.copy(stage = CardStage.LEAVING)
                machine.scope.launch {
                    delay(CARD_FADE.toLong())
                    if (faces[key]?.value?.stage == CardStage.LEAVING) {
                        faces.remove(key)
                        observe()
                    }
                }
            } else if (face.stage == CardStage.LEAVING) next[key] = face
            if (active) face.ask?.let { giveBack(it) }
        }
    }

    /** Puts what was written for an ask that ended without it into the box of the chat. */
    private fun giveBack(ask: MissionAsk) {
        val words = desk.unsentFor(ask.id)?.trim() ?: return
        machine.scope.launch {
            machine.drafts.giveBack(
                DraftKey(machine.machineId, chat),
                Draft(words),
                "The question no longer waits for an answer. What you wrote is in the box.",
                failed = false,
            )
        }
    }

    private fun show(next: Map<String, CardFace>) {
        for (key in faces.keys - next.keys) {
            faces.remove(key)
            rests.remove(key)
            answers.remove(key)
        }
        for ((key, face) in next) {
            val state = faces.getOrPut(key) { mutableStateOf(face) }
            if (state.value.stage != face.stage) rest(key).begin()
            state.value = face
            if (!face.waits) letGo(key)
            if (face.stage == CardStage.LEAVING) book.known.remove(key)
        }
        for (key in held.keys - next.keys) letGo(key)
        val (above, among) = next.values.partition { it.ask?.folder != null }
        places = among.map { it.place }
        folders = above.filter { it.waits }.sortedBy { it.place.at }
    }

    /** Puts the card away on this phone, or takes it out again. Nothing is sent. */
    fun putAway(face: CardFace, away: Boolean) {
        val key = face.place.key
        val kept = book.kept.on(machine.machineId, chat)
        val card = kept.find { it.key == key }
        val next =
            when {
                card == null -> kept + face.toKeep().copy(away = away)
                card.question || away -> kept.map { if (it === card) it.copy(away = away) else it }
                else -> kept - card
            }
        book.kept.keep(machine.machineId, chat, next)
        observe()
    }

    fun read(card: KeptCard) =
        book.read(card) {
            val kept = book.kept.on(machine.machineId, chat)
            book.kept.keep(machine.machineId, chat, kept.filter { it.key != card.key })
            observe()
        }

    /** Answers an ask with [text], or only closes it without one. [pressed] is the choice. */
    fun answer(ask: MissionAsk, text: String?, pressed: String?) {
        val desk = desk
        if (machine.connection == null || desk.busy || ask.id in answered) return
        if (machine.missions.pauses.of(mission).holds) return
        val key = cardKey(null, ask.id)
        answers[key] = AskAnswer(pressed ?: "", null)
        desk.answer(ask.id, text, { answers[key] = AskAnswer(null, it, pressed) }) {
            answered += ask.id
            observe()
        }
    }

    /** Allows the folder at [path] for the thread of the [ask], or says no with null. */
    fun answerFolder(ask: MissionAsk, path: String?, worktree: Boolean?) {
        val desk = desk
        if (machine.connection == null || desk.busy || ask.id in answered) return
        val key = cardKey(null, ask.id)
        answers[key] = AskAnswer(path.orEmpty(), null)
        val call = Missions.answerFolder(mission, ask.id, path, worktree)
        desk.act(call, { answers[key] = AskAnswer(null, it) }) {
            answered += ask.id
            observe()
        }
    }
}

private data class WaitingSession(
    val id: String,
    val session: EntityData.Session,
    val of: MissionOf,
)

/** The sessions of the project [mission] with a request, also that of its coordinator. */
private fun DirectorySnapshot.waitingIn(mission: String): List<WaitingSession> =
    entities.values.mapNotNull { entity ->
        val session = entity.data as? EntityData.Session ?: return@mapNotNull null
        if (session.request == null || !ThreadSession(entity.id, session).asks)
            return@mapNotNull null
        missionOf(entity.id)
            ?.takeIf { it.mission == mission }
            ?.let { WaitingSession(entity.id, session, it) }
    }

/** The cards of the chat with a coordinator, or null in every other conversation. */
internal val LocalChatCards = staticCompositionLocalOf<ChatCards?> { null }

/** Follows what waits in the project [mission] while its [chat] is open. */
@Composable
internal fun rememberChatCards(
    machine: MachineSessions,
    chat: String,
    mission: String?,
    openSession: ((String) -> Unit)?,
): ChatCards? {
    if (mission == null) return null
    val open by rememberUpdatedState(openSession)
    val cards =
        remember(machine, chat, mission) {
            ChatCards(machine, chat, mission) { open?.invoke(it) }.also { it.observe() }
        }
    DisposableEffect(cards) {
        cards.book.chat = cards
        onDispose {
            if (cards.book.chat === cards) cards.book.chat = null
            cards.release()
        }
    }
    LaunchedEffect(cards) {
        combine(
                machine.link.directory.snapshot,
                machine.link.state,
                snapshotFlow {
                    listOf(
                        cards.desk.detail,
                        cards.readsAsks,
                        cards.book.kept.ready,
                        cards.book.unfolds,
                    )
                },
            ) { _, _, _ ->
            }
            .collect { cards.observe() }
    }
    LaunchedEffect(cards, cards.mayHaveAsks) {
        delay(COUNT_SETTLES)
        cards.readsAsks = cards.mayHaveAsks
    }
    val reads = cards.readsAsks && cards.reading != null
    DisposableEffect(cards, reads) {
        val close = if (reads) machine.missions.open(mission) else null
        onDispose { close?.invoke() }
    }
    return cards
}

/**
 * Lets the [cards] know the page: which of them are on it, and whether it [rests] at its end. A
 * card that changes its height moves nothing else that is read.
 */
@Composable
internal fun FollowCards(
    cards: ChatCards,
    list: LazyListState,
    rows: List<ConversationRow>,
    rests: Boolean,
    showEnd: () -> Unit,
    keepPlace: (Float, Float) -> Unit,
) {
    val atEnd by rememberUpdatedState(rests)
    val shown by rememberUpdatedState(rows)
    val show by rememberUpdatedState(showEnd)
    val keep by rememberUpdatedState(keepPlace)
    DisposableEffect(cards, list) {
        cards.atEnd = { atEnd }
        cards.scrolls = { list.isScrollInProgress }
        cards.room = { list.layoutInfo.viewportSize.height }
        cards.sized = { key, grown, from ->
            if (cards.writing == key) Unit else if (atEnd) show() else keep(grown.toFloat(), from)
        }
        cards.turns = { key -> if (!atEnd) list.keepsBelow(key, shown) }
        onDispose { cards.atEnd = { false } }
    }
    LaunchedEffect(cards, list) {
        snapshotFlow {
            val info = list.layoutInfo
            info.visibleItemsInfo
                .filter { it.contentType == RowPart.CARD && it.offset < info.viewportEndOffset }
                .mapNotNullTo(HashSet()) { item ->
                    cards
                        .face(item.key as String)
                        ?.value
                        ?.takeIf { it.stage == CardStage.OPEN && it.request != null }
                        ?.session
                }
        }
            .collect { cards.onScreen = it }
    }
}

/**
 * Keeps what is read below the card [key] in its place when the card is the first row on the page.
 * The list would keep the top of the card, which is above the page.
 */
private fun LazyListState.keepsBelow(key: String, rows: List<ConversationRow>) =
    Snapshot.withoutReadObservation {
        val seen = layoutInfo.visibleItemsInfo.filter { it.index >= firstVisibleItemIndex }
        val card = seen.firstOrNull()?.takeIf { it.key == key && it.offset < 0 }
        val read = seen.getOrNull(1)
        val place = rows.indexOfFirst { it.key == read?.key }
        if (card != null && read != null && place >= 0) requestScrollToItem(place, -read.offset)
    }
