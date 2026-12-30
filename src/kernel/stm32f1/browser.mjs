// Offline smoke entry for esbuild. Both firmware files and Wasm come from local assets.
import { installProcessor } from '../sdk.ts';
import { stm32f103 } from './index.ts';
import { checkBoard } from './browser-board.mjs';
import { instantiate } from '../../lab/stm32-f1/instantiate.mjs';
import wasm from '../../lab/stm32-f1/stm32f1.wasm';
import button from '../../lab/stm32-f1/button.bin';
import thermal from '../../lab/stm32-f1/thermal.bin';

installProcessor(stm32f103(instantiate));
const files = new Map([['stm32f1.wasm', wasm], ['button.bin', button], ['thermal.bin', thermal]]);
export const check = () => checkBoard(files);
