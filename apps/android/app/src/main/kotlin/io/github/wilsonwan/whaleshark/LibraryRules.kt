package io.github.wilsonwan.whaleshark

import androidx.compose.runtime.Immutable
import io.github.wilsonwan.whaleshark.protocol.LibraryEntry
import io.github.wilsonwan.whaleshark.protocol.LibraryRoom
import io.github.wilsonwan.whaleshark.protocol.isLibraryName
import io.github.wilsonwan.whaleshark.protocol.isLibraryPath
import java.text.Normalizer

internal enum class LibraryKind(val words: String) {
    FOLDER("Folder"),
    TEXT("Text"),
    TABLE("Table"),
    PAGE("Web page"),
    DRAWING("Drawing"),
    PICTURE("Picture"),
    SOUND("Sound"),
    FILM("Film"),
    PDF("PDF"),
    OTHER("File"),
}

/** The types that the app draws itself. */
internal val drawnTypes = setOf("image/png", "image/jpeg", "image/gif", "image/webp")

private val films = "mp4 m4v mov webm mkv ogv avi mpg mpeg wmv 3gp flv m2ts".split(" ").toSet()

internal val LibraryEntry.kindShown
    get() = if (folder) LibraryKind.FOLDER else kindOfFile(path, mediaType)

internal fun kindOfFile(path: String, mediaType: String?): LibraryKind {
    val type = mediaType.orEmpty()
    val ending = endingOf(path)
    return when {
        type in drawnTypes -> LibraryKind.PICTURE
        type == "application/pdf" -> LibraryKind.PDF
        type == "image/svg+xml" -> LibraryKind.DRAWING
        type == "text/html" -> LibraryKind.PAGE
        type == "text/csv" || type.startsWith("text/") && ending == "tsv" -> LibraryKind.TABLE
        type.startsWith("text/") || type == "application/json" -> LibraryKind.TEXT
        isMediaName(path) -> if (ending in films) LibraryKind.FILM else LibraryKind.SOUND
        else -> LibraryKind.OTHER
    }
}

internal fun endingOf(path: String) = nameOf(path).substringAfterLast('.', "").lowercase()

internal fun nameOf(path: String) = path.substringAfterLast('/')

/** The folder that a path stands in, which is empty at the root. */
internal fun folderOf(path: String) = path.substringBeforeLast('/', "")

/** The folders above a path, the outermost first. */
internal fun foldersAbove(path: String): List<String> {
    val names = path.split('/')
    return (1 until names.size).map { names.take(it).joinToString("/") }
}

internal fun within(folder: String, name: String) = if (folder.isEmpty()) name else "$folder/$name"

private fun nfc(text: String) = Normalizer.normalize(text, Normalizer.Form.NFC)

private val accents = Regex("\\p{Mn}+")

private fun folded(text: String) =
    accents.replace(Normalizer.normalize(text, Normalizer.Form.NFD), "").lowercase()

/** [files] is how many files a folder has in it, those in its folders too. */
@Immutable
internal data class LibraryRow(
    val entry: LibraryEntry,
    val files: Int = 0,
    /** Whether the second line begins with the folder. */
    val placed: Boolean = false,
)

private val byName =
    compareBy<LibraryRow, String>(String.CASE_INSENSITIVE_ORDER) { nameOf(it.entry.path) }
        .thenBy { it.entry.path }

private val newestFirst =
    compareByDescending<LibraryRow> { it.entry.createdAt }.thenBy { it.entry.path }

private val foldersFirst =
    Comparator<LibraryRow> { a, b ->
        when {
            a.entry.folder != b.entry.folder -> if (a.entry.folder) -1 else 1
            a.entry.folder -> byName.compare(a, b)
            else -> newestFirst.compare(a, b)
        }
    }

/** The files of a project as its pages show them. */
internal class LibraryShelf(val entries: List<LibraryEntry>) {
    val byId = entries.associateBy { it.id }
    val byPath = entries.associateBy { it.path }
    private val counts = HashMap<String, Int>()

