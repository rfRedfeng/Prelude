// Small, closed teaching circuit. Refuse unsupported branches instead of ignoring loads.
function requireMatch(ok, message) {
  if (!ok) throw Error(message);
}

function only(items, message) {
  requireMatch(items.length === 1, message);
  return items[0];
}

export function bind(components, page) {
  const byId = new Map(page.map(p => [p.getState_UniqueId(), p.getState_PrimitiveId()]));
  const devices = Object.entries(components).map(([uid, {props, pinInfoMap}]) => {
    const pins = Object.values(pinInfoMap || {});
    const name = props.Designator;
    const pin = number => pins.find(p => String(p.number) === String(number));
    const net = number => {
      const n = pin(number)?.net;
      requireMatch(n, name + ' 的 ' + number + ' 脚未连接');
      return n;
    };
    return {name, id: byId.get(uid), part: props['Supplier Part'], value: props.Value, pins, pin, net};
  });
  const of = part => devices.filter(d => d.part === part);
  const u = only(of('C2934560'), '请打开 ESP32-C3-WROOM-02-N4 灯控实验图页');
  requireMatch(devices.length === 15 && devices.every(d => d.id && d.name)
    && new Set(devices.map(d => d.id)).size === devices.length, '仅支持本页完整的 15 件灯控电路');
  const used = new Set([u]);
  const take = (candidates, why) => {
    const device = only(candidates, why);
    requireMatch(!used.has(device), device.name + ' 支路重复');
    used.add(device);
    return device;
  };
  const v = u.net(1), g = u.net(9);
  requireMatch(v === '3V3' && g === 'GND' && u.net(2) === v && u.net(19) === g, '请检查供电、EN 和地');
  const signals = new Set([v, g]);
  const signal = n => {
    requireMatch(!signals.has(n), '网络短接或重复使用 ' + n);
    signals.add(n);
    return n;
  };
  const gpio = (pin, io) => {
    requireMatch(u.pin(pin)?.name === 'IO' + io, '封装脚号与 IO' + io + ' 不匹配');
    return signal(u.net(pin));
  };
  const resistors = new Map();
  const resistor = (code, value, net) => {
    const r = take(of(code).filter(r => [r.net(1), r.net(2)].includes(net)), net + ' 缺少唯一的 ' + value + ' 电阻');
    requireMatch(r.value === value, r.name + ' 应为 ' + value);
    resistors.set(net, r.name);
    return r.net(r.net(1) === net ? 2 : 1);
  };
  const lamps = [4, 5, 6, 7].map(io => {
    const drive = gpio(io - 1, io);
    const n = signal(resistor('C23138', '330Ω', drive));
    const led = take(of('C2856703').filter(d => d.net(2) === n && d.net(1) === g
      && d.pin(2).name === 'A' && d.pin(1).name === 'K'), '检查 IO' + io + ' 的 LED 极性、接线和型号');
    return {io, id: led.id, name: led.name, resistor:resistors.get(drive), ohms:330};
  });
  const keys = [[18, 0], [17, 1], [15, 3]].map(([pin, io]) => {
    const n = gpio(pin, io);
    const pull = resistor('C25804', '10kΩ', n);
    const rail = io === 1 ? g : v;
    requireMatch(pull === (io === 1 ? v : g), '检查 IO' + io + ' 上下拉方向');
    const key = take(of('C2888427').filter(k => {
      const a = k.net(1), b = k.net(3);
      return a === k.net(2) && b === k.net(4)
        && ((a === n && b === rail) || (a === rail && b === n));
    }), '检查 IO' + io + ' 的开关接线');
    return {io, id: key.id, name: key.name, resistor:resistors.get(n)};
  });
  requireMatch(u.pins.every(p => !p.net || [1,2,3,4,5,6,9,15,17,18,19].includes(Number(p.number))),
    '实验以外的主控脚存在连接');
  return {lamps, keys, mcu:u.name};
}
