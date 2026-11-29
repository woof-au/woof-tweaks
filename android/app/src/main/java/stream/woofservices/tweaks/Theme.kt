package stream.woofservices.tweaks

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

// Woof white (Nov 2026): the same look as woof-services.stream — paper white, white cards, near-black ink, one blue.
internal val Brand = Color(0xFF1238FF)
internal val BrandSoft = Color(0xFFEEF2FF)
internal val Bg = Color(0xFFF3F3F1)
internal val Surface1 = Color(0xFFFFFFFF)
internal val Surface2 = Color(0xFFF6F6F4)
internal val Ink = Color(0xFF0D0D0F)
internal val Muted = Color(0xFF4F5057)
internal val Line = Color(0xFFE3E3DF)
internal val Good = Color(0xFF0F9D58)
internal val Warn = Color(0xFFB87100)
internal val WarnSoft = Color(0xFFFFF6E5)
internal val Bad = Color(0xFFD92D3A)

/** The Woof paw on a blue tile, drawn in code (no image to load). */
@Composable
internal fun PawMark(size: Dp = 64.dp) {
    Canvas(Modifier.size(size)) {
        val s = this.size.minDimension
        drawRoundRect(Brand, size = Size(s, s), cornerRadius = CornerRadius(s * 0.28f))
        val w = Color.White
        drawOval(w, topLeft = Offset(s * 0.30f, s * 0.48f), size = Size(s * 0.40f, s * 0.32f))
        listOf(0.22f to 0.36f, 0.38f to 0.24f, 0.62f to 0.24f, 0.78f to 0.36f).forEach { (x, y) ->
            drawCircle(w, radius = s * 0.075f, center = Offset(s * x, s * y))
        }
    }
}
