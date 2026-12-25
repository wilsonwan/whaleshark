package io.github.wilsonwan.whaleshark

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.protocol.ImageSource
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.ProofPicture
import io.github.wilsonwan.whaleshark.protocol.ProofShows
import io.github.wilsonwan.whaleshark.protocol.ProofState
import io.github.wilsonwan.whaleshark.theme.LineIcons
import io.github.wilsonwan.whaleshark.theme.LocalLookColors

private val widest = 480.dp
private val previewHeight = 240.dp
private val previewWaiting = 180.dp
private const val GONE = "Not kept any more. Ask the agent to show it again."

private fun counted(count: Long, word: String) = "$count $word${if (count == 1L) "" else "s"}"

/** What the person will see, and for a video how long it is. */
internal fun ProofShows.words() =
    when (this) {
        ProofShows.Picture -> "Picture"
        ProofShows.Comparison -> "Before and after"
        is ProofShows.Prototype -> "Prototype"
        is ProofShows.Video -> {
            val seconds = ((duration + 500) / 1000).coerceAtLeast(1)
            val length =
                listOfNotNull(
                    (seconds / 60).takeIf { it > 0 }?.let { counted(it, "minute") },
                    (seconds % 60).takeIf { it > 0 }?.let { counted(it, "second") },
                )
            "Video, ${length.joinToString(" ")}"
        }
    }

private val ProofShows.preview
    get() =
        when (this) {
            is ProofShows.Prototype -> null
            ProofShows.Comparison -> ProofPicture.AFTER
            ProofShows.Picture,
            is ProofShows.Video -> ProofPicture.PICTURE
        }

/** What the agent built and recommends. Pressing it opens the review. */
@Composable
internal fun ProofCard(proof: ItemContent.Proof, item: String) {
    val label = Modifier.testTag("proof-${proof.proof}")
    val colors = MaterialTheme.colorScheme
    if (proof.state == ProofState.GONE) {
        val words = remember(proof.title) { revealHidden("${proof.title} · $GONE") }
        Text(
            words,
            label.fillMaxWidth().semantics { contentDescription = words.text },
            color = colors.onSurfaceVariant,
            inlineContent = marks,
            style = quietText,
        )
        return
    }
    val desk = LocalCardDesk.current
    val kind = proof.shows.words()
    val spoken = remember(proof) { revealHidden("${proof.title}. ${proof.advice} $kind").text }
    Surface(
        { desk?.machine?.proofs?.open(desk.session, item, proof) },
        label.widthIn(max = widest).fillMaxWidth().semantics { contentDescription = spoken },
        enabled = desk != null,
        shape = MaterialTheme.shapes.large,
        color = LocalLookColors.current.box,
    ) {
        Column(Modifier.padding(16.dp), Arrangement.spacedBy(12.dp)) {
            Column {
                Text(
                    remember(proof.title) { revealHidden(proof.title) },
                    inlineContent = marks,
                    style = MaterialTheme.typography.titleMedium,
                )
                Text(
                    remember(proof.advice) { revealHidden(proof.advice) },
                    inlineContent = marks,
                    style = MaterialTheme.typography.bodyMedium,
                )
                Text(
                    kind,
                    Modifier.padding(top = 4.dp),
                    color = colors.onSurfaceVariant,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            val pictures = LocalSessionPictures.current
            val which = proof.shows.preview
            if (pictures != null && which != null)
                Preview(
                    pictures.store,
                    Picture(ImageSource.Proof(pictures.session, item, which), proof.title),
                    (proof.shows as? ProofShows.Video)?.let { IntSize(it.width, it.height) },
                )
        }
    }
}

/** The [picture], with a play mark in front of a video whose [first] picture is of this size. */
@Composable
private fun Preview(store: PictureStore, picture: Picture, first: IntSize?) {
    val density = LocalDensity.current
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val most = DpSize(maxWidth, previewHeight)
        val room = with(density) { PictureRoom(most.width.roundToPx(), most.height.roundToPx()) }
        val drawing = store.drawing(picture, room)
        if (drawing is Drawing.Missing) return@BoxWithConstraints
        val size = store.size(picture) ?: first
        val place = size?.let { fitted(it, most) }
        Box(
            (if (place == null) Modifier.fillMaxWidth().height(previewWaiting)
                else Modifier.size(place))
                .clip(MaterialTheme.shapes.medium),
            contentAlignment = Alignment.Center,
        ) {
            if (drawing is Drawing.Shown) {
                Image(
                    drawing.image,
                    contentDescription = null,
                    Modifier.fillMaxSize().testTag("proof-preview"),
                    contentScale = ContentScale.Fit,
                )
                if (first != null) PlayMark()
            }
        }
    }
}

@Composable
private fun PlayMark() {
    val colors = MaterialTheme.colorScheme
    Box(
        Modifier.size(52.dp).background(colors.surface, CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            LineIcons.play,
            contentDescription = null,
            Modifier.size(24.dp),
            tint = colors.onSurface,
        )
    }
}
