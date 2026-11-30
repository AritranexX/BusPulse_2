package com.buspulse.trip

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

class TripEngineTest {
    private val road = TestSupport.road()
    private val route = TestSupport.encode(road)
    private val total = TestSupport.lengthKm(road)
    private val end = road.last()

    private fun params(route: String? = this.route, startKm: Double = 0.0) =
        TripParams("WB63A1234-lq2k3", "coochbehar", "WB 63 A 1234", end.first, end.second, total, route, startKm)

    private fun fix(p: Pair<Double, Double>, t: Long, acc: Float? = 8f, speed: Float? = 10f) = Fix(p.first, p.second, acc, speed, t)

    // ---- accuracy ----
    @Test fun accuracy_over35mIsIgnored_exactly35Accepted() {
        val e = TripEngine(params())
        val p = TestSupport.at(road, 0.3)
        assertFalse(e.onFix(fix(p, 1000, acc = 35.01f), 1000).accepted)
        assertEquals("accuracy", e.onFix(fix(p, 1000, acc = 80f), 1000).reason)
        assertTrue(e.onFix(fix(p, 1000, acc = 35f), 1000).accepted)
    }

    @Test fun accuracy_missingOrNaNIsNotTrusted() {
        val e = TripEngine(params())
        val p = TestSupport.at(road, 0.3)
        assertFalse(e.onFix(fix(p, 1, acc = null), 1).accepted)
        assertFalse(e.onFix(fix(p, 1, acc = Float.NaN), 1).accepted)
        assertFalse(e.onFix(Fix(Double.NaN, 89.0, 5f, 3f, 1), 1).accepted)
        assertNull(e.lat) // nothing was recorded from the rejected fixes
    }

    // ---- speed ----
    @Test fun speed_dopplerTimes3point6() {
        val e = TripEngine(params())
        e.onFix(fix(TestSupport.at(road, 0.3), 1000, speed = 10f), 1000)
        assertEquals(36.0, e.speedKmh, 1e-9)
    }

    @Test fun speed_zeroDopplerIsAStandstillNotAMissingValue() {
        val e = TripEngine(params())
        e.onFix(fix(TestSupport.at(road, 0.3), 1000, speed = 0f), 1000)
        assertEquals(0.0, e.speedKmh, 1e-9)
        assertNull(e.lastMoveAt)
    }

    @Test fun speed_deltaFallbackWhenTheOsGivesNone() {
        val e = TripEngine(params())
        val a = TestSupport.at(road, 0.30)
        e.onFix(fix(a, 0, speed = null), 0) // first fix: nothing to compare with
        assertEquals(0.0, e.speedKmh, 1e-9)
        // move ~100 m north-south in 10 s => ~36 km/h
        val b = (a.first - 0.0009) to a.second
        e.onFix(fix(b, 10_000, speed = null), 10_000)
        val metres = TripMath.haversineM(a.first, a.second, b.first, b.second)
        assertEquals(metres / 10.0 * 3.6, e.speedKmh, 0.1)
    }

    @Test fun speed_clampedAndTinyValuesBecomeZero() {
        val e = TripEngine(params())
        e.onFix(fix(TestSupport.at(road, 0.3), 1000, speed = 100f), 1000)
        assertEquals(120.0, e.speedKmh, 1e-9)
        e.onFix(fix(TestSupport.at(road, 0.31), 2000, speed = 0.3f), 2000) // 1.08 km/h = GPS noise
        assertEquals(0.0, e.speedKmh, 1e-9)
    }

    // ---- progress ----
    @Test fun progress_followsTheRoadAndNeverGoesBackwards() {
        val e = TripEngine(params())
        e.onFix(fix(TestSupport.at(road, 0.50), 1000), 1000)
        val half = e.currentKm
        assertEquals(total / 2, half, total * 0.03)
        e.onFix(fix(TestSupport.at(road, 0.40), 2000), 2000) // GPS jitter backwards
        assertEquals(half, e.currentKm, 1e-9)
        e.onFix(fix(TestSupport.at(road, 0.60), 3000), 3000)
        assertTrue(e.currentKm > half)
    }

