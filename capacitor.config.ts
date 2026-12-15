import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'dev.skitracker.app',
  appName: 'Ski Tracker',
  webDir: 'dist',
  android: {
    // bez tego aktualizacje lokalizacji stają po ~5 min w tle (zalecenie autorów wtyczki)
    useLegacyBridge: true,
  },
}

export default config
