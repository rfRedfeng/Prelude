// Build constants only. Firmware loading must not instantiate the page catalogue.
export const integrated = true;
export const topic = 'prelude-control-v1';
// Only the isolated compatibility fixture is the exclusive native renderer.
// A store extension can observe playback but cannot claim another engine's outputs.
export const compatibility = typeof PRELUDE_COMPAT !== 'undefined' && PRELUDE_COMPAT;