    @Test fun progress_offTheRoadReportsPositionButPausesProgress() {
        val e = TripEngine(params())
        e.onFix(fix(TestSupport.at(road, 0.40), 1000), 1000)
        val km = e.currentKm
        val m = TestSupport.at(road, 0.60)
        val out = e.onFix(fix(m.first to m.second + 0.02, 7000), 7000) // ~2 km off the road
        assertTrue(out.accepted)
        assertEquals(km, e.currentKm, 1e-9)
        assertEquals(m.second + 0.02, e.lat?.let { e.lon }!!, 1e-9)
    }

    @Test fun progress_withoutRouteUsesDistanceToTheFinalStop() {
        val e = TripEngine(params(route = null))
        e.onFix(fix(TestSupport.at(road, 0.5), 1000), 1000)
        val straight = TripMath.haversineKm(TestSupport.at(road, 0.5).first, TestSupport.at(road, 0.5).second, end.first, end.second)
        assertEquals(total - straight * 1.22, e.currentKm, 0.05)
    }

    @Test fun progress_resumeFromStartKm() {
        val e = TripEngine(params(startKm = 3.0))
        assertEquals(3.0, e.currentKm, 1e-9)
        e.onFix(fix(TestSupport.at(road, 0.05), 1000), 1000) // behind the resume point: stays at 3.0
        assertEquals(3.0, e.currentKm, 1e-9)
    }

    // ---- arrival (the 200 m rule) ----
    private fun metresBefore(m: Double): Pair<Double, Double> {
        // walk back from the final stop along the last road segment direction until `m` metres away
        val a = road[road.size - 2]
        val dLat = end.first - a.first
        val dLon = end.second - a.second
        val segM = TripMath.haversineM(a.first, a.second, end.first, end.second)
        val f = m / segM
        return (end.first - dLat * f) to (end.second - dLon * f)
    }

    @Test fun arrival_insideTheRadiusCompletesTheTrip() {
        val e = TripEngine(params())
        val p = metresBefore(199.0)
        assertEquals(199.0, TripMath.haversineM(p.first, p.second, end.first, end.second), 1.0)
        val out = e.onFix(fix(p, 1000), 1000)
        assertTrue(out.completed)
        assertTrue(e.completed)
        assertNull(out.write) // the completion write is the caller's final COMPLETED update, not a progress update
        assertEquals(total, e.currentKm, 1e-9)
        assertEquals(0.0, e.speedKmh, 1e-9)
    }

    @Test fun arrival_justOutsideTheRadiusKeepsGoing() {
        val e = TripEngine(params())
        val out = e.onFix(fix(metresBefore(205.0), 1000), 1000)
        assertFalse(out.completed)
        assertFalse(e.completed)
    }

    @Test fun arrival_usesStraightLineDistanceToTheFinalStopNotProgress() {
        // a bus that is 150 m from the destination but whose projected progress is behind still completes
        val e = TripEngine(params())
        assertTrue(e.onFix(fix(metresBefore(150.0).let { it.first to it.second + 0.0003 }, 1000), 1000).completed)
    }

    @Test fun arrival_poorAccuracyFixCannotCompleteTheTrip() {
        val e = TripEngine(params())
        assertFalse(e.onFix(fix(end, 1000, acc = 120f), 1000).completed)
        assertTrue(e.onFix(fix(end, 2000, acc = 10f), 2000).completed)
    }

    @Test fun arrival_afterCompletionFurtherFixesAreRefused() {
        val e = TripEngine(params())
        e.onFix(fix(end, 1000), 1000)
        val again = e.onFix(fix(TestSupport.at(road, 0.5), 2000), 2000)
        assertFalse(again.accepted)
        assertEquals("completed", again.reason)
    }

    @Test fun arrival_customRadius() {
        val e = TripEngine(params().copy(arrivalRadiusM = 50.0))
        assertFalse(e.onFix(fix(metresBefore(120.0), 1000), 1000).completed)
        assertTrue(e.onFix(fix(metresBefore(40.0), 2000), 2000).completed)
    }

    // ---- write throttle + movement ----
    @Test fun writes_firstImmediatelyThenAtMostEvery5Seconds() {
        val e = TripEngine(params())
        assertNotNull(e.onFix(fix(TestSupport.at(road, 0.10), 1000), 1000).write)
        assertNull(e.onFix(fix(TestSupport.at(road, 0.11), 2000), 2000).write)
        assertNull(e.onFix(fix(TestSupport.at(road, 0.12), 5999), 5999).write)
        assertNotNull(e.onFix(fix(TestSupport.at(road, 0.13), 6000), 6000).write)
        assertNull(e.onFix(fix(TestSupport.at(road, 0.14), 7000), 7000).write)
    }

