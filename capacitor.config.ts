import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'in.buspulse.coochbehar',
  appName: 'BusPulse Cooch Behar',
  webDir: 'dist',
  android: { allowMixedContent: false },
  // Voice (Bengali/English) uses the phone's own text-to-speech engine via @capacitor-community/text-to-speech (auto-registered by cap sync).
  // The live-trip service is app-local native code (android/app/src/main/java/com/buspulse/trip), registered in MainActivity.
};

export default config;
