# BusPulse Cooch Behar

Live bus tracking for NBSTC and private syndicate buses. React 18 + Vite + Tailwind PWA, Capacitor Android wrapper, Firebase Spark (free) for live sync, **Google Maps Platform for search and route setup**.

## 1. Paste your Google Maps API key (the only place)

1. Copy `.env.example` to `.env` (it is a hidden file: use `ls -a`, or in VS Code it is shown).
2. Open `.env` and paste your key after the `=`:

```
VITE_GOOGLE_MAPS_API_KEY=AIzaSy...your-key...
```

3. In Google Cloud Console → APIs & Services → Library, enable exactly these four on the project that owns the key: **Maps JavaScript API, Places API (New), Routes API, Geocoding API**, and turn billing on. The app uses only current APIs: Places `AutocompleteSuggestion` + `Place.fetchFields()` for the two place boxes, Routes `computeRoutes` (DRIVE) for the road, and the Geocoder (Geocoding API) to name the villages and towns the road passes through. No legacy Directions, Distance Matrix or legacy Places call remains, and there is no bus-stop search.
4. Restrict the key (Credentials → your key):
   - *API restrictions*: only Maps JavaScript API, Places API (New), Routes API, Geocoding API.
   - *Website restrictions (HTTP referrers)*: add every address you use, for example
     `http://localhost:5173/*`, `https://YOUR-SITE.pages.dev/*`, `https://*.trycloudflare.com/*` (testing tunnel) and **`https://localhost/*`** (needed by the Android app: its WebView runs on that origin).

Restart `npm run dev` after editing `.env`. For GitHub Actions builds add the same value as repository secret `VITE_GOOGLE_MAPS_API_KEY`.

## 2. Run with HTTPS (phones block GPS on plain http://)

Phone browsers only give `navigator.geolocation` to **https://** pages (or localhost on the same device).

**Fastest, free, no account: a temporary HTTPS tunnel to your laptop**
```bash
npm install
npm run dev                          # terminal 1: http://localhost:5173
npx cloudflared tunnel --url http://localhost:5173    # terminal 2
```
(or `npm i -g cloudflared` / download from developers.cloudflare.com). It prints `https://something.trycloudflare.com`. Open that on your phone. Add `https://*.trycloudflare.com/*` to the key's referrers (step 1.4).

**Permanent: Cloudflare Pages (free)**: push to GitHub → Cloudflare Pages → build command `npm run build`, output `dist`, add the env vars (`VITE_GOOGLE_MAPS_API_KEY`, Firebase ones, `NODE_VERSION=22`). You get `https://yourapp.pages.dev`.

If the page is not HTTPS the Conductor screen shows a red alert instead of failing silently.

### If you see "Google denied the … request"
The message lists Google's reason for every method it tried. Fix in this order, wait 2 to 5 minutes, hard-refresh (Ctrl+Shift+R):
1. **Enabled APIs**: Maps JavaScript API, Places API (New), Routes API, **Geocoding API**. (Console text "legacy API … not enabled" means the project is new: enable the "(New)" / Routes ones.)
2. **Website restrictions** contain the exact address in your browser bar, e.g. `http://localhost:5173/*` (port matters; `127.0.0.1` is a different site).
3. **Billing** is linked to the project.
4. **API restrictions** on the key include every API in step 1.
5. F12 → Console shows Google's exact reason (for example `RefererNotAllowedMapError`).

## 3. How the app finds the road and the places on it

The conductor types only the **start** and the **last stop** (Google autocomplete). Everything between is found automatically, from whatever road Google routes, with nothing hard-coded. For Cooch Behar → Dinhata the list comes out as the actual villages and towns the road passes through (for example Ghughumari, Dhaluabari, Dewanhat), not bus stands.

