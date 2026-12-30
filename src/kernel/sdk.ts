// Public SDK. New hosts opt into an isolated environment via createEnvironment().
import { createEnvironment } from '../core/registry/index.ts';
export * from '../core/registry/index.ts';

// Compatibility for the original plugin and kernel test fixtures only.
export const legacyEnvironment = createEnvironment();
export const { installProcessor, installBackend, installProfile, describeEngine } = legacyEnvironment;