    init {
        for (entry in entries) if (!entry.folder)
            for (folder in foldersAbove(entry.path)) counts.merge(folder, 1, Int::plus)
    }

    private val rows = entries.map { LibraryRow(it, counts[it.path] ?: 0) }
    private val folders = rows.groupBy { folderOf(it.entry.path) }
    private val words by lazy { rows.map { folded(it.entry.path) } }

    val pinned = rows.filter { it.entry.pinned }.sortedWith(foldersFirst)

    /** The files that are here now, by the thread that added them. */
    val ofThreads: Map<String, List<LibraryRow>> =
        rows
            .filter { !it.entry.folder && it.entry.thread != null }
            .sortedWith(newestFirst)
            .groupBy { it.entry.thread!!.id }

    fun row(entry: LibraryEntry) = LibraryRow(entry, counts[entry.path] ?: 0)

    fun inFolder(folder: String) = folders[folder].orEmpty().sortedWith(foldersFirst)

    fun found(search: String): List<LibraryRow> {
        val wanted = folded(search.trim())
        return rows
            .filterIndexed { index, _ -> wanted in words[index] }
            .sortedWith(newestFirst)
            .map { it.copy(placed = true) }
    }

    /** [folder], or the nearest one above it that is still here. */
    fun nearest(folder: String): String {
        var at = folder
        while (at.isNotEmpty() && byPath[at]?.folder != true) at = folderOf(at)
        return at
    }
}

/** [entries] with the objects of [before] for what did not change, so that no row draws again. */
internal fun keepSame(before: List<LibraryEntry>, entries: List<LibraryEntry>): List<LibraryEntry> {
    val known = before.associateBy { it.id }
    val next = entries.map { entry -> known[entry.id]?.takeIf { it == entry } ?: entry }
    return if (next == before) before else next
}

/** The entry that a call gave back, in its place of the list. */
internal fun taken(before: List<LibraryEntry>, entry: LibraryEntry): List<LibraryEntry> {
    val rest = before.filter { other ->
        other.id != entry.id &&
            (entry.removedAt != null || other.path != entry.path) &&
            !(entry.removedAt != null && entry.folder && other.path.startsWith("${entry.path}/"))
    }
    return if (entry.removedAt != null) rest else rest + entry
}

/** [coordinator] is the session of the coordinator. */
internal fun whoAdded(entry: LibraryEntry, coordinator: String?): String {
    val thread = entry.thread
    return when {
        entry.origin == LibraryEntry.PERSON -> "You"
        thread != null -> thread.title
        entry.session != null && entry.session == coordinator -> "Coordinator"
        else -> "A thread"
    }
}

internal fun filesCounted(count: Long) = if (count == 1L) "1 file" else "$count files"

private const val GIB = 1024L * 1024 * 1024

internal fun roomSize(bytes: Long) =
    if (bytes >= GIB && bytes % GIB == 0L) "${bytes / GIB} GB" else fileSize(bytes)

/** A file that the person chose. Its [path] is below the folder that is open. */
internal data class LibraryPick<T>(val path: String, val size: Long?, val source: T)

/** The [reason] is a sentence with the [name] in it. */
internal data class LibraryRefusal(val name: String, val reason: String)

/** What stands or will stand at a path. */
internal data class LibraryPlace(val path: String, val size: Long, val folder: Boolean)

internal fun LibraryEntry.place() = LibraryPlace(path, size, folder)

internal class LibraryChoice<T>(
    val ready: List<LibraryPick<T>>,
    /** Those of [ready] whose path has a file already. */
    val taken: Set<String>,
    val refused: List<LibraryRefusal>,
)

/** Gives "photo.jpg" as "photo (2).jpg", with the first number that is free. */
private fun numbered(path: String, used: (String) -> Boolean): String {
    val name = nameOf(path)
    val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
    return generateSequence(2, Int::inc)
        .map { within(folderOf(path), "${name.take(dot)} ($it)${name.drop(dot)}") }
        .first { !used(it) }
}