| Phase | What happens |
|---|---|
| Typing a place (both portals) | Places API (New) `AutocompleteSuggestion` (India only, 350 ms debounce, session token). Picking one stores its **place id + name** and does 1 `Place.fetchFields({ fields: ['location'] })`. |
| Conductor, once: **Fetch Route / Auto-Populate Stops** | **0. Middle stop (mandatory).** The conductor must choose a **Middle stop** between Start Stand and Last Stop. The route is built **only through it**: two `computeRoutes` calls, Start → Middle and Middle → Last Stop, never Start → Last Stop directly, so a shorter road that skips the middle stop is never shown. A nonsense middle (not a place on the way, not on a road, too close to an end, or with no village/town name) is refused with a plain-words message and no route is created. **1. Road.** Each leg: Routes API `computeRoutes` by place id, `travelMode: DRIVE`, `TRAFFIC_UNAWARE`, alternatives requested. The **shortest main road of that leg** is chosen: fewest kilometres among Google's proposals, ignoring any alternative that is more than 30 % slower than the fastest (a back lane). The two legs are joined into one road; the middle stop is always one of the stops, at the point where the legs meet. No bus, transit or two-wheeler mode. Field mask `routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline`. **2. Distance.** The polyline is decoded with `google.maps.geometry.encoding.decodePath()` and measured with `spherical.computeDistanceBetween()`. **3. Places.** Every **500 m** of road (and at both ends) the point is reverse-geocoded (Geocoder / Geocoding API) and the place name is taken from these tags in this order: `locality`, `sublocality_level_1`, `sublocality_level_2`, `neighborhood` (never the block `administrative_area_level_3`, such as "Dinhata - I"), always requested in English (`language: "en"`, also on every Nearby Search). Refused: the origin city, the destination city, the district (`administrative_area_level_2`), bare directions (West / East / North / South), generic labels (New Colony, New Coloni, Line Par, Ward) and block patterns (`- I`, `- II`, `Block`); a refused name falls through to the next tag. If nothing usable is left (nothing, or only the parent city / district) the point is named by Nearby Search (600 m, English, `locality`, `sublocality`, `bus_station`, `train_station`; " Bus Stand" / " Railway Station" removed; at most 80 such lookups per route). All names are Title Case. Every place appears once in the whole route: a later occurrence or a spelling variant ("Ghughumari" / "Ghugumari", "Dhaliabari" / "Dhaluabari", "Hazara" / "Hazrahat": lower-case, spaces removed, within 2 edits, or the same consonants within 1 edit, or the same consonants plus a place suffix such as -hat / -bari) merges into the first. **4. Entry points.** Each time the name changes, a short bisection (up to 5 more lookups, to ~150 m) finds where the road **enters** that place. That distance in km is the stop's `km` (cumulative) and the km from the previous stop is its `stepKm`. The start's own town and the destination's own town are not repeated as stops; stretches with no name never create a stop. **5. Hub score (Places API (New) `searchNearby`, once per stop, 800 m radius).** For `bus_station, transit_station, train_station, police, post_office, bank, hospital, supermarket, school` the stop's `scaleScore` = 15 if Google calls it a `locality` + per nearby place (20 bus/train station, 10 police/hospital, 5 bank/post office, 2 anything else, + min(ratings/10, 15)). **6. Tiers.** Origin, destination and the conductor's middle stop are `major`. Between origin and destination there are never more than **3** major stops (the middle stop is one of them): the highest-scoring hubs with `scaleScore ≥ 40`, each at least **5 km** (road) from every other major stop, and only a `locality` / `sublocality_level_1` place or one with a bus / train station near it (never a bare neighborhood or `sublocality_level_2`). Everything else is `minor`. If `searchNearby` fails the route still works (warning shown; only the middle stop is major). |
| Display | Map with the road and A / place / B markers, plus the list of places in road order: each place's cumulative km and `+km` from the previous one; start 0.0 km, last stop = total. Shows "Powered by Google, ©YEAR Google". |
| **Start Journey** and after | **No Google calls.** Phone GPS only. Each fix is projected onto the stored road, giving the bus's progress in km. **Crossing a place**: the moment progress reaches a place's entry km, that place is marked *Passed* and the next one becomes *Approaching* with the **road distance remaining** (its km minus the bus's progress). There is no radius around any stop, and a missed GPS fix cannot skip a place. In the **browser** the trip ends when the bus reaches the end of the road (the last 50 m of GPS noise allowed for); in the **Android app** the trip service ends it within 200 m of the final stop (section 6). |

Place names come from Google's reverse geocoder, so very small hamlets Google has no name for will not appear, and the lookup spacing (500 m) means a place shorter than that can be missed on a fast pass. Long routes widen the spacing so setup never makes more than about 400 lookups plus the refinements. Setup costs roughly one geocode per 500 m (a 25 km route ≈ 50 lookups) plus one Nearby Search (New) per stop for the hub score (`userRatingCount` is an Enterprise-tier field: keep an eye on that SKU).

**Built-in city stops.** A route that **starts** in Cooch Behar, Alipurduar or Mathabhanga always carries that city's built-in stops (`src/lib/cityStops.ts`: 10, 7 and 5 names; names only, no links). Each name is looked up on Google Places (Text Search (New), biased to the start city) when you tap *Fetch Route*, placed at the nearest point of the bus's road (within 500 m), and added as an ordinary intermediate stop in road order: it appears on the map, in the timeline and is tracked like every other stop. Stops that are not on this bus's road (for example in the opposite direction), the start place itself, the last stop and the middle stop are not repeated; anything left out or not found is listed in a plain-words note under the route. A place Google also finds by itself is listed once. All other stops are discovered exactly as before. The start city is the town Google names at the start (the start place's own name if none).

