import { installComponents } from './components.mjs';
import { createRegistry } from './bank.mjs';
import { byte, check, integer, constant, list, name, text } from './spec.mjs';
// Modbus RTU frame check, low byte first.
export function rtu(data) {
  let crc = 65535;
  for (const b of data) {
    check(b, byte);
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return [...data, crc & 255, crc >>> 8];
}

const serial = { baud: integer(1, 12000000), format: constant('8N1', '8N2', '8E1', '8O1') };
const definitions = {
  custom: { ports: [], fields: { profile: name, ports: list(name, 32, 1) } },
  i2c: { ports: ['SDA', 'SCL'], fields: { address: integer(8, 119) } },
  spi: {
    ports: ['SCK', 'MOSI', 'MISO', 'CS'],
    fields: { mode: integer(0, 3), order: constant('msb', 'lsb') },
  },
  uart: { ports: ['RX', 'TX'], fields: serial },
  rs485: { ports: ['A', 'B'], fields: serial },
  'modbus-rtu': {
    ports: ['A', 'B'],
    fields: { ...serial, transport: constant('rs485'), unit: integer(1, 247) },
  },
  '1-wire': { ports: ['DQ'], fields: { rom: { ...text, pattern: '^[a-fA-F0-9]{16}$' } } },
  'single-wire': {
    ports: ['DATA'],
    fields: { profile: name, lowUs: integer(1, 1000000), highUs: integer(1, 1000000) },
  },
};

function requireThat(ok, msg) {
  if (!ok) throw Error(msg);
}
const profile = (b, e) => (e.profile === b.profile ? e.request : null);
const serialFrame = (b, e) => (b.baud === e.baud && b.format === e.format ? e.request : null);
export function standardRegistry() {
  const reg = createRegistry();
  const add = (kind, decode, extra = {}) =>
    reg.registerProtocol(kind, { ...definitions[kind], decode, ...extra });
  add('custom', profile, { ports: (b) => b.ports });
  add('i2c', (b, e) => (b.address === e.address ? e.request : null));
  add('spi', (b, e) =>
    e.selected === true && e.mode === b.mode && e.order === b.order ? e.request : null,
  );
  add('1-wire', (b, e) =>
    typeof e.rom === 'string' && e.rom.toLowerCase() === b.rom.toLowerCase() ? e.request : null,
  );
  add('single-wire', profile);
  add('uart', serialFrame);
  add('rs485', serialFrame);
  add(
    'modbus-rtu',
    (bus, event) => {
      const request = reg.get('protocol', bus.transport).decode(bus, event);
      if (!request || request.length !== 8 || request[0] !== bus.unit) return null;
      const frame = rtu(request.slice(0, -2));
      if (frame.some((b, i) => request[i] !== b)) return null;
      return request.slice(1, -2);
    },
    {
      encode: (bus, data) => rtu([bus.unit, ...data]),
      checkRule(r, size) {
        const [fn, , , , count] = r.request;
        requireThat(
          [3, 4].includes(fn) &&
            r.request.length === 5 &&
            r.request[3] === 0 &&
            count >= 1 &&
            count <= 125 &&
            r.reply[0] === fn &&
            r.reply[1] === count * 2 &&
            size === count * 2 + 2,
          'Modbus 读寄存器格式不符',
        );
      },
    },
  );
  reg.registerProtocol('pins', { ports: [], fields: {}, decode: (_b, e) => e.request });
  reg.registerView('original', { plan: () => ({ mode: 'original' }) });
  reg.registerCategory('sensor', { ports: ['VDD', 'GND'], view: 'original' });
  reg.registerCategory('connector', {
    ports: ['VDD', 'GND'],
    view: 'original',
    validate(def) {
      if (!def.driver || def.bus.kind !== 'uart') throw Error('串口连接器需要 UART 和宿主驱动');
    },
  });
  installComponents(reg);
  return reg;
}
export const defaults = standardRegistry();
