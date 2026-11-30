# Audit: trip-scoped Android foreground location service

## How this was verified, and what was not
| Check | Result |
|---|---|
| Web/PWA: `npm test` | 174 passing (131 existing + 43 new) |
| Web: `tsc --noEmit`, `vite build`, `npx cap sync android` | clean / OK / OK (the old community GPS plugin is gone from Gradle) |
| Native logic (`TripMath`, `TripEngine`, `FirestoreWriter`): 37 JUnit tests | **pass**, compiled and run here with the Kotlin 2.2.20 compiler. They are normal JUnit 4 tests, so `npm run android:test` runs them under Gradle |
| Native Android classes (`BusLocationService`, `BusTripPlugin`, `TripPrefs`, `MainActivity`) | **type-checked against the real API 36 `android.jar`**; Capacitor and Play-services types are stubs written from the real Capacitor 8.6.2 source signatures. A deliberate-error check confirmed the type-check catches mistakes. This is not a Gradle build |
| Web download button | tested in real Chromium with a stand-in APK: link, no "missing" warning, click downloads the exact bytes. `scripts/verify-apk-download.sh` also tested on its failure cases (stale dist, missing APK, APK nested in the app) |
| **Release `.apk` / `.aab`** | **NOT built.** Gradle, the Android SDK and Maven Central are unreachable from this sandbox, so `public/downloads/buspulse-coochbehar.apk` does not exist in this delivery. `scripts/build-release.sh` and the CI workflow do it end to end |
| On-device behaviour | **NOT tested** (no device): permission dialogs, OEM battery killers, Doze, restart after process death |

## Requested behaviour
| Requirement | Status | Where |
|---|---|---|
| First launch: check fine + "all the time" location, notifications, battery exemption; one-time modal explaining each; flag saved; never prompt again | Done | `nativePermissions.ts`, `PermissionOnboarding.tsx`, `BusTripPlugin.kt`. Tests: already-granted saves flag silently; later launches do not even check; "Not now" is remembered |
| `BusLocationService.kt`: `foregroundServiceType="location"`, `stopWithTask="false"`, `START_STICKY` | Done | `AndroidManifest.xml`, `BusLocationService.kt`; `verify-apk-download.sh` checks the built manifest |
| Not started at launch; only by Start Journey with tripId, districtId, finalStopLat/Lng, totalTripKm via a plugin | Done | `useTripRunner.activate` -> `nativeTripOptions` -> `BusTrip.startTrip`. Test asserts the options |
| Persistent low-priority notification "BusPulse Trip Live · [plate] — Auto-stops at Final Destination" | Done | `IMPORTANCE_LOW`, ongoing, big text carries the exact sentence |
| Keeps reading after swipe from Recents; ignores accuracy > 35 m; Doppler speed with delta fallback | Done | `TripEngine`. 35.01 m rejected, 35 m accepted, missing/NaN rejected; Doppler x 3.6; delta fallback; clamps |
| Compact < 130-byte updates to `live_trips/{districtId}` | Done | Progress update <= 120 bytes of compact JSON (worst case), COMPLETED update <= 108 (tests with worst-case widths) |
| Auto-stop within 200 m of the final stop: COMPLETED in Firestore, stop updates, remove notification, `stopSelf()` | Done | `TripEngine` (199 m completes, 205 m does not), `BusLocationService.finish` |
| Conductor taps End Trip: same shutdown | Done | `runner.endTrip` -> `BusTrip.stopTrip` -> `finish(reached=false)`; the old "cancel" for a live trip is now COMPLETED |
| `cap sync`, rebuild `dist/`, APK to `public/downloads/`, verify the PWA button | Scripts done, **APK not built here** | `scripts/build-release.sh`, `scripts/verify-apk-download.sh`, CI |

