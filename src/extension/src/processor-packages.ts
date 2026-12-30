// Build-time registration only. No EDA page or firmware is opened here.
import { installF103 } from '../../kernel/stm32f1/hal/index.ts';
import { installF429 } from '../../kernel/stm32f4/index.ts';

declare const COSIM_PIN_ENGINES: boolean;
declare const COSIM_F429: boolean;
if (typeof COSIM_PIN_ENGINES !== 'undefined' && COSIM_PIN_ENGINES)
	installF103();
if (typeof COSIM_F429 !== 'undefined' && COSIM_F429)
	installF429();
