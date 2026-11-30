package com.buspulse.trip

import kotlin.math.round

/** Test helpers: encode a path like the web app does, and build a straight road between two points. */
object TestSupport {
    fun encode(points: List<Pair<Double, Double>>): String {
        var out = ""
        var pLat = 0L
        var pLon = 0L
        fun enc(v: Long): String {
            var n = if (v < 0) (v shl 1).inv() else v shl 1
            val sb = StringBuilder()
            while (n >= 0x20) {
                sb.append(((0x20L or (n and 0x1f)) + 63).toInt().toChar())
                n = n shr 5
            }
            sb.append((n + 63).toInt().toChar())
            return sb.toString()
        }
        for ((la, lo) in points) {
            val a = round(la * 1e5).toLong()
            val b = round(lo * 1e5).toLong()
            out += enc(a - pLat) + enc(b - pLon)
            pLat = a
            pLon = b
        }
        return out
    }

    val START = 26.3226 to 89.4465 // Cooch Behar
    val END = 26.1300 to 89.4650   // roughly Dinhata

    /** A gently curved 24-point road START -> END. */
    fun road(): List<Pair<Double, Double>> = (0..23).map { i ->
        val t = i / 23.0
        (START.first + (END.first - START.first) * t) to (START.second + (END.second - START.second) * t + Math.sin(t * Math.PI) * 0.01)
    }

    fun lengthKm(points: List<Pair<Double, Double>>): Double =
        points.zipWithNext().sumOf { (a, b) -> TripMath.haversineKm(a.first, a.second, b.first, b.second) }

    /** A point `fraction` (0..1) of the way along the road, by index interpolation. */
    fun at(points: List<Pair<Double, Double>>, fraction: Double): Pair<Double, Double> {
        val f = fraction.coerceIn(0.0, 1.0) * (points.size - 1)
        val i = f.toInt().coerceAtMost(points.size - 2)
        val t = f - i
        return (points[i].first + (points[i + 1].first - points[i].first) * t) to (points[i].second + (points[i + 1].second - points[i].second) * t)
    }
}