## Decisions and consequences you should know about
1. **200 m versus your earlier "no radius" request.** You asked for the 200 m rule here, so the native service uses it exactly. The browser tracker still ends a trip at the end of the road (no radius). In the Android app either can fire first; the result is the same COMPLETED trip.
2. **Firestore writes use the REST API, not the Firebase SDK.** No `google-services.json`. It signs in anonymously, so **Anonymous sign-in must be enabled**, and a restricted web API key must allow the Android app or `https://localhost/`. The service sends `X-Android-Package`/`X-Android-Cert` for that.
3. **Version without `updatedAt`.** To stay under 130 bytes the service does not send `updatedAt`; the web app now treats the time of the latest fix as the version. It also ignores a record that holds only live fields (no published trip behind it).
4. **While the service runs, the web layer does not also write positions to Firestore** (`store.put(..., { remote: false })`), to avoid doubling writes. Stop statuses are therefore not written by the service; commuters use `currentKm`, not stop statuses.
5. **Leaving a screen or restarting the tracker never ends a trip** (`detach()` versus `stop()`). A restart is a common trap under React StrictMode; there is a test, and a mutation check showed the tests fail if it regresses.
6. **If the trip finished while the app was closed**, the next open shows it completed (and retries a COMPLETED write that could not be sent offline).
7. **Platform upgrade.** Google Play requires target SDK 36 since 31 Aug 2026, so the project moved to Capacitor 8.6.2, AGP 8.13.0, Gradle 8.14.3, Kotlin 2.2.20, compileSdk/targetSdk 36 (values from Capacitor's own template). Android 15+ draws edge to edge; `index.css` uses the safe-area insets. The old `@capacitor-community/background-geolocation` plugin was removed (the new service replaces it; two location services would show two notifications).
8. `play-services-location` is pinned to 21.3.0, the latest version I could verify; check Maven for a newer one.
9. `versionCode` default is now 2 so the new APK can update a phone that has the first build.
10. A phone without Google Play services cannot run `FusedLocationProviderClient`: the service reports an error rather than falling back.
11. Play Store: background location and `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` need declarations / may be refused (README 6.5).

---
# Previous audit: places-on-the-road route, region-crossing journey, Firestore sync

Evidence: `npm test` (131 passing), `tsc --noEmit` clean, `vite build` OK, production bundle scanned for removed strings (no `searchNearby`, `TWO_WHEELER`, `DirectionsService`, `AutocompleteService`, `PlacesService`).

## Requested behaviour
| Requirement | Status | Where / how verified |
|---|---|---|
| Start and last stop from autocomplete; every place between them listed automatically, not bus stands, not hard-coded | Done | `planRoadRoute` (src/lib/roadRoute.ts). roadRoute.test: names come from the geocoder (renamed regions produce renamed stops); an unnamed stretch creates no stop; the start's and destination's own towns are not repeated |
| No 150 m / 300 m / 200 m radius anywhere | Done | `REACHED_M`, `START_GEOFENCE_M`, `AUTO_STOP_M`, `searchNearby` removed. Stops are crossed by route progress; logic.test "a fix right beside a stop but short of its km does NOT mark it" |
| Crossing a region triggers "approaching" the next with the remaining road distance from the bus | Done | `updateStopStatuses` + `remainingKm`; ConductorTimeline shows road km left (no Haversine x 1.2); journey.test replays a whole trip: places crossed once, in order, distance to next only shrinks |
| Driving, shortest main road, no special bus flag | Done | Routes `DRIVE` only; `pickShortestMainRoad` = fewest km among alternatives, ignoring any > 1.3x slower than the fastest; two-wheeler fallback removed. roadRoute.test |
| Firestore sync works and is diagnosable | Done (see below) | store.sync.test, syncProblem.test; the real Firebase project could not be reached from here |

## Firestore defects found and fixed
1. **Reads were blocked by sign-in.** The listener waited for anonymous sign-in; if Anonymous auth was not enabled, commuters saw nothing although the rules allow public reads. Reads now need no sign-in.
2. **A failed sign-in was remembered forever.** Now retried every 8 s.
3. **A failed write was only retried if another ping happened.** A failed "completed" write was never re-sent. The newest state per trip is now queued and retried with backoff (2 s doubling to 30 s).
4. **The last update inside the 5 s throttle gap was dropped.** A trailing send now delivers it.
5. **A dead listener never recovered.** It now re-attaches every 5 s and reports why.
6. **Failures were silent** ("Connecting..." forever). The header pill and a notice on the conductor screens now state the cause and the fix (anonymous sign-in off, rules not published, database not created, keys missing, offline).

## Behaviour changes to know about
- Start Journey no longer checks distance to the start stand (needs a working GPS, or Demo mode).
- The trip ends when the bus reaches the end of the road; the last 50 m (`ARRIVAL_MARGIN_KM`) allow for GPS noise and the road ending at the stand's access point. Set it to 0 to require the exact end.
- Fixes more than 400 m from the road still pause progress (wrong trip / far away), but the screen now says how far away the GPS is.
- Commuter side: a bus has "passed" you only after it enters the next place; while inside your place it shows "Bus is in <place> now". It stays in the queue until it leaves your destination place.
- The Geocoding API is required again (names of villages). Places has no call that lists the localities on a road.

## Limits
1. Live Google and Firebase behaviour was not exercised here (no network access to either); tests use scripted fakes. In particular, which Google area type a given village has (locality, sublocality, block) decides its name, so the list on your real route may differ from expectations; check it on the Fetch Route screen.
2. A place shorter than the 500 m lookup spacing, or one Google does not name, can be missed.
3. Signed .apk/.aab were not built here (Android SDK hosts blocked).
4. Commuter matching is by name, then within 2 km of a stop.


## Middle stop (conductor trip setup)

- Choosing a middle stop is mandatory (Fetch Route and Publish stay disabled without it; the library also refuses a missing middle before any Google call).
- The road is Start → Middle plus Middle → Last Stop; there is no direct Start → Last Stop request.
- Refused in plain words: missing, too close to an end (< 1 km or < 500 m of road), far from the way (straight-line detour > 2.5×), not on a road (> 3 km from the snapped road), no road to it, or no village/town name at that point on the road.
- Not verified against live Google (no network here): the thresholds above are heuristics; tune `MIDDLE_*` constants in `src/lib/roadRoute.ts` if real routes are wrongly accepted or refused.


## Stop tiers and the expandable timeline

- Every stop of a new trip carries `km` (cumulative), `stepKm`, `scaleScore` and `tier` (`major` | `minor`). Older trips have no `tier`: they are treated as all-major, so they look exactly as before. The Android service never reads stops, so the format change does not touch it.
- Trip setup preview, the conductor's live timeline and the commuter's live strip show major stops by default and fold each run of minor stops into one pill ("••• 4 stops • +12.4 km"). In the live views the part of the road holding the bus, the next stop, or the passenger's boarding / destination stop is kept open and cannot be folded.
- Not verified against live Google (no network here): the scoring and tiering are tested against a scripted fake. Check on a real route that `Places API (New)` is enabled (otherwise setup shows a warning and falls back to the middle stop only), and watch the billing for `userRatingCount` (Enterprise tier) and one geocode per 500 m.

- Extraction rules: English only; tags `locality` > `sublocality_level_1` > `sublocality_level_2` > `neighborhood`; never the block; the origin city, destination city, district, directions, generic labels and block patterns are refused and Title Case is applied; unnamed stretches (or ones naming only the parent city / district) fall back to Nearby Search (600 m); global de-duplication with fuzzy merge. Major hubs: `locality` / `sublocality_level_1` or with a bus / train station, score >= 40, 5 km apart, at most 3 between the ends (the middle stop included).
- NOT verified against live Google: (1) Google documents `locality` / `sublocality` as response-only place types, so the fallback's `includedTypes` may be refused; the code then repeats the search with the stations only and remembers it (a bus / train station is then the only fallback name). (2) With towns first, one town can name a long run of road, so a route may list fewer, larger places than a ward-level one. Tune `PLACE_TYPES`, `MAX_FALLBACK_LOOKUPS` in `src/lib/roadRoute.ts` and `MAJOR_SCORE` / `MAX_MAJOR_HUBS` / `MAJOR_MIN_SPACING_KM` in `src/lib/stopScore.ts` after trying real routes.
