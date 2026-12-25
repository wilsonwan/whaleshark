package io.github.wilsonwan.whaleshark

import android.app.Application
import android.graphics.Bitmap
import android.graphics.HardwareRenderer
import android.graphics.Rect
import android.os.Handler
import android.view.PixelCopy
import android.view.Window
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowNativeHardwareRenderer
import org.robolectric.shadows.ShadowPixelCopy
import org.robolectric.util.ReflectionHelpers
import org.robolectric.util.ReflectionHelpers.ClassParameter

/**
 * Leaves the pixels of windows undrawn, as drawing them takes most of the time of a test that shows
 * a screen. A test that looks at pixels names [ShadowNativeHardwareRenderer] in the shadows of its
 * [org.robolectric.annotation.Config], and fails without it.
 */
@Implements(HardwareRenderer::class, callNativeMethodsByDefault = true)
class UndrawnWindows : ShadowNativeHardwareRenderer() {
    companion object {
        private var app: Application? = null

        internal val used
            get() = app === RuntimeEnvironment.getApplication()

        @JvmStatic
        @Implementation(methodName = "nCreateProxy")
        fun createUndrawn(translucent: Boolean, root: Long, option: Boolean): Long {
            app = RuntimeEnvironment.getApplication()
            val renderer = HardwareRenderer::class.java
            val proxy =
                ReflectionHelpers.callStaticMethod<Long>(
                    renderer,
                    Shadow.directNativeMethodName(renderer.name, "nCreateProxy"),
                    ClassParameter.from(Boolean::class.java, translucent),
                    ClassParameter.from(Long::class.java, root),
                    ClassParameter.from(Boolean::class.java, option),
                )
            ReflectionHelpers.callStaticMethod<Unit>(
                renderer,
                "nSetDrawingEnabledForProxy",
                ClassParameter.from(Long::class.java, proxy),
                ClassParameter.from(Boolean::class.java, false),
            )
            return proxy
        }
    }
}

/** Refuses to give the pixels of a window that [UndrawnWindows] left undrawn. */
@Implements(PixelCopy::class)
class DrawnPixels : ShadowPixelCopy() {
    companion object {
        @JvmStatic
        @Implementation(methodName = "request")
        fun requestDrawn(
            source: Window,
            area: Rect?,
            target: Bitmap,
            listener: PixelCopy.OnPixelCopyFinishedListener,
            handler: Handler,
        ) {
            check(!UndrawnWindows.used) {
                "Name ShadowNativeHardwareRenderer in the shadows of this test's Config."
            }
            request(source, area, target, listener, handler)
        }
    }
}
