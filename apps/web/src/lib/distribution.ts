// Compile-time selection, never controlled by the connected server or query string.
declare const __NEBULALOOM_PLAY__: boolean;
export const PLAY_BUILD = typeof __NEBULALOOM_PLAY__ !== 'undefined' && __NEBULALOOM_PLAY__;
export const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.nebulaloom.mobile';
