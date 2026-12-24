package io.github.wilsonwan.whaleshark

import android.app.Application
import android.content.pm.ComponentInfo
import android.content.pm.PackageManager
import android.content.pm.PackageManager.PackageInfoFlags
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class DrawingServiceTest {
    private val app = RuntimeEnvironment.getApplication()

    @Test
    fun theAppIsNeverMadeInTheProcessThatDraws() {
        val name = WhalesharkApp::class.java.name
        fun made(process: String) =
            ProcessParts().application(process, javaClass.classLoader!!, name).javaClass
        assertEquals(Application::class.java, made("${app.packageName}:drawing"))
        assertEquals(WhalesharkApp::class.java, made(app.packageName))
    }

    @Test
    fun onlyThePrivateServiceThatDrawsRunsInAProcessOfItsOwn() {
        val flags =
            PackageManager.GET_SERVICES or
                PackageManager.GET_ACTIVITIES or
                PackageManager.GET_RECEIVERS or
                PackageManager.GET_PROVIDERS
        val parts =
            app.packageManager
                .getPackageInfo(app.packageName, PackageInfoFlags.of(flags.toLong()))
                .run {
                    listOf<Array<out ComponentInfo>?>(services, activities, receivers, providers)
                        .flatMap {
                            it.orEmpty().asList()
                        }
                }
        val apart = parts.filter { it.processName != app.packageName }
        assertEquals(listOf(DrawingService::class.java.name), apart.map { it.name })
        assertEquals("${app.packageName}:drawing", apart.single().processName)
        assertFalse(apart.single().exported)
        assertFalse(
            app.packageManager
                .getPackageInfo(
                    app.packageName,
                    PackageInfoFlags.of(PackageManager.GET_PROVIDERS.toLong()),
                )
                .providers
                .orEmpty()
                .any { it.multiprocess }
        )
    }
}
