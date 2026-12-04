package com.lanova.host.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/*
 * Lanova's own palette, derived from the web UI tokens (web/indigo/src/styles/index.css) and tuned for
 * contrast (checked by ThemeContrastTest): text and placeholders >= 4.5:1, outlines >= 3:1, on-primary
 * >= 4.5:1 on every surface they sit on. No wallpaper-based dynamic colour, so brand and contrast are
 * the same on every device. Every role is set explicitly; never fall back to stock defaults.
 */

val LanovaLightColors: ColorScheme = lightColorScheme(
    primary = Color(0xFF4F4FE0), // web accent #5b5bf0, darkened so white button text reaches 5.9:1
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFE4E4FF),
    onPrimaryContainer = Color(0xFF20208A),
    inversePrimary = Color(0xFFA5A5FF),
    secondary = Color(0xFF555A6E),
    onSecondary = Color(0xFFFFFFFF),
    secondaryContainer = Color(0xFFE3E5EE),
    onSecondaryContainer = Color(0xFF1E2230),
    tertiary = Color(0xFF0B6B5E),
    onTertiary = Color(0xFFFFFFFF),
    tertiaryContainer = Color(0xFFCDEFE9),
    onTertiaryContainer = Color(0xFF00382F),
    background = Color(0xFFF6F7F9),
    onBackground = Color(0xFF14171C),
    surface = Color(0xFFFFFFFF),
    onSurface = Color(0xFF14171C),
    surfaceVariant = Color(0xFFE6E8EE),
    onSurfaceVariant = Color(0xFF4A505C), // darker than the web's muted #5d6573
    surfaceTint = Color(0xFF4F4FE0),
    inverseSurface = Color(0xFF2A2D34),
    inverseOnSurface = Color(0xFFF1F2F5),
    error = Color(0xFFBA1A1A),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFFDE2E1),
    onErrorContainer = Color(0xFF7A1010),
    outline = Color(0xFF767C89),
    outlineVariant = Color(0xFFC9CDD6),
    scrim = Color(0xFF000000),
    surfaceBright = Color(0xFFFFFFFF),
    surfaceDim = Color(0xFFDDE0E6),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFFAFBFC),
    surfaceContainer = Color(0xFFF1F2F5),
    surfaceContainerHigh = Color(0xFFECEEF2),
    surfaceContainerHighest = Color(0xFFE6E8EE),
)

val LanovaDarkColors: ColorScheme = darkColorScheme(
    primary = Color(0xFF8F8FFF), // web accent #7c7cff, lightened so it reads on raised surfaces
    onPrimary = Color(0xFF101040),
    primaryContainer = Color(0xFF3434A8),
    onPrimaryContainer = Color(0xFFE4E4FF),
    inversePrimary = Color(0xFF4F4FE0),
    secondary = Color(0xFFBCC1D4),
    onSecondary = Color(0xFF262A38),
    secondaryContainer = Color(0xFF3A3F50),
    onSecondaryContainer = Color(0xFFE0E3EE),
    tertiary = Color(0xFF5FD4C0),
    onTertiary = Color(0xFF00382F),
    tertiaryContainer = Color(0xFF0D5247),
    onTertiaryContainer = Color(0xFFBFF3EA),
    background = Color(0xFF0D0E11),
    onBackground = Color(0xFFE8EAEE),
    surface = Color(0xFF131418),
    onSurface = Color(0xFFE8EAEE),
    surfaceVariant = Color(0xFF2A2D35),
    onSurfaceVariant = Color(0xFFB4B9C4),
    surfaceTint = Color(0xFF8F8FFF),
    inverseSurface = Color(0xFFE8EAEE),
    inverseOnSurface = Color(0xFF2A2D34),
    error = Color(0xFFFF8A80),
    onError = Color(0xFF5C0A0A),
    errorContainer = Color(0xFF3B1412),
    onErrorContainer = Color(0xFFFFDAD6),
    outline = Color(0xFF8A909C),
    outlineVariant = Color(0xFF3E424B),
    scrim = Color(0xFF000000),
    surfaceBright = Color(0xFF33363E),
    surfaceDim = Color(0xFF0D0E11),
    surfaceContainerLowest = Color(0xFF0D0E11),
    surfaceContainerLow = Color(0xFF17181D),
    surfaceContainer = Color(0xFF1B1D22),
    surfaceContainerHigh = Color(0xFF23252B),
    surfaceContainerHighest = Color(0xFF2A2D35),
)

/** [dark] comes from Settings › Appearance (Light / Dark / System, resolved in MainActivity). */
@Composable
fun LanovaTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = if (dark) LanovaDarkColors else LanovaLightColors, content = content)
}