Commuters: a bus is "approaching your stop" until it enters your place, "here now" while it is inside it, and "already passed" once it crosses into the next place.

Errors (quota, refused API, missing key, no route, GPS denied, non-HTTPS, GPS far from the road) appear on screen in plain words.

**Demo Simulation Mode** (Conductor → tick the toggle before *Start Journey*): a virtual bus drives the real route at 45 km/h and needs no GPS. Choose 1× (real time) or 5× / 10× / 30× time compression for a stage demo. It uses the same pipeline as real GPS.

## 4. Quick tester walkthrough
1. Conductor tab → tap a test badge (e.g. `ETM-NB-4092`), any name, 6-digit PIN twice → *Verify & register*.
2. Start Stand = `Cooch Behar Bus Stand`, Choose a Middle stop = `Ghughumari`, Last Stop = `Dinhata Bus Stand` (pick each from the Google list), plate `WB 63 A 1234` → **Fetch Route / Auto-Populate Stops**. Check the list of places on the way; *Publish trip*.
3. Tick **Demo Simulation Mode** → **Start Journey**. Watch the timeline: each place turns "Passed" as the bus crosses into it, the next one shows "Approaching · x km to go", speed shows ~45 km/h.
4. Commuter tab (second tab/phone): Boarding `Cooch Behar`, Destination `Dinhata` → live strip, ETA, Bengali/English voice.

### Voice (Bengali / English ETA)
The **বাংলা / English** buttons read the next bus's ETA aloud.
- **Android app**: uses the phone's own text-to-speech engine through `@capacitor-community/text-to-speech` (`src/lib/voice.ts`). It works offline and does not depend on the WebView's `speechSynthesis`, which is missing or silent for Bengali there. `npx cap sync android` (run by `scripts/cap-sync.sh` and the GitHub workflow) registers the plugin; the plugin's own manifest adds the `TTS_SERVICE` query Android 11+ needs. No new permission is required.
- **Website / PWA**: falls back to the browser's `speechSynthesis`.
- **Bengali is never read with another language's voice.** If the phone has no Bengali voice, the app says so in plain words and shows **Open voice settings** (Settings → Text-to-speech output → Google → install Bengali). Bengali is accepted as `bn-IN`, `bn-BD` or `bn`; English falls back to any English voice.
- Tapping a button again replaces what is being read; leaving the screen stops it.
- `scripts/verify-apk-download.sh` fails the build if the plugin is missing from the APK or the manifest lacks the TTS query.

