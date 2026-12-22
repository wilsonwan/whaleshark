package io.github.wilsonwan.whaleshark

import android.view.View
import android.view.WindowManager
import android.view.inspector.WindowInspector

/**
 * Hides every window over an activity, such as a menu, a sheet or the handles of selected text,
 * whoever opened it. A hidden window is not drawn, gets no touch and no key, and keeps its content.
 */
internal class CoveredWindows {
    private val hidden = mutableSetOf<View>()

    fun hide() {
        hidden.removeAll { !it.isAttachedToWindow }
        for (view in WindowInspector.getGlobalWindowViews()) {
            val type = (view.layoutParams as? WindowManager.LayoutParams)?.type
            if (type == WindowManager.LayoutParams.TYPE_BASE_APPLICATION) continue
            if (view.visibility != View.VISIBLE) continue
            view.visibility = View.INVISIBLE
            hidden += view
        }
    }

    fun show() {
        for (view in hidden) view.visibility = View.VISIBLE
        hidden.clear()
    }
}
