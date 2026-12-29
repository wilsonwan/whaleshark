package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*

/** What requests do with files when they do nothing else, as the server said. */
internal enum class FilesKind(val verb: String, val doing: String) {
    READS("Read", "reading"),
    EDITS("Edit", "editing"),
}

internal val RequestDetails.filesKind
    get() =
        when {
            this !is RequestDetails.Approval || more != null -> null
            reads != null -> FilesKind.READS
            edits == true && subject is Tool.Edit -> FilesKind.EDITS
            else -> null
        }

/** A request about files that waits, in a session that may have several of them. */
internal data class WaitingFile(
    val request: SessionRequest,
    val details: RequestDetails.Approval,
) {
    val id
        get() = request.id

    val refusal
        get() = details.choices.first { !it.allows }
}

/** How far one yes to several requests reaches, with the choice of each by its place. */
internal data class SharedReach(val reach: Reach, val choices: List<String>)

/** Only what each of the requests offers, in the same words. */
internal fun sharedReaches(all: List<RequestDetails.Approval>): List<SharedReach> {
    val offered = all.map { it.choices.reaches(it.reason).orEmpty() }
    return offered.firstOrNull().orEmpty().mapNotNull { reach ->
        val choices = offered.mapIndexed { index, reaches ->
            reaches
                .find {
                    it.words == reach.words &&
                        it.how == reach.how &&
                        (reach.how != ChoiceReach.SESSION ||
                            (it.choice.words == reach.choice.words &&
                                it.choice.label == reach.choice.label &&
                                all[index].reason == all.first().reason))
                }
                ?.choice
                ?.id
        }
        if (null in choices) null else SharedReach(reach, choices.filterNotNull())
    }
}

private fun canJoin(all: List<WaitingFile>) =
    all.all { file -> file.details.choices.count { !it.allows } == 1 } &&
        sharedReaches(all.map { it.details }).isNotEmpty()

private fun TimelineItem.waitingFile(): WaitingFile? {
    val content = content as? ItemContent.Request ?: return null
    val details = content.details as? RequestDetails.Approval ?: return null
    if (content.outcome != RequestOutcome.OPEN || details.filesKind == null) return null
    return WaitingFile(SessionRequest(content.request, details.kind, time, seq), details)
}

/**
 * The open requests that are asked as one with the request [oldest]: they do the same with files,
 * and one yes can go to all. Fewer than two are none.
 */
internal fun List<TimelineItem>.waitingTogether(oldest: String): List<WaitingFile> {
    val files = mapNotNull { it.waitingFile() }
    val first = files.find { it.id == oldest } ?: return emptyList()
    val group =
        files.fold(listOf(first)) { group, file ->
            val joins =
                file !== first &&
                    file.details.filesKind == first.details.filesKind &&
                    canJoin(group + file)
            if (joins) group + file else group
        }
    return if (group.size > 1) group.sortedBy { it.request.seq } else emptyList()
}

private fun RequestDetails.Approval.paths() =
    reads?.let(::listOf) ?: (subject as? Tool.Edit)?.changes.orEmpty().map { it.path }

private fun List<RequestDetails.Approval>.countFiles() = flatMapTo(HashSet()) { it.paths() }.size

/** What the requests ask, as one question. */
internal fun List<WaitingFile>.title(): String {
    val all = map { it.details }
    val files = all.countFiles()
    val where = if (all.all { it.outside == true }) " outside the folder" else ""
    val what = if (files == 1) "this file" else "$files files"
    return "${first().details.filesKind?.verb} $what$where?"
}

/** The name of a file, and the folder it is in when the path says one. */
internal data class FileName(val name: String, val folder: String?)

internal fun fileName(path: String): FileName {
    val at = path.lastIndexOfAny(charArrayOf('/', '\\'))
    return if (at < 0 || at == path.lastIndex) FileName(path, null)
    else FileName(path.substring(at + 1), path.take(maxOf(at, 1)))
}

internal fun RequestDetails.Approval.filesNamed(): FileName {
    val paths = paths()
    return paths.singleOrNull()?.let(::fileName) ?: FileName("${paths.size} files", null)
}

/** "Allow 2", "Allow 2 for now" or "Always allow 2". */
internal fun Reach.counted(files: Int) =
    if (files == 0) button
    else button.replace(Regex("allow", RegexOption.IGNORE_CASE)) { "${it.value} $files" }

private val TimelineItem.closed
    get() =
        (content as? ItemContent.Request)?.takeIf {
            it.outcome == RequestOutcome.ANSWERED || it.outcome == RequestOutcome.CANCELLED
        }

/**
 * Closed requests about files that waited at the same time, did the same and ended the same way,
 * two or more in each group. An item's `rev` says when it closed.
 */
internal fun List<TimelineItem>.closedTogether(): List<List<TimelineItem>> {
    class Group(val items: MutableList<TimelineItem>, var until: Long)
    val groups = mutableListOf<Group>()
    val latest = HashMap<Pair<FilesKind, RequestOutcome>, Group>()
    for (item in this) {
        val closed = item.closed ?: continue
        val key = (closed.details.filesKind ?: continue) to closed.outcome
        val held = latest[key]
        if (held != null && item.seq < held.until) {
            held.items += item
            held.until = maxOf(held.until, item.rev)
        } else groups += Group(mutableListOf(item), item.rev).also { latest[key] = it }
    }
    return groups.map { it.items }.filter { it.size > 1 }
}

/** How requests that were asked as one ended, as one sentence. */
internal fun List<ItemContent.Request>.endedTogether(): String {
    val doing = first().details.filesKind?.doing
    fun files(allows: Boolean?) = filter {
        it.choice?.allows == allows
    }
        .mapNotNull { it.details as? RequestDetails.Approval }
        .countFiles()
    fun words(files: Int) = if (files == 1) "1 file" else "$files files"
    if (first().outcome == RequestOutcome.CANCELLED)
        return "The requests about $doing ${words(files(null))} ended without an answer"
    val allowed = files(true)
    val denied = files(false)
    val duration =
        if (all { it.choice?.allows != true || it.allowedForSession() }) " for this session" else ""
    val end = mapNotNull { it.instead }.lastOrNull()?.let { ": “${it.oneLine()}”" }.orEmpty()
    return when {
        allowed == 0 -> "You denied $doing ${words(denied)}$end"
        denied == 0 -> "You allowed $doing ${words(allowed)}$duration$end"
        else -> "You allowed $doing ${words(allowed)}$duration and denied $denied$end"
    }
}