/**
 * Checks each file of a choice against what is there [now] and says which cannot be added. Equal
 * names in one choice get a number.
 */
internal fun <T> checkChoice(
    picks: List<LibraryPick<T>>,
    now: List<LibraryPlace>,
    limits: LibraryRoom,
): LibraryChoice<T> {
    val there = now.associateBy { nfc(it.path) }
    val folders = there.values.filter { it.folder }.mapTo(HashSet()) { nfc(it.path) }
    now.forEach { place -> folders += foldersAbove(nfc(place.path)) }
    val ready = LinkedHashMap<String, LibraryPick<T>>()
    val refused = mutableListOf<LibraryRefusal>()
    val chosen = picks.mapTo(HashSet()) { nfc(it.path) }
    for (pick in picks) {
        var path = nfc(pick.path)
        if (path in ready) path = numbered(path) { it in chosen || it in ready || it in there }
        val size = pick.size
        val blocking = foldersAbove(path).firstOrNull { there[it]?.folder == false || it in ready }
        val name = "“${nameOf(pick.path)}”"
        val reason =
            when {
                !isLibraryName(nameOf(path)) -> "$name has a name that cannot be used here."
                !isLibraryPath(path) -> "$name is in too many folders, or their names are too long."
                size == null || size < 0 -> "$name does not say its size, so it cannot be added."
                size > limits.fileBytes ->
                    "$name is ${fileSize(size)}. A file can be at most ${fileSize(limits.fileBytes)}."
                path in folders -> "$name is a folder here, so a file cannot replace it."
                blocking != null ->
                    "$name cannot be added, because “${nameOf(blocking)}” is a file here."
                else -> null
            }
        if (reason != null) refused += LibraryRefusal(nameOf(pick.path), reason)
        else {
            ready[path] = pick.copy(path = path)
            folders += foldersAbove(path)
        }
    }
    return LibraryChoice(
        ready.values.toList(),
        ready.keys.filterTo(HashSet()) { it in there },
        refused,
    )
}

/** Why [picks] do not fit, or null when they do. What they replace makes room. */
internal fun <T> roomProblem(
    picks: List<LibraryPick<T>>,
    now: List<LibraryPlace>,
    limits: LibraryRoom,
): String? {
    val paths = picks.mapTo(HashSet()) { it.path }
    val (folders, files) = now.partition { it.folder }
    val staying = files.filter { nfc(it.path) !in paths }
    val known = (folders.map { nfc(it.path) } + now.flatMap { foldersAbove(nfc(it.path)) }).toSet()
    val made = picks.flatMapTo(HashSet()) { foldersAbove(it.path) } - known
    val size = picks.sumOf { it.size ?: 0 }
    val filesLeft = (limits.files - files.size).coerceAtLeast(0)
    val foldersLeft = (limits.folders - known.size).coerceAtLeast(0)
    val bytesLeft = (limits.bytes - files.sumOf { it.size }).coerceAtLeast(0)
    return when {
        staying.size + picks.size > limits.files ->
            "Nothing was added. A project can have at most ${limits.files} files, " +
                "and there is room for $filesLeft more."
        known.size + made.size > limits.folders ->
            "Nothing was added. A project can have at most ${limits.folders} folders, " +
                "and there is room for $foldersLeft more."
        staying.sumOf { it.size } + size > limits.bytes ->
            "Nothing was added. The files of a project can have at most " +
                "${roomSize(limits.bytes)} together, and ${roomSize(bytesLeft)} are left."
        else -> null
    }
}

/** Why a new folder cannot have this name, or null when it can. */
internal fun folderNameProblem(name: String, folder: String, now: LibraryShelf): String? {
    val path = nfc(within(folder, name.trim()))
    return when {
        name.isBlank() -> null
        '/' in name -> "A name cannot have a /."
        !isLibraryName(name.trim()) || !isLibraryPath(path) -> "This name cannot be used here."
        else ->
            now.byPath[path]?.let {
                if (it.folder) "There is a folder with this name."
                else "There is a file with this name."
            }
    }
}
