// Build-time registration only. No EDA page or firmware is opened here.
import { legacyEnvironment } from '../../kernel/sdk.ts';
import { installSTM32 } from '../../kernel/stm32-install.ts';
import { installFamilies } from '../../kernel/families/index.ts';
import { debugEngines } from './signals/esp-profiles.ts';

declare const COSIM_PIN_ENGINES: boolean;
declare const COSIM_F429: boolean;
installSTM32(legacyEnvironment, {
	debugging: debugEngines,
	f1: typeof COSIM_PIN_ENGINES !== 'undefined' && COSIM_PIN_ENGINES,
	f4: typeof COSIM_F429 !== 'undefined' && COSIM_F429,
});
if (debugEngines)
	installFamilies(legacyEnvironment);