## 5. Live sync (Firebase Spark, free)
1. Create a Firebase project, enable **Cloud Firestore** and **Authentication → Anonymous**.
2. Fill the `VITE_FIREBASE_*` values in `.env`, rebuild. The header pill changes from *Local mode* to *Live sync*.
3. Firestore → **Rules** tab → paste the whole of `firestore.rules` → **Publish**. (The Rules Playground can test: *update* `/live_trips/coochbehar` as an authenticated user → Allowed; *get* as unauthenticated → Allowed.)

`live_trips/coochbehar` is one document `{ trips: { <tripId>: trip }, updatedAt }`. Every write is first converted to plain JSON-safe data (`src/lib/firestorePayload.ts`): the road path is **one encoded-polyline string** (Firestore forbids nested arrays), no `undefined`, no class instances. Phones receive changes through a live `onSnapshot` listener (typically < 0.5 s after the write). If a write fails, the newest state is kept and re-sent automatically (after 2 s, then 4, 8 … up to 30 s) until Firestore accepts it, and the last throttled update is always sent when the 5 s gap ends. A bus writes at most every 5 s (`LIVE_WRITE_GAP_MS` in `src/lib/store.ts`), immediately on status changes and when a stop is reached. Free plan = 20,000 writes/day ≈ 3 buses tracked all day at 5 s; raise the gap to carry more.

