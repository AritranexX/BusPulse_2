package com.buspulse.trip

import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Pure maths, deliberately free of Android classes so it runs in plain JVM unit tests.
 * Mirrors src/lib/geo.ts and src/lib/polylineCodec.ts so the native service and the web app agree on every km.
 */
object TripMath {
    private const val R_KM = 6371.0088

    /** Road km are longer than straight lines; same constant as the web app (ROAD_CIRCUITY). */
    const val ROAD_CIRCUITY = 1.22

    fun haversineKm(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
        val dLat = Math.toRadians(lat2 - lat1)
        val dLon = Math.toRadians(lon2 - lon1)
        val s = sin(dLat / 2).pow(2) + cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) * sin(dLon / 2).pow(2)
        return 2 * R_KM * asin(min(1.0, sqrt(s)))
    }

    /** Great-circle distance in metres. */
    fun haversineM(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double = haversineKm(lat1, lon1, lat2, lon2) * 1000

    /** A road path with cumulative straight-line km at each vertex. */
    class Line(val lat: DoubleArray, val lon: DoubleArray) {
        val size: Int get() = lat.size
        val cumKm: DoubleArray = DoubleArray(lat.size).also { c ->
            for (i in 1 until lat.size) c[i] = c[i - 1] + haversineKm(lat[i - 1], lon[i - 1], lat[i], lon[i])
        }
        val lengthKm: Double get() = if (lat.isEmpty()) 0.0 else cumKm[lat.size - 1]
    }

    /** Google encoded polyline (precision 5). A truncated string keeps what decoded cleanly, like the web decoder. */
    fun decodePolyline(encoded: String): Line {
        val la = ArrayList<Double>()
        val lo = ArrayList<Double>()
        var i = 0
        var lat = 0
        var lon = 0
        outer@ while (i < encoded.length) {
            for (axis in 0..1) {
                var shift = 0
                var result = 0
                var b: Int
                do {
                    if (i >= encoded.length) break@outer
                    b = encoded[i++].code - 63
                    result = result or ((b and 0x1f) shl shift)
                    shift += 5
                } while (b >= 0x20)
                val d = if (result and 1 != 0) (result shr 1).inv() else result shr 1
                if (axis == 0) lat += d else lon += d
            }
            la.add(lat / 1e5)
            lo.add(lon / 1e5)
        }
        return Line(la.toDoubleArray(), lo.toDoubleArray())
    }

    data class Projection(val alongKm: Double, val offM: Double)

    /**
     * 1D projection of a GPS point onto the road: the bus's position becomes one number, km along the road.
     * Local equirectangular plane per segment (accurate to < 1 m at these scales), same as the web app.
     */
    fun project(line: Line, lat: Double, lon: Double): Projection {
        if (line.size == 0) return Projection(0.0, Double.MAX_VALUE)
        if (line.size == 1) return Projection(0.0, haversineM(line.lat[0], line.lon[0], lat, lon))
        var bestAlong = 0.0
        var bestOff = Double.MAX_VALUE
        for (i in 0 until line.size - 1) {
            val aLat = line.lat[i]
            val aLon = line.lon[i]
            val bLat = line.lat[i + 1]
            val bLon = line.lon[i + 1]
            val kx = cos(Math.toRadians((aLat + bLat) / 2))
            val bx = (bLon - aLon) * kx
            val by = bLat - aLat
            val px = (lon - aLon) * kx
            val py = lat - aLat
            val len2 = bx * bx + by * by
            var t = if (len2 == 0.0) 0.0 else (px * bx + py * by) / len2
            t = t.coerceIn(0.0, 1.0)
            val offM = haversineM(aLat + (bLat - aLat) * t, aLon + (bLon - aLon) * t, lat, lon)
            if (offM < bestOff) {
                bestOff = offM
                bestAlong = line.cumKm[i] + (line.cumKm[i + 1] - line.cumKm[i]) * t
            }
        }
        return Projection(bestAlong, bestOff)
    }
}
