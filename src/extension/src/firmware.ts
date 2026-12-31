import type { BundledExample } from './firmware-examples.ts';
import type { Image as CoreImage } from '../../kernel/sdk.ts';
import { installEspTargets } from '../../kernel/ESP/package.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { debugEngines, pinEngines } from './signals/esp-profiles.ts';

export type Image = CoreImage & { example?: BundledExample; summary?: string; flash?: 'saved' | 'restored' | 'session' | 'exampleSaved' | 'exampleRestored' };
export type { Target } from '../../kernel/sdk.ts';
export { Targets } from '../../kernel/sdk.ts';
export type { TimedChip } from './signals/processor-port.ts';
export { event } from './signals/processor-port.ts';

installEspTargets(legacyEnvironment, pinEngines, debugEngines);
export const { targets } = legacyEnvironment;
