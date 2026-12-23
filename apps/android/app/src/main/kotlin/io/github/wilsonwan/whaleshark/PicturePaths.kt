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

/**
 * The path of the picture file that the address of a Markdown image names on the computer, or null
 * for every other address, such as one on the web.
 */
internal fun picturePath(address: String): String? {
    val local = fileScheme.replace(address, "")
    if (scheme.containsMatchIn(local) || local.startsWith("//")) return null
    var path = local.unescaped()
    if (drivePath.containsMatchIn(path)) path = path.drop(1)
    val rooted = path.startsWith('/')
    val parts = path.split('/').filter { it.isNotEmpty() && it != "." }
    if (parts.isEmpty() || ".." in parts || path.any { it.isISOControl() }) return null
    return parts.joinToString("/", if (rooted) "/" else "").takeIf(::isPictureName)
}
