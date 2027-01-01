package io.github.wilsonwan.whaleshark

private val scheme = Regex("^[A-Za-z][A-Za-z0-9+.-]+:")
private val fileScheme = Regex("^file://(localhost)?(?=/)", RegexOption.IGNORE_CASE)
private val drivePath = Regex("^/[A-Za-z]:")
private val escapes = Regex("(%[0-9A-Fa-f]{2})+")

private fun String.unescaped() =
    escapes.replace(this) { run ->
        val bytes = run.value.split('%').drop(1).map { it.toInt(16).toByte() }.toByteArray()
        runCatching { bytes.decodeToString(throwOnInvalidSequence = true) }.getOrDefault(run.value)
    }

private fun localPath(address: String): String? {
    val local = fileScheme.replace(address, "")
    if (scheme.containsMatchIn(local) || local.startsWith("//")) return null
    var path = local.unescaped()
    if (drivePath.containsMatchIn(path)) path = path.drop(1)
    val rooted = path.startsWith('/')
    val parts = path.split('/').filter { it.isNotEmpty() && it != "." }
    if (parts.isEmpty() || ".." in parts || path.any { it.isISOControl() }) return null
    return parts.joinToString("/", if (rooted) "/" else "")
}

/**
 * The path of the picture file that the address of a Markdown image names on the computer, or null
 * for every other address, such as one on the web.
 */
internal fun picturePath(address: String): String? =
    localPath(address)?.takeIf { isPictureName(it) || isSvgName(it) }

/** A file, and the line of it that a link points at. */
internal data class FilePlace(val path: String, val line: Long? = null, val item: String? = null)

private val lineAfterColon = Regex(":([1-9][0-9]{0,8})(?:[:-][0-9]+)*$")
private val lineAfterHash = Regex("#L([1-9][0-9]{0,8})(?:[-C][^/]*)?$")
private val section = Regex("#[^/]*$")

/** What of [text] points at a line of the file before it. Its first group is the line. */
internal fun lineOf(text: String) = lineAfterColon.find(text) ?: lineAfterHash.find(text)

/** The file on the computer that the address of a link names, or null for every other address. */
internal fun filePlace(address: String): FilePlace? {
    val line = lineOf(address)
    val file = address.removeSuffix(line?.value.orEmpty()).replace(section, "")
    if (file.isEmpty() || file.startsWith("www.", ignoreCase = true)) return null
    return localPath(file)?.let { FilePlace(it, line?.groupValues?.get(1)?.toLong()) }
}

/** The path from [folder] when it lies inside it, otherwise the path unchanged. */
internal fun pathInside(path: String, folder: String?): String {
    val root = folder?.trimEnd('/', '\\').orEmpty()
    if (
        root.isEmpty() ||
            !path.startsWith(root) ||
            path.drop(root.length).take(1) !in listOf("/", "\\")
    )
        return path
    return path.drop(root.length + 1).ifEmpty { path }
}
