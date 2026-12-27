package io.github.wilsonwan.whaleshark

import android.graphics.BitmapFactory
import android.os.Bundle
import android.os.SharedMemory
import io.github.wilsonwan.whaleshark.protocol.ProtocolLimits
import io.github.wilsonwan.whaleshark.protocol.VisualEnd
import io.github.wilsonwan.whaleshark.protocol.VisualError
import io.github.wilsonwan.whaleshark.protocol.VisualSeen

private const val MAX_ERROR_TEXT = 2 * ProtocolLimits.MAX_PAGE_ERROR_LENGTH
private const val MAX_PAGE_PIXELS = 1_000_000

/**
 * What the process that draws visuals is told: the page and how to draw it, and not whose it is.
 */
internal class VisualOrder(
    val html: ByteArray,
    val width: Int,
    val pictureHeight: Int,
    val dark: Boolean,
    val textZoom: Int,
    val background: Int,
) {
    fun bundle() =
        Bundle().apply {
            putParcelable("html", html.shared())
            putInt("width", width)
            putInt("pictureHeight", pictureHeight)
            putBoolean("dark", dark)
            putInt("textZoom", textZoom)
            putInt("background", background)
        }
}

internal fun readOrder(bundle: Bundle) =
    VisualOrder(
        bundle.getParcelable("html", SharedMemory::class.java)?.bytes() ?: byteArrayOf(),
        bundle.getInt("width"),
        bundle.getInt("pictureHeight"),
        bundle.getBoolean("dark"),
        bundle.getInt("textZoom"),
        bundle.getInt("background"),
    )

/** A binder call takes less than a page or a picture may have, and fails above that. */
private fun ByteArray.shared(): SharedMemory? {
    if (isEmpty()) return null
    val memory = SharedMemory.create(null, size)
    val room = memory.mapReadWrite()
    room.put(this)
    SharedMemory.unmap(room)
    return memory
}

/** A copy, so that whoever else holds the memory cannot change it any more. */
private fun SharedMemory.bytes(): ByteArray = use {
    val room = mapReadOnly()
    ByteArray(size).also {
        room.get(it)
        SharedMemory.unmap(room)
    }
}

internal fun VisualSeen.bundle() =
    Bundle().apply {
        putStringArray("errors", errors.map { it.text.take(MAX_ERROR_TEXT) }.toTypedArray())
        putIntArray("lines", errors.map { it.line ?: 0 }.toIntArray())
        putInt("moreErrors", moreErrors)
        when (val end = end) {
            is VisualEnd.Fault -> putString("fault", end.state)
            is VisualEnd.Drawn -> {
                putInt("height", end.height)
                putInt("contentWidth", end.contentWidth)
                putParcelable("picture", end.picture?.shared())
            }
        }
    }

/** What came of [order], or null when it cannot be an answer to that. */
internal fun readSeen(bundle: Bundle, order: VisualOrder): VisualSeen? =
    try {
        val texts = bundle.getStringArray("errors")
        val lines = bundle.getIntArray("lines")
        val more = bundle.getInt("moreErrors", -1)
        val end = readEnd(bundle, order)
        if (
            texts == null ||
                texts.size > ProtocolLimits.MAX_PAGE_ERRORS ||
                texts.any { it.length > MAX_ERROR_TEXT } ||
                lines?.size != texts.size ||
                more < 0 ||
                end == null
        )
            null
        else VisualSeen(order.dark, texts.zip(lines.asList(), ::VisualError), more, end)
    } catch (_: RuntimeException) {
        null
    }

private fun readEnd(bundle: Bundle, order: VisualOrder): VisualEnd? {
    val fault = bundle.getString("fault")
    if (fault != null) return VisualEnd.Fault.entries.find { it.state == fault }
    val height = bundle.getInt("height", -1)
    val width = bundle.getInt("contentWidth", -1)
    if (height !in 0..MAX_PAGE_PIXELS || width !in 0..MAX_PAGE_PIXELS) return null
    val memory =
        bundle.getParcelable("picture", SharedMemory::class.java)
            ?: return VisualEnd.Drawn(height, width, null)
    if (memory.size > ProtocolLimits.MAX_PICTURE_BYTES) return null
    val picture = memory.bytes()
    return if (order.mayGive(picture)) VisualEnd.Drawn(height, width, picture) else null
}

private fun VisualOrder.mayGive(picture: ByteArray): Boolean {
    val told = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(picture, 0, picture.size, told)
    return told.outMimeType == "image/jpeg" &&
        told.outWidth == width &&
        told.outHeight in 1..pictureHeight
}
