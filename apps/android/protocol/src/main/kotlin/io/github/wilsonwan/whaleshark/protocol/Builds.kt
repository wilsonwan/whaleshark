package io.github.wilsonwan.whaleshark.protocol

private const val MAX_BUILD_ID_LENGTH = 64
private const val MAX_BUILD_NAME_LENGTH = 60
private const val MAX_BUILD_ABOUT_LENGTH = 160
private const val MAX_APP_LENGTH = 255

enum class BuildState {
    READY,
    /** The session offered a newer build of the same app. */
    REPLACED,
    /** It was removed to make room. */
    GONE,
}

internal fun readBuildItem(f: Fields): ItemContent.Build {
    val state = f.string("state")
    return ItemContent.Build(
        f.text("build", MAX_BUILD_ID_LENGTH),
        f.text("name", MAX_BUILD_NAME_LENGTH),
        f.text("about", MAX_BUILD_ABOUT_LENGTH),
        f.enum("platform"),
        f.text("app", MAX_APP_LENGTH),
        f.count("size"),
        BuildState.entries.find { it.name.lowercase() == state } ?: BuildState.GONE,
    )
}
