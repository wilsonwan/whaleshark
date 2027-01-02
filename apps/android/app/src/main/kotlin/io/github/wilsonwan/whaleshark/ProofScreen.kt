package io.github.wilsonwan.whaleshark

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ProofPicture
import io.github.wilsonwan.whaleshark.protocol.ProofShows
import io.github.wilsonwan.whaleshark.theme.LocalLookColors
import kotlinx.coroutines.withContext

private val mostNotes = 180.dp
private val side = 18.dp

/** The pins of the notes that belong to what shows now, and of the one being written. */
internal fun ProofReview.pins(shows: (Marked) -> Boolean): List<StagePin> {
    val box = open
    val waiting = notes.mapIndexedNotNull { index, waiting ->
        StagePin(index + 1, waiting.note) { change(waiting) }
            .takeIf { box?.changes?.id != waiting.id && shows(waiting.mark) }
    }
    return waiting + listOfNotNull(box?.let { StagePin(number, it.mark.note, open = null) })
}

/** The words that a person sees for where a note belongs. */
@Composable
internal fun PlaceLine(place: String) {
    if (place.isNotEmpty())
        Text(
            remember(place) { revealHidden(place.replaceFirstChar(Char::uppercase)) },
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            inlineContent = marks,
            style = MaterialTheme.typography.bodySmall,
        )
}

/** One proof of an agent over the conversation, to look at and to mark. */
@Composable
internal fun ProofScreen(review: ProofReview) {
    val proofs = review.machine.proofs
    BackHandler { proofs.close() }
    CompositionLocalProvider(
        LocalQuotes provides review.machine.quoteActions(review.session, proofs::close)
    ) {
        Page(
            remember(review) { revealHidden(review.proof.title).text },
            proofs::close,
            Modifier.testTag("proof-review"),
            bottom = { ReviewEnd(review) },
        ) {
            Column(Modifier.fillMaxSize().padding(top = 16.dp, bottom = 8.dp)) {
                when (val shows = review.proof.shows) {
                    ProofShows.Picture -> PictureReview(review, ProofPicture.PICTURE)
                    ProofShows.Comparison -> ComparisonReview(review)
                    is ProofShows.Prototype -> PrototypeReview(review, shows)
                    is ProofShows.Video -> VideoReview(review, shows)
                }
                if (review.open == null) NoteList(review)
            }
        }
    }
}

@Composable
private fun ColumnScope.PictureReview(review: ProofReview, which: ProofPicture) {
    val picture = review.picture(which)
    var known by remember(which) { mutableStateOf(review.machine.pictures.size(picture)) }
    val compares = review.proof.shows == ProofShows.Comparison
    ProofStage(
        known,
        picture.name,
        review.pins { (it.note.picture ?: ProofPicture.PICTURE) == which },
        Modifier.weight(1f).fillMaxWidth(),
        mark =
            if (known == null || review.sending) null
            else { x, y -> review.start(ProofNote(x, y, "", picture = which.takeIf { compares })) },
    ) {
        ProofImage(review, which, it) { size -> known = size }
    }
}

@Composable
private fun ColumnScope.ComparisonReview(review: ProofReview) {
    val sides = listOf(ProofPicture.BEFORE, ProofPicture.AFTER)
    Segments(
        listOf(Segment("Before", "proof-before"), Segment("After", "proof-after")),
        sides.indexOf(review.side),
        Modifier.padding(horizontal = side).padding(bottom = 12.dp),
        enabled = review.open == null,
    ) {
        review.side = sides[it]
    }
    PictureReview(review, review.side)
}

/** A picture of the proof. It is as large as [modifier] makes it. */
@Composable
internal fun ProofImage(
    review: ProofReview,
    which: ProofPicture,
    modifier: Modifier,
    drawn: (IntSize) -> Unit = {},
) {
    var attempt by remember(which) { mutableIntStateOf(0) }
    val drawing =
        review.machine.pictures.drawing(
            review.picture(which),
            PictureRoom(MAX_STILL_SIDE, MAX_STILL_SIDE),
            attempt,
        )
    LaunchedEffect(drawing) { if (drawing is Drawing.Shown) drawn(drawing.size) }
    Box(modifier, contentAlignment = Alignment.Center) {
        when (drawing) {
            is Drawing.Shown ->
                Image(
                    drawing.image,
                    contentDescription = null,
                    Modifier.fillMaxSize()
                        .clip(MaterialTheme.shapes.medium)
                        .testTag("proof-picture"),
                    contentScale = ContentScale.Fit,
                )
            is Drawing.Missing ->
                Column(
                    Modifier.padding(side),
                    Arrangement.spacedBy(8.dp),
                    Alignment.CenterHorizontally,
                ) {
                    MessageLine(drawing.words)
                    Action("Try again", "proof-again") { attempt++ }
                }
            Drawing.Waiting -> Waiting(shown = false)
        }
    }
}

