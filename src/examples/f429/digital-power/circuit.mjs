import { installF429, moduleId } from '../../../kernel/stm32f4/index.ts';
import { createEnvironment, installPassives } from '../../../core/api/index.ts';
export function fixture() {
  const models = createEnvironment();
  installPassives(models);
  installF429(models);
  const nets = { VDD:'3V3', NRST:'3V3', GND:'GND', PA0:'FB', PB0:'PWM' };
  const pins = Object.fromEntries(models.definition(moduleId).pins.map(p => [p.role, nets[p.role] ?? null]));
  const p = (uid, profile, terminals, params = {}) => ({uid, ref:uid, profile, terminals, version:1, ...params});
  const r = (uid, P, N, ohms) => p(uid, 'generic.resistor', {P,N}, {ohms});
  const circuit = { version:1, supply:{power:'3V3',ground:'GND',volts:3.3}, omitted:[], parts:[
    p('U1', moduleId, pins),
    p('J1','prelude.dc',{VBUS:'VIN',GND:'GND'},{power:{enabled:true, volts:5, limitMa:2000}}),
    p('Q1','prelude.high-side',{VIN:'VIN',GND:'GND',PWM:'PWM',SW:'SW'}),
    r('R1','PWM','GND',10000),
    p('D1','generic.diode',{A:'GND',K:'SW'}),
    p('L1','generic.inductor',{P:'SW',N:'COIL'},{henries:470e-6}),
    r('R2','COIL','OUT',1),
    p('C1','generic.capacitor',{P:'OUT',N:'GND'},{farads:47e-6}),
    r('R3','OUT','FB',10000), r('R4','FB','GND',10000),
    r('R5','OUT','GND',50),
    p('EL1','prelude.load',{P:'OUT',GND:'GND'},{power:{mode:'CC',value:100}}),
  ] };
  const firmware = [{uid:'U1',target:'stm32f429ig',engine:'stm32f4.course',asset:'buck.bin'}];
  return { models, circuit, firmware };
}
