export { c3Module, gpioTerminals, s3Adapter } from '../../../kernel/ESP/profiles.ts';

declare const COSIM_DEBUG: boolean;
export const debugEngines = typeof COSIM_DEBUG !== 'undefined' && COSIM_DEBUG;

declare const COSIM_PIN_ENGINES: boolean;
// Source-level tests use the full registry. The legacy bundle has no S3 assets.
export const pinEngines = typeof COSIM_PIN_ENGINES === 'undefined' || COSIM_PIN_ENGINES;
