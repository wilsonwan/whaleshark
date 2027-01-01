package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.coerceAtMost
import androidx.compose.ui.unit.coerceIn
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.Attachment
import io.github.wilsonwan.whaleshark.protocol.AttachmentKind
import io.github.wilsonwan.whaleshark.protocol.ChangeEnd
import io.github.wilsonwan.whaleshark.protocol.GitSide
import io.github.wilsonwan.whaleshark.protocol.ImageSource

/**
 * The pictures of the [session] a message is in. It hears by how many pixels one of them [grew],
 * and where in the window that one starts.
 */
@Stable
internal class SessionPictures(
    val store: PictureStore,
    val session: String,
    val grew: (grown: Float, from: Float) -> Unit,
) {
    fun sent(message: String, attachment: Attachment) =
        Picture(ImageSource.Sent(session, message, attachment.id), attachment.name)

    fun of(source: MarkdownSource, block: MarkdownBlock.Picture) =
        Picture(ImageSource.Reply(session, source.itemAt(block.at), block.address), block.name)
}

/** Null where a message stands without its session, and where the server cannot give pictures. */
internal val LocalSessionPictures = compositionLocalOf<SessionPictures?> { null }

private val smallHeight = 200.dp
private val smallWaiting = 150.dp
private val tile = 88.dp
private val replyHeight = 320.dp
private val replyWaiting = 180.dp

private fun Density.room(width: Dp, height: Dp, fill: Boolean = false) =
    PictureRoom(width.roundToPx().coerceAtLeast(1), height.roundToPx().coerceAtLeast(1), fill)

/** The place for a picture of [size] in [most], never larger than its file gives it. */
internal fun fitted(size: IntSize, most: DpSize): DpSize {
    val part = minOf(most.width / size.width.dp, most.height / size.height.dp, 1f)
    val least = touchTarget
    return DpSize(
        (size.width.dp * part).coerceIn(least, maxOf(most.width, least)),
        (size.height.dp * part).coerceIn(least, maxOf(most.height, least)),
    )
}

@Composable
private fun PictureBox(
    drawing: Drawing,
    label: String,
    scale: ContentScale,
    modifier: Modifier,
    open: () -> Unit,
) {
    val spoken = remember(label) { revealHidden(label).text }
    val ground = MaterialTheme.colorScheme.surfaceContainerHighest
    val covered = drawing is Drawing.Shown && !drawing.image.hasAlpha
    Box(
        modifier
            .clip(MaterialTheme.shapes.medium)
            .then(if (covered) Modifier else Modifier.background(ground))
            .clickable(onClickLabel = "Open", role = Role.Image, onClick = open)
            .semantics { contentDescription = spoken }
            .testTag("picture")
    ) {
        if (drawing is Drawing.Shown)
            Image(
                drawing.image,
                contentDescription = null,
                Modifier.fillMaxSize().testTag("picture-image"),
                contentScale = scale,
            )
    }
}

/** The pictures the person sent. One whose file is gone is a line of text. */
@Composable
internal fun SentPictures(
    pictures: SessionPictures,
    message: String,
    sent: List<Attachment>,
) {
    val store = pictures.store
    val all = remember(pictures, message, sent) { sent.map { pictures.sent(message, it) } }
    val density = LocalDensity.current
    @Composable
    fun Sent(index: Int, room: PictureRoom, modifier: @Composable (Drawing) -> Modifier) {
        val picture = all[index]
        val drawing = store.drawing(picture, room)
        if (drawing is Drawing.Missing) Revealed(sent[index].description())
        else
            PictureBox(
                drawing,
                "Picture you sent, ${picture.name}",
                ContentScale.Crop,
                modifier(drawing),
            ) {
                store.view(all, picture)
            }
    }
    if (all.size == 1)
        BoxWithConstraints {
            val widest = maxWidth
            Sent(0, with(density) { room(widest, smallHeight) }) {
                val size = store.size(all[0])
                val width =
                    if (size == null) smallWaiting
                    else smallHeight * (size.width.toFloat() / size.height)
                Modifier.height(smallHeight).width(width.coerceIn(touchTarget, widest))
            }
        }
    else
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            for (index in all.indices) Sent(index, with(density) { room(tile, tile, true) }) {
                Modifier.size(tile)
            }
        }
}

@Composable
internal fun AnswerAttachments(files: List<Attachment>, item: String?, pictures: SessionPictures?) {
    if (files.isEmpty()) return
    val images =
        remember(files, item, pictures) {
            if (item == null || pictures == null) emptyMap()
            else
                files
                    .filter { it.kind == AttachmentKind.IMAGE }
                    .associateWith {
                        pictures.sent(item, it)
                    }
        }
    val room = with(LocalDensity.current) { room(tile, tile, true) }
    for (file in files) {
        val description = file.description()
        val picture = images[file]
        if (pictures == null || picture == null) {
            Revealed(description)
            continue
        }
        val drawing = pictures.store.drawing(picture, room)
        if (drawing is Drawing.Missing) Revealed(description)
        else
            Row(
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                PictureBox(drawing, description, ContentScale.Crop, Modifier.size(tile)) {
                    pictures.store.view(images.values.toList(), picture)
                }
                Box(Modifier.clearAndSetSemantics {}) { Revealed(description) }
            }
    }
}

