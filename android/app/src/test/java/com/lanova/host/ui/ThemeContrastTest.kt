package com.lanova.host.ui

import androidx.compose.material3.ColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import org.junit.Assert.assertTrue
import org.junit.Test

/** WCAG 2.x contrast of the colour roles screens and Material components rely on (Theme.kt). */
class ThemeContrastTest {
    private fun ratio(a: Color, b: Color): Double {
        val (hi, lo) = listOf(a.luminance().toDouble(), b.luminance().toDouble()).sortedDescending()
        return (hi + 0.05) / (lo + 0.05)
    }

    private fun check(name: String, s: ColorScheme) {
        val surfaces = mapOf(
            "background" to s.background, "surface" to s.surface, "surfaceVariant" to s.surfaceVariant,
            "containerLowest" to s.surfaceContainerLowest, "containerLow" to s.surfaceContainerLow,
            "container" to s.surfaceContainer, "containerHigh" to s.surfaceContainerHigh,
            "containerHighest" to s.surfaceContainerHighest,
        )
        val fails = mutableListOf<String>()
        fun need(label: String, fg: Color, bg: Color, min: Double) {
            val r = ratio(fg, bg)
            if (r < min) fails += "$name $label = ${"%.2f".format(r)} < $min"
        }
        surfaces.forEach { (k, bg) ->
            need("onSurface/$k", s.onSurface, bg, 4.5)
            need("onSurfaceVariant(placeholder, label)/$k", s.onSurfaceVariant, bg, 4.5)
            need("primary text/$k", s.primary, bg, 4.5)
            need("error text/$k", s.error, bg, 4.5)
            need("tertiary text/$k", s.tertiary, bg, 4.5)
            need("outline(input border)/$k", s.outline, bg, 3.0)
            // Material disables content as onSurface at 38%: must stay visible yet clearly dimmer.
            val disabled = s.onSurface.copy(alpha = 0.38f).compositeOver(bg)
            need("disabled/$k", disabled, bg, 2.0)
            if (ratio(disabled, bg) >= ratio(s.onSurface, bg) / 2) fails += "$name disabled/$k not distinguishable from enabled"
        }
        need("onBackground/background", s.onBackground, s.background, 4.5)
        need("onPrimary/primary", s.onPrimary, s.primary, 4.5)
        need("onPrimaryContainer", s.onPrimaryContainer, s.primaryContainer, 4.5)
        need("onSecondary", s.onSecondary, s.secondary, 4.5)
        need("onSecondaryContainer(nav indicator)", s.onSecondaryContainer, s.secondaryContainer, 4.5)
        need("onTertiary", s.onTertiary, s.tertiary, 4.5)
        need("onTertiaryContainer", s.onTertiaryContainer, s.tertiaryContainer, 4.5)
        need("onError", s.onError, s.error, 4.5)
        need("onErrorContainer", s.onErrorContainer, s.errorContainer, 4.5)
        need("primary text button on errorContainer (password banner)", s.primary, s.errorContainer, 4.5)
        need("error icon on errorContainer", s.error, s.errorContainer, 3.0)
        need("inverseOnSurface(snackbar)", s.inverseOnSurface, s.inverseSurface, 4.5)
        need("inversePrimary/inverseSurface", s.inversePrimary, s.inverseSurface, 3.0)
        need("switch thumb on track", s.onPrimary, s.primary, 3.0)
        need("unchecked switch outline", s.outline, s.surfaceContainerHighest, 3.0)
        assertTrue(fails.joinToString("\n"), fails.isEmpty())
    }

    @Test fun lightSchemeMeetsContrast() = check("light", LanovaLightColors)
    @Test fun darkSchemeMeetsContrast() = check("dark", LanovaDarkColors)
}
