package io.github.wilsonwan.whaleshark

import android.os.Build

/**
 * What the browser lacks on this phone, or null. Pages come over plain `http` from the phone's own
 * address, which Android lets an app use by itself from version 17 on.
 */
internal fun browserNeeds(android: Int = Build.VERSION.SDK_INT): String? =
    if (android < Build.VERSION_CODES.CINNAMON_BUN) "The browser needs Android 17." else null
