package io.github.wilsonwan.whaleshark

/** [commit] is null in a release, and empty when the build does not know its commit. */
internal fun shownVersion(name: String, commit: String?) =
    when {
        commit == null -> name
        commit.isEmpty() -> "${name.removeSuffix("-debug")}, own build"
        else -> "${name.removeSuffix("-debug")}, own build ($commit)"
    }

internal val shownAppVersion = shownVersion(BuildConfig.VERSION_NAME, BuildConfig.OWN_BUILD)
