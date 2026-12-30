import type { Image as CoreImage } from '../../kernel/sdk.ts';
import { installEspTargets } from '../../kernel/esp/package.ts';
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { pinEngines } from './signals/esp-profiles.ts';

export type Image = CoreImage & { example?: 'thermal' };
export type { Target } from '../../kernel/sdk.ts';
export { Targets } from '../../kernel/sdk.ts';
export type { TimedChip } from './signals/processor-port.ts';
export { event } from './signals/processor-port.ts';

installEspTargets(legacyEnvironment, pinEngines);
export const { targets } = legacyEnvironment;