@Composable
private fun ColumnScope.PrototypeReview(review: ProofReview, shows: ProofShows.Prototype) {
    val visuals = review.machine.visuals ?: return
    ShowVisuals(visuals)
    val visual = remember(visuals) { visuals.hold(shows.page, review.proof.title) }
    DisposableEffect(visuals, visual) {
        visuals.open(visual, reviewed = true)
        onDispose { if (visuals.full?.visual === visual) visuals.closeFull() }
    }
    Segments(
        listOf(Segment("Try it", "proof-try"), Segment("Mark it", "proof-mark")),
        if (review.marking) 1 else 0,
        Modifier.padding(horizontal = side).padding(bottom = 12.dp),
        enabled = review.open == null,
    ) {
        if (it == 0) review.tryOut() else review.mark()
    }
    val stage = Modifier.weight(1f).fillMaxWidth().padding(horizontal = side)
    val editing = review.open
    if (editing != null && (editing.changes != null || !review.marking)) {
        val still = editing.mark.still
        var drawing by remember(still) { mutableStateOf<Drawing>(Drawing.Waiting) }
        LaunchedEffect(still) {
            val saved =
                withContext(review.machine.worker) {
                    still?.await()?.let {
                        decodePicture(it, PictureRoom(MAX_STILL_SIDE, MAX_STILL_SIDE))
                    }
                }
            drawing =
                if (saved == null) Drawing.Missing(NOT_A_PICTURE)
                else Drawing.Shown(saved.bitmap.asImageBitmap(), saved.size)
        }
        when (val saved = drawing) {
            Drawing.Waiting -> Box(stage) { Waiting(false) }
            is Drawing.Missing -> Box(stage, Alignment.Center) { MessageLine(saved.words) }
            is Drawing.Shown ->
                ProofStage(
                    saved.size,
                    review.proof.title,
                    review.pins { false },
                    stage,
                    zooms = false,
                    mark = null,
                ) {
                    Image(saved.image, review.proof.title, it)
                }
        }
        return
    }
    val notice = visuals.notice(visual)
    if (notice != null) {
        Box(Modifier.weight(1f).padding(horizontal = side)) {
            VisualNotice(notice) { visuals.again(visual) }
        }
        return
    }
    val frame = visual.frame
    val shown = frame != null && visual.state == VisualState.SHOWN
    val background = LocalLookColors.current.sheet.toArgb()
    val viewport = review.prototypeSize
    ProofStage(
        size = viewport,
        review.proof.title,
        if (review.marking && shown && !visual.moving) review.prototypePins(frame, background)
        else emptyList(),
        stage,
        zooms = false,
        mark =
            if (!review.marking || !shown || review.sending) null
            else
                { x, y ->
                    review.start(ProofNote(x, y, ""), frame.picture(background)) {
                        frame.elementAt(x, y)
                    }
                },
    ) {
        BoxWithConstraints(it, contentAlignment = Alignment.Center) {
            val page =
                if (viewport == null) Modifier.fillMaxSize()
                else
                    with(LocalDensity.current) {
                        Modifier.requiredSize(viewport.width.toDp(), viewport.height.toDp())
                            .scale(constraints.maxWidth.toFloat() / viewport.width)
                    }
            LiveFrame(
                frame,
                page,
                visual.title,
                LocalQuotes.current.takeUnless { review.marking },
            )
            Waiting(shown)
        }
    }
}

@Composable
private fun ProofReview.prototypePins(frame: PageFrame, background: Int): List<StagePin> {
    val mark = latestPrototypeMark
    val previous = remember(frame) { mark }
    return key(frame, mark?.still, background) {
        val matching by
            produceState(emptyList<Marked>(), notes) {
                if (mark == null) return@produceState
                val current =
                    if (mark === previous) frame.picture(background) ?: return@produceState
                    else null
                value =
                    withContext(machine.worker) {
                        val file =
                            current?.let(::stillOf)
                                ?: mark.still?.await()
                                ?: return@withContext emptyList()
                        notes
                            .map { it.mark }
                            .filter {
                                it.view == mark.view && file.contentEquals(it.still?.await())
                            }
                    }
            }
        pins { it in matching }
    }
}

