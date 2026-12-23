package io.github.wilsonwan.whaleshark

/** What the browser lacks on this phone, or null. */
internal fun browserNeeds(): String? =
    if (keepsPagesApart()) null else "Update Android System WebView on this phone to see pages."
