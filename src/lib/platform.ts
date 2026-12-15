import { Capacitor } from '@capacitor/core'

/** true w aplikacji na Androida (Capacitor), false w PWA/przeglądarce */
export const isNative = Capacitor.isNativePlatform()
