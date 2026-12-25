package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.Dispatchers
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implements
import org.robolectric.config.AndroidConfigurer
import org.robolectric.internal.bytecode.InstrumentationConfiguration
import org.robolectric.internal.bytecode.Interceptors
import org.robolectric.internal.bytecode.ShadowProviders

/**
 * Lets all tests of a process share one copy of Android. Robolectric loads another copy for each
 * set of classes that tests replace by shadows, though it can replace any class of Android in all
 * of them.
 */
class SharedAndroid(shadows: ShadowProviders) : AndroidConfigurer(shadows) {
    override fun configure(
        builder: InstrumentationConfiguration.Builder,
        interceptors: Interceptors,
    ) {
        super.configure(builder, interceptors)
        replacedOutsideAndroid.forEach(builder::addInstrumentedClass)
    }

    override fun withConfig(builder: InstrumentationConfiguration.Builder, config: Config) {
        for (shadow in config.shadows) {
            val annotation = checkNotNull(shadow.java.getAnnotation(Implements::class.java))
            val replaced = annotation.className.ifEmpty { annotation.value.java.name }
            check(replaced.startsWith("android.") || replaced in replacedOutsideAndroid) {
                "Add $replaced to replacedOutsideAndroid."
            }
        }
        super.withConfig(builder, Config.Builder(config).setShadows().build())
    }

    private companion object {
        val replacedOutsideAndroid =
            listOf(
                Dispatchers::class.java.name,
                "androidx.compose.ui.test.ComposeRootRegistry_androidKt",
            )
    }
}