@Composable
private fun NoteList(review: ProofReview) {
    if (review.notes.isEmpty()) return
    Column(
        Modifier.fillMaxWidth()
            .padding(top = 8.dp)
            .heightIn(max = mostNotes)
            .verticalScroll(rememberScrollState())
            .testTag("proof-notes")
    ) {
        review.notes.forEachIndexed { index, waiting ->
            val note = waiting.note
            Row(
                Modifier.fillMaxWidth()
                    .clickable(!review.sending, "Change", Role.Button) {
                        note.picture?.let { review.side = it }
                        review.change(waiting)
                    }
                    .testTag("proof-note-${index + 1}")
                    .semantics(mergeDescendants = true) {}
                    .heightIn(min = touchTarget)
                    .padding(horizontal = side, vertical = 6.dp),
                Arrangement.spacedBy(12.dp),
                Alignment.CenterVertically,
            ) {
                Pin(index + 1)
                Column(Modifier.weight(1f)) {
                    Selectable(source = { "note ${index + 1} on “${review.proof.title}”" }) {
                        Text(
                            remember(note.text) { revealHidden(note.text) },
                            inlineContent = marks,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    PlaceLine(note.placeText())
                }
            }
        }
    }
}

/** The note being written, or the one button that ends the review. */
@Composable
private fun ReviewEnd(review: ProofReview) {
    val waitForEnd = LocalPhoneSettings.current.waitForEnd
    if (review.background.failed) MessageLine("Could not save the notes on this device.")
    val box = review.open
    if (box != null) return NoteField(review, box)
    // Work is taken as it is in a project only. Elsewhere the person answers in the chat.
    if (review.notes.isEmpty() && !review.sending && review.row?.mission == null) {
        review.failure?.let {
            Box(Modifier.padding(horizontal = side, vertical = 12.dp)) { MessageLine(it) }
        }
        return
    }
    val colors = markColors()
    val words =
        when {
            review.sending -> "Sending…"
            review.notes.isEmpty() -> "Take it"
            else -> "Send my notes"
        }
    Column(
        Modifier.fillMaxWidth().padding(horizontal = side, vertical = 12.dp),
        Arrangement.spacedBy(8.dp),
    ) {
        review.failure?.let { MessageLine(it) }
        Action(
            words,
            "proof-send",
            Modifier.fillMaxWidth(),
            enabled = !review.sending && !review.unreadable,
            look = Look.FILLED,
        ) {
            review.send(colors, waitForEnd) {
                if (review.machine.proofs.shown === review) review.machine.proofs.close()
            }
        }
    }
}

@Composable
private fun NoteField(review: ProofReview, box: NoteBox) {
    val focus = remember(box) { FocusRequester() }
    val number = review.number
    LaunchedEffect(box) { focus.requestFocus() }
    Column(Modifier.fillMaxWidth().testTag("proof-note-box").padding(bottom = 8.dp)) {
        val place = box.mark.note.copy(element = box.element).placeText()
        Box(Modifier.padding(horizontal = side)) { PlaceLine(place) }
        DictatedField(
            box,
            review.machine.pictures.connection,
            "proof-words",
            "What should be different here?",
            "What should be different here?",
            problem = box.problem,
            modifier = Modifier.focusRequester(focus),
        ) {
            Pin(number, Modifier.semantics { contentDescription = "Note $number" })
        }
        Row(
            Modifier.fillMaxWidth().padding(horizontal = side),
            Arrangement.spacedBy(8.dp, Alignment.End),
            Alignment.CenterVertically,
        ) {
            val changes = box.changes
            if (changes != null)
                Action("Remove", "proof-remove", look = Look.TONAL) { review.remove(changes) }
            Action("Cancel", "proof-cancel", look = Look.TONAL) { review.cancel() }
            Action(
                if (changes == null) "Add" else "Save",
                "proof-save",
                enabled =
                    !box.sendsWhenWritten &&
                        box.problem == null &&
                        (box.dictating || box.draft.text.isNotBlank()),
                look = Look.FILLED,
            ) {
                box.save()
            }
        }
    }
}
