package io.github.wilsonwan.whaleshark

import org.robolectric.annotation.ClassName
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

/**
 * Does not wait for a window while the app shows none. Compose waits two seconds for another thread
 * to show one, but here the thread that waits is the one that shows windows.
 */
@Implements(
    className = "androidx.compose.ui.test.ComposeRootRegistry_androidKt",
    isInAndroidSdk = false,
)
class WindowsAtOnce {
    companion object {
        @JvmStatic
        @Implementation
        fun waitForComposeRoots(
            @ClassName("androidx.compose.ui.test.ComposeRootRegistry") windows: Any,
            atLeastOneExpected: Boolean,
        ) = Unit
    }
}