    @Test fun lastMoveAt_setOnlyOnceTheBusReallyMoves() {
        val e = TripEngine(params())
        e.onFix(fix(TestSupport.at(road, 0.10), 1000, speed = 0f), 1000)
        assertNull(e.lastMoveAt)
        e.onFix(fix(TestSupport.at(road, 0.10), 2000, speed = 0f), 2000)
        assertNull(e.lastMoveAt)
        e.onFix(fix(TestSupport.at(road, 0.12), 3000, speed = 9f), 3000)
        assertEquals(3000L, e.lastMoveAt)
    }

    // ---- payloads ----
    private fun fatEngine(): TripEngine {
        // worst-case widths: 3-digit km, 13-digit timestamps, 5-decimal lat/lon
        val e = TripEngine(params().copy(totalTripKm = 999.99, startKm = 123.45))
        return e
    }

    @Test fun payload_progressUpdateIsUnder130Bytes_withTheWebAppsFieldNames() {
        val e = fatEngine()
        val out = e.onFix(Fix(26.31234, 89.44561, 8f, 11.4f, 1_766_000_000_000L), 1_766_000_000_000L)
        // bus moved => lastMoveAt is present: the largest shape of a progress update
        val json = out.write!!.compactJson()
        assertTrue("size ${json.toByteArray().size}: $json", json.toByteArray().size < 130)
        assertEquals(listOf("currentKm", "speedKmh", "lat", "lon", "lastFixAt", "lastMoveAt"), out.write!!.fieldNames)
        assertTrue(json.startsWith("{\"currentKm\":123.45,\"speedKmh\":41.0,\"lat\":26.31234,\"lon\":89.44561,\"lastFixAt\":1766000000000"))
    }

    @Test fun payload_completionUpdateIsUnder130Bytes() {
        val e = fatEngine()
        val u = e.completionUpdate(1_766_000_000_000L, reached = true)
        val json = u.compactJson()
        assertTrue("size ${json.toByteArray().size}: $json", json.toByteArray().size < 130)
        assertEquals("{\"status\":\"COMPLETED\",\"currentKm\":999.99,\"speedKmh\":0,\"completedAt\":1766000000000,\"updatedAt\":1766000000000}", json)
    }

    @Test fun payload_manualEndKeepsTheRealKm_arrivalSnapsToTheTotal() {
        val manual = TripEngine(params().copy(totalTripKm = 21.4, startKm = 7.25)).completionUpdate(5L, reached = false).compactJson()
        assertTrue(manual, manual.contains("\"currentKm\":7.25"))
        val arrived = TripEngine(params().copy(totalTripKm = 21.4, startKm = 7.25)).completionUpdate(5L, reached = true).compactJson()
        assertTrue(arrived, arrived.contains("\"currentKm\":21.40"))
    }

    @Test fun payload_numbersUseADotWhateverTheDeviceLanguage() {
        val old = Locale.getDefault()
        try {
            Locale.setDefault(Locale.GERMANY) // decimal comma
            val e = TripEngine(params())
            val json = e.onFix(fix(TestSupport.at(road, 0.4), 1000, speed = 10f), 1000).write!!.compactJson()
            assertFalse(json, json.contains(","  + "5") && json.contains("26,"))
            assertTrue(json, Regex("\"lat\":26\\.\\d{5}").containsMatchIn(json))
            assertTrue(json, json.contains("\"speedKmh\":36.0"))
        } finally {
            Locale.setDefault(old)
        }
    }

    @Test fun payload_firestoreTypedFields() {
        val e = TripEngine(params())
        val u = e.onFix(fix(TestSupport.at(road, 0.4), 1_766_000_000_123L, speed = 10f), 1_766_000_000_123L).write!!
        val f = u.firestoreFields()
        assertTrue(f, f.contains("\"currentKm\":{\"doubleValue\":"))
        assertTrue(f, f.contains("\"lastFixAt\":{\"integerValue\":\"1766000000123\"}"))
        assertTrue(f, f.contains("\"lastMoveAt\":{\"integerValue\":\"1766000000123\"}"))
        val done = e.completionUpdate(5L, reached = true).firestoreFields()
        assertTrue(done, done.contains("\"status\":{\"stringValue\":\"COMPLETED\"}"))
    }
}
