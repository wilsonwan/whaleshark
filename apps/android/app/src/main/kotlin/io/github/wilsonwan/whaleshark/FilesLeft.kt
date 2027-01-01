package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.hideKeys

/** What the page with the files showed when it was left. */
internal data class FilesLeft(
    val changes: Boolean = false,
    val publishing: Boolean = false,
    val choosing: Boolean = false,
    val review: ReviewPlace = ReviewPlace(),
    val files: FolderPlace = FolderPlace(),
    val project: String? = null,
) {
    /** All of it for a Bundle, without keys. */
    fun saved(): ArrayList<Any> =
        arrayListOf(
            changes,
            publishing,
            choosing,
            review.row,
            review.above,
            ArrayList(review.folded),
            ArrayList(review.unfolded),
            files.folder,
            hideKeys(files.query),
            files.regex,
            files.matchCase,
            files.only,
            listOfNotNull(files.file?.path, files.file?.line).toCollection(ArrayList()),
            project.orEmpty(),
            files.file?.item.orEmpty(),
        )

    companion object {
        fun of(saved: List<*>): FilesLeft {
            fun flag(at: Int) = saved[at] as Boolean
            fun text(at: Int) = saved[at] as String
            fun texts(at: Int) = (saved[at] as List<*>).mapTo(LinkedHashSet()) { it as String }
            val file = saved[12] as List<*>
            return FilesLeft(
                flag(0),
                flag(1),
                flag(2),
                ReviewPlace(saved[3] as Int, saved[4] as Int, texts(5), texts(6)),
                FolderPlace(
                    text(7),
                    text(8),
                    flag(9),
                    flag(10),
                    flag(11),
                    file.firstOrNull()?.let {
                        FilePlace(
                            it as String,
                            file.getOrNull(1) as Long?,
                            (saved.getOrNull(14) as? String)?.takeIf(String::isNotEmpty),
                        )
                    },
                ),
                (saved.getOrNull(13) as? String)?.ifEmpty { null },
            )
        }
    }
}

/** The first [row] in the changes with the pixels of it [above] the page, and what is folded. */
internal data class ReviewPlace(
    val row: Int = 0,
    val above: Int = 0,
    val folded: Set<String> = emptySet(),
    val unfolded: Set<String> = emptySet(),
)

/** The [folder], the search in the files, and the open [file], which can be the [only] one. */
internal data class FolderPlace(
    val folder: String = "",
    val query: String = "",
    val regex: Boolean = false,
    val matchCase: Boolean = false,
    val only: Boolean = false,
    val file: FilePlace? = null,
)