**If live sync does not work, the app now tells you why**, in the header pill (*Sync problem*, hover for details) and in a notice on the conductor screens:
- *Firebase keys are not set in this build*: fill `VITE_FIREBASE_*` in `.env` and rebuild (phones only see each other's buses when this is on).
- *Anonymous sign-in is switched off*: Firebase console → Authentication → Sign-in method → Anonymous → Enable.
- *Firestore refused the request*: publish `firestore.rules` (step 3).
- *Firestore database has not been created*: Firestore Database → Create database.
- *Cannot reach Firebase*: no internet; updates are kept and sent when it returns.

Commuters only READ, which the rules allow without signing in, so they receive live trips even when anonymous sign-in is not enabled; only the conductor's writes need it.

## 6. Android app: the live-trip service, APK and AAB

### 6.1 What the Android app does

**First launch, once.** A short screen explains and asks for the three things that keep a live trip alive on budget phones: (1) location, then **Allow all the time**, (2) notifications (Android 13+), (3) the battery-optimisation exemption. If all three are already granted nothing is shown. Once all three are granted, or the person taps *Not now*, a flag is saved and the app **never opens these prompts again by itself**. The only later exception: the conductor taps *Start Journey* while location itself is off, because the trip cannot run without it.

**Start Journey starts a native foreground service, and only then.** `BusLocationService` (Kotlin) is started by the conductor's *Start Journey*, never at launch and never 24/7. The app passes it the trip id, district, plate, the final stop's position, the total trip km and the road polyline.
- A persistent low-priority notification reads **"BusPulse Trip Live · [plate] — Auto-stops at Final Destination"**.
- It is `foregroundServiceType="location"`, `stopWithTask="false"` and returns `START_STICKY`. **Swiping the app out of Recents does not stop it**; if the system kills the process it is restarted from the saved trip.
- It reads `FusedLocationProviderClient`, ignores fixes worse than **35 m**, computes speed as Doppler (`location.speed * 3.6`, else distance over time), measures progress along the road, and writes **compact updates (about 120 bytes of values)** straight to `live_trips/{districtId}` at most every 5 s. The Firestore REST API is used, so no Firebase SDK or `google-services.json` is needed.
- **Auto-stop.** On every accepted fix it computes the Haversine distance to the final stop. Within **200 m** (or when the conductor taps *End Trip*) it writes `status: COMPLETED`, stops the location updates, removes the notification and calls `stopSelf()`, so no GPS or battery is used when no trip is live. If the phone is offline at that moment the COMPLETED write is retried and saved for the next app start.
- While the app is open it simply mirrors what the service reports; leaving the screen never ends a trip.

**What it needs from Firebase.** The same setup as section 5, plus **Anonymous sign-in enabled** (the service signs in anonymously to satisfy the rules). If your Firebase web API key is restricted, it must allow Android app `in.buspulse.coochbehar` (the service sends the package and signing-certificate headers) or the website referrer `https://localhost/`. A refused write is shown in the app ("Live sync refused: ...").

### 6.2 Build the APK and AAB

Needs JDK 21, Node 22, Android SDK **platform 36** and build-tools 36.0.0 (Google Play requires target SDK 36 since 31 Aug 2026; the project is on Capacitor 8.6.2, Android Gradle Plugin 8.13.0, Gradle 8.14.3, Kotlin 2.2.20).
- **GitHub Actions**: push, Actions, *Build release bundle*, Run. Download `buspulse-release-bundle.zip` (signed APK and AAB, plus the web build with the APK at `dist/downloads/buspulse-coochbehar.apk`). Secrets: `VITE_GOOGLE_MAPS_API_KEY`, `VITE_FIREBASE_*`, `BUSPULSE_KEYSTORE_B64`, `BUSPULSE_STORE_PASSWORD`.
- **Locally**: `scripts/make-keystore.sh && scripts/build-release.sh`. It runs the web tests, builds the web app, syncs Capacitor (`scripts/cap-sync.sh`, which keeps any old APK out of the app), runs the Android unit tests (`npm run android:test`), builds the signed APK and AAB, copies the APK to **`public/downloads/buspulse-coochbehar.apk`**, rebuilds `dist/`, and then runs the download check below.
- The default `versionCode` is 2 (CI uses the run number). It must be higher than the build already on phones or Android will not update it in place.

### 6.3 Check that the website serves the new APK

`npm run verify:apk` (also run by the build script and CI) checks that `public/downloads` and `dist/downloads` hold the same APK, that it is a valid APK containing the web app and no APK nested inside it, and, when `aapt2` is available, that its manifest has target SDK 36, the six permissions and `BusLocationService` as `location` with `stopWithTask=false`. It then serves `dist/` and downloads the APK over HTTP and compares size and SHA-256. Production hosts also apply `public/_headers` (APK content type, attachment).

### 6.4 Try it on a phone

1. Install the APK, open it, grant the three permissions. Close and reopen: no prompts.
2. Register as a conductor, publish a trip, tap **Start Journey**. The "Trip Live" notification appears.
3. Swipe the app out of Recents and drive. Keep an eye on `adb shell dumpsys activity services in.buspulse.coochbehar`: the service shows `isForeground=true` with `foregroundServiceType=0x00000008` (location). On a second phone the commuter app keeps showing the bus.
4. Arrive within 200 m of the last stop: the notification disappears by itself, the same `dumpsys` shows no service, and the trip is gone from commuter screens.

### 6.5 Google Play notes

Play asks for declarations that cannot be done in code: the foreground service type (*location*) and background location access (with a video and justification). The onboarding screen is the in-app disclosure. `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` is restricted by Play policy; if a review rejects it, remove that permission from `AndroidManifest.xml` and the app will open the battery settings list instead. Sideloading the APK is unaffected. Check the current policy text before submitting.

Cloud backup is disabled so a conductor's device binding can never be copied to another phone.

## 7. Verification layer (honest scope)
NBSTC ETM and RTO conductor databases are not public, so no government endpoint is called. IDs are checked against a seeded allowlist (local + Firestore `gov_allowlist`) and any ID matching `^ETM-NB-\d{4}$` or `^WB-RTO-\d{2}-\d{4}$` is accepted and enrolled. This proves the flow, not that a person is a real conductor. Replace `lookupGovId` in `src/lib/allowlist.ts` with the depot's real verification for production.

## 8. Known limits
- Places on the way are the names Google's reverse geocoder gives for points of the road (500 m apart). A hamlet Google does not name, or one shorter than the spacing, will not appear. Names are Google's: small places may show as a nearby ward or block name.
- Entry points are accurate to roughly 150 to 200 m.
- Commuters are matched to a stop by name, then within 2 km.
- The native service needs Google Play services for `FusedLocationProviderClient`; on a phone without them it reports an error instead of tracking.
- Google Maps needs internet; the saved-stand list and already-published live data still work offline.
- Firestore rules let any anonymous client write trips (prototype). Add App Check for production.
