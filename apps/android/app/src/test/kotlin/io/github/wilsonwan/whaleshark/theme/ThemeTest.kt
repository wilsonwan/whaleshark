package io.github.wilsonwan.whaleshark.theme

import androidx.compose.material3.ColorScheme
import org.junit.Assert.assertEquals
import org.junit.Test

class ThemeTest {
    private val roles: List<Pair<String, (ColorScheme) -> Any>> =
        listOf(
            "accent" to { it.primary },
            "accent-fg" to { it.onPrimary },
            "accent-soft" to { it.primaryContainer },
            "bg-canvas" to { it.background },
            "bg-surface" to { it.surface },
            "bg-surface-2" to { it.surfaceContainer },
            "text-primary" to { it.onSurface },
            "text-muted" to { it.onSurfaceVariant },
            "border-strong" to { it.outline },
            "border-subtle" to { it.outlineVariant },
            "status-error" to { it.error },
        )

    @Test
    fun tokenSchemesHoldTheTokensInTheirRoles() {
        for (dark in listOf(false, true)) {
            val scheme = tokenColorScheme(dark)
            for ((name, role) in roles) {
                val token = ColorTokens.entries.single { it.cssName == "--$name" }
                assertEquals(
                    "$name dark=$dark",
                    if (dark) token.dark else token.light,
                    role(scheme),
                )
            }
        }
    }

    @Test
    fun whalesharkColorsHoldEveryTokenInBothModes() {
        for (token in ColorTokens.entries) {
            assertEquals(token.cssName, token.light, WhalesharkColors(dark = false)[token])
            assertEquals(token.cssName, token.dark, WhalesharkColors(dark = true)[token])
        }
    }
}
