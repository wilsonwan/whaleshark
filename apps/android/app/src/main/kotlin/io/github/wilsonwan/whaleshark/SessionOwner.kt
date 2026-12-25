package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.DirectorySnapshot

/** What a session belongs to instead of the lists of the person's sessions. */
internal sealed interface SessionOwner

/**
 * Null for one of the person's own sessions, and every list of them starts from those. A subagent
 * belongs where its eldest parent does.
 */
internal fun DirectorySnapshot.ownerOf(id: String): SessionOwner? =
    runOf(id)?.takeUnless { it.kept }
