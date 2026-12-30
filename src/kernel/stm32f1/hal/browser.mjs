import { installF103 } from './index.ts';
import { checkBoard } from '../browser-board.mjs';
import wasm from '../../../lab/stm32-f1/hal/stm32f103.wasm';
import thermal from '../../../lab/stm32-f1/hal/hal.bin';
import button from '../../../lab/stm32-f1/button.bin';

installF103();
const files = new Map([['stm32f103.wasm', wasm], ['button.bin', button], ['thermal.bin', thermal]]);
export const check = () => checkBoard(files);
