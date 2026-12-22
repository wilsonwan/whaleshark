package io.github.wilsonwan.whaleshark

import kotlin.math.sign

/** How much of a tall page the reply shows, in dp. */
internal const val CUT_HEIGHT = 400
/** How much more a page may have before it is cut at all, in dp. */
internal const val CUT_SLACK = 60

/** Two turns further apart than this, in milliseconds, are the page's own doing. */
private const val TURN_TIME = 1000L
private const val MAX_TURNS = 4

/**
 * The height of a page's frame in the reply, in pixels. It follows the page, except one whose
 * height goes up and down with the frame's: after a few such turns the frame stands still at the
 * greater height until the page is touched.
 */
internal class ReplyHeight(private val cut: Int, slack: Int) {
    /** The most a page is measured to. More than that is cut. */
    val limit = cut + slack + 1
    private var content = 0
    private var direction = 0
    private var changed = Long.MIN_VALUE
    private var turns = 0
    private var own = false

    var held: Int? = null
        private set

    val isCut
        get() = content >= limit

    val frame
        get() = if (isCut) cut else content

    fun measured(height: Int, now: Long) {
        if (height == content) return
        val next = (height - content).sign
        val turned = direction != 0 && next != direction
        if (changed != Long.MIN_VALUE && now - changed >= TURN_TIME) turns = 0
        else if (turned && ++turns >= MAX_TURNS) held = maxOf(height, content)
        direction = next
        changed = now
        content = height
    }

    fun hold(height: Int) {
        own = true
        held = height
    }

    /** Whether the height is free again, because the person changes the page now. */
    fun touched(): Boolean {
        turns = 0
        if (held == null || own) return false
        held = null
        return true
    }
}
