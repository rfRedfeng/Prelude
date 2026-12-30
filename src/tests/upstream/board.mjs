// One path for offline and native client acceptance. The only dynamic input
// is the sensor's ambient temperature. The OLED is read after the wire solve.
import { createHost } from '../../cli/assembly.mjs';
export async function observeBoard(circuit, assets, asset) {
  const { app } = createHost({assets});
  const s = await app.createSession({circuit,firmware:assets.firmware,asset});
  const frames = [], pwm = [];
  const result = {frames, pwm};
  try {
    const start = s.inspect('U1');
    s.stepInstruction('U1');
    result.pc = [start.pc, s.inspect('U1').pc];
    for (const [value, us] of [[30,100000],[29,125000],[28,150000]]) {
      s.setInput({uid:'U2', name:'temperature', value});
      if (value === 30) {
        s.advanceTo(6000);
        const bus = s.observe();
        result.bus = {sda:bus.controllers.U1.ports[23], scl:bus.controllers.U1.ports[22],
          pull:bus.loads.find(l => l.ref === 'R2')};
      }
      s.advanceTo(us);
      const view = s.observe();
      const u1 = view.controllers.U1;
      const display = view.displays?.[0];
      frames.push({value, us, current:view.currentsMA.D1, pin:u1.ports[5], branch:view.branches.find(b => b.ref === 'D1'),
        resistor:view.loads.find(l => l.ref === 'R1'), reads:view.devices.U2.reads, writes:view.devices.U3.writes,
        log:u1.uart.slice(-128), on:display.on, pixels:display.pixels, clock:s.inspect('U1').clock});
    }
    for (let us = 150050; us <= 152000; us += 50) {
      s.advanceTo(us);
      const view = s.observe();
      pwm.push([us,view.controllers.U1.ports[6].volts,view.currentsMA.D2]);
    }
    return result;
  } finally { s.stop(); result.stopped=s.stopped; }
}
