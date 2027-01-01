package io.github.wilsonwan.whaleshark

import android.content.ClipData
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.draganddrop.dragAndDropTarget
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draganddrop.DragAndDropEvent
import androidx.compose.ui.draganddrop.DragAndDropTarget
import androidx.compose.ui.draganddrop.toAndroidDragEvent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal fun droppedPictures(data: ClipData): Selection? {
    val uris = List(data.itemCount) { data.getItemAt(it).uri }.filterNotNull()
    if (uris.isEmpty()) return null
    return Selection(uris, photo = true)
}

@Composable
internal fun pictureDrop(input: MessageInput): Modifier {
    val activity = LocalActivity.current ?: return Modifier
    val target =
        remember(input, activity) {
            object : DragAndDropTarget {
                override fun onDrop(event: DragAndDropEvent): Boolean {
                    val shown = input.attachmentTarget() ?: return false
                    val drop = event.toAndroidDragEvent()
                    val data = drop.clipData ?: return false
                    val selection = droppedPictures(data) ?: return false
                    val permissions = activity.requestDragAndDropPermissions(drop)
                    input.machine.scope.launch {
                        try {
                            val (files, errors) =
                                withContext(Dispatchers.IO) {
                                    selection.read(activity)
                                }
                            if (input.attach(shown, files, errors)) {
                                val chips = input.draft.chips
                                snapshotFlow { chips.none { it.state == ChipState.Preparing } }
                                    .first { it }
                            }
                        } finally {
                            permissions?.release()
                        }
                    }
                    return true
                }
            }
        }
    return Modifier.dragAndDropTarget(
        shouldStartDragAndDrop = {
            input.attachmentTarget()?.agent?.images == true &&
                it.toAndroidDragEvent().clipDescription?.hasMimeType("image/*") == true
        },
        target = target,
    )
}
