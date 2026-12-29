package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ItemContent

/** What the server writes into the conversation of a thread that ended, in its exact words. */
private val threadEnds =
    setOf(
        "This thread resolved itself.",
        "The coordinator resolved this thread.",
        "This thread was resolved after a week in which nothing happened.",
    )

/** Whether it only says that the thread ended, which no agent wrote. */
internal val ItemContent.Notice.endsThread
    get() = text in threadEnds