/**
 * A picture of [all] that an agent put into a message, or [otherwise] when it cannot be shown. The
 * computer may refuse one while the message is still [streaming], so it is asked again at the end.
 */
@Composable
internal fun ReplyPicture(
    pictures: SessionPictures,
    all: List<Picture>,
    picture: Picture,
    alt: String,
    streaming: Boolean,
    otherwise: @Composable () -> Unit,
) {
    val store = pictures.store
    val density = LocalDensity.current
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val most = DpSize(maxWidth, replyHeight)
        val room = with(density) { room(most.width, most.height) }
        val drawing = store.drawing(picture, room, if (streaming) 0 else 1)
        if (drawing is Drawing.Missing && !streaming) return@BoxWithConstraints otherwise()
        val place =
            store.size(picture)?.let { fitted(it, most) } ?: DpSize(most.width, replyWaiting)
        var last by remember(picture) { mutableStateOf(place.height) }
        val from = remember { mutableFloatStateOf(0f) }
        LaunchedEffect(place.height) {
            if (last != place.height)
                pictures.grew(with(density) { (place.height - last).toPx() }, from.floatValue)
            last = place.height
        }
        PictureBox(
            drawing,
            "Picture, ${alt.ifBlank { picture.name }}",
            ContentScale.Fit,
            Modifier.size(place).onGloballyPositioned {
                from.floatValue = it.positionInWindow().y
            },
        ) {
            store.view(all, picture)
        }
    }
}

/** A picture of a file, as wide as there is room, or [otherwise] when it cannot be shown. */
@Composable
internal fun FilePicture(
    store: PictureStore,
    all: List<Picture>,
    picture: Picture,
    label: String,
    modifier: Modifier = Modifier,
    otherwise: @Composable (words: String) -> Unit,
) {
    val density = LocalDensity.current
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val most = DpSize(maxWidth, maxHeight.coerceAtMost(fileHeight))
        when (
            val drawing = store.drawing(picture, with(density) { room(most.width, most.height) })
        ) {
            is Drawing.Missing -> otherwise(drawing.words)
            else ->
                PictureBox(
                    drawing,
                    label,
                    ContentScale.Fit,
                    Modifier.size(
                        store.size(picture)?.let { fitted(it, most) }
                            ?: DpSize(most.width, replyWaiting)
                    ),
                ) {
                    store.view(all, picture)
                }
        }
    }
}

private val fileHeight = 480.dp
private val besideEachOther = 600.dp

/** What the picture at [change] was and is, beside each other where the window is wide. */
@Composable
internal fun ChangedPicture(
    store: PictureStore,
    session: String,
    change: OpenedChange,
    side: GitSide,
    modifier: Modifier,
) {
    val ends = remember(change, side) { change.pictures(session, side) }
    val all = ends.map { it.second }
    @Composable
    fun End(end: ChangeEnd, picture: Picture, modifier: Modifier) {
        val title = if (end == ChangeEnd.BEFORE) "Before" else "After"
        Column(modifier, Arrangement.spacedBy(6.dp)) {
            Text(
                title,
                Modifier.semantics { heading() },
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.labelLarge,
            )
            FilePicture(store, all, picture, "$title, ${picture.name}") { Text(it) }
        }
    }
    BoxWithConstraints(modifier) {
        if (maxWidth >= besideEachOther)
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                for ((end, picture) in ends) End(end, picture, Modifier.weight(1f))
            }
        else
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                for ((end, picture) in ends) End(end, picture, Modifier)
            }
    }
}

/** The ends of the change on [side] that hold a file. */
internal fun OpenedChange.pictures(
    session: String,
    side: GitSide,
): List<Pair<ChangeEnd, Picture>> {
    val state = if (side == GitSide.STAGED) entry.staged else entry.unstaged
    val fresh = state == "added" || state == null
    return buildList {
        fun add(end: ChangeEnd, path: String) {
            val source = ImageSource.Change(session, path, side, end, commit, comparison)
            add(end to Picture(source, path.substringAfterLast('/'), stamp))
        }
        if (!fresh)
            add(ChangeEnd.BEFORE, entry.oldPath.takeIf { side != GitSide.UNSTAGED } ?: entry.path)
        if (state != "deleted") add(ChangeEnd.AFTER, entry.path)
    }
}
