package com.buspulse.trip

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TripMathTest {
    @Test fun haversine_oneDegreeOfLatitudeIs111km() {
        assertEquals(111.19, TripMath.haversineKm(26.0, 89.0, 27.0, 89.0), 0.1)
    }

    @Test fun haversine_metresAndZero() {
        assertEquals(0.0, TripMath.haversineM(26.3, 89.4, 26.3, 89.4), 1e-9)
        // 0.001 degree of longitude at 26.3 N is about 99.7 m
        assertEquals(99.7, TripMath.haversineM(26.3, 89.4, 26.3, 89.401), 0.5)
    }

    @Test fun decodePolyline_googleReferenceExample() {
        val l = TripMath.decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@")
        assertEquals(3, l.size)
        assertEquals(38.5, l.lat[0], 1e-9); assertEquals(-120.2, l.lon[0], 1e-9)
        assertEquals(40.7, l.lat[1], 1e-9); assertEquals(-120.95, l.lon[1], 1e-9)
        assertEquals(43.252, l.lat[2], 1e-9); assertEquals(-126.453, l.lon[2], 1e-9)
    }

    @Test fun decodePolyline_roundTripAndTruncated() {
        val road = TestSupport.road()
        val l = TripMath.decodePolyline(TestSupport.encode(road))
        assertEquals(road.size, l.size)
        assertEquals(road[10].first, l.lat[10], 1e-5)
        assertEquals(0, TripMath.decodePolyline("").size)
        // a cut-off string keeps what decoded cleanly instead of throwing
        assertTrue(TripMath.decodePolyline(TestSupport.encode(road).dropLast(3)).size < road.size)
    }

    @Test fun project_alongAndOffRoad() {
        val road = TestSupport.road()
        val line = TripMath.decodePolyline(TestSupport.encode(road))
        val mid = TestSupport.at(road, 0.5)
        val p = TripMath.project(line, mid.first, mid.second)
        assertEquals(line.lengthKm / 2, p.alongKm, line.lengthKm * 0.02)
        assertTrue("on the road", p.offM < 20)
        // 1 km east of the road: still projects to the same place along it, but is ~1 km off
        val off = TripMath.project(line, mid.first, mid.second + 0.0101)
        assertEquals(p.alongKm, off.alongKm, 0.6)
        assertTrue(off.offM in 800.0..1200.0)
        // before the start and past the end clamp to the ends
        assertEquals(0.0, TripMath.project(line, 27.0, 89.4465).alongKm, 1e-6)
        assertEquals(line.lengthKm, TripMath.project(line, 25.0, 89.465).alongKm, 1e-6)
    }
}
