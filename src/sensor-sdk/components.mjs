// Default display. A component can register a different current-to-brightness
// response without changing either the solver or the instrument panels.
export const visibleMA = 0.05;
export function ledBrightness(currentMA) {
  if (!Number.isFinite(currentMA) || currentMA < 0) throw Error('缺少支路电流');
  return currentMA < visibleMA ? 0 : Math.min(255, Math.round(255 * Math.sqrt(currentMA / 5)));
}

// Register circuit primitives separately from the bus pack. A solver consumes
// stamps; these bindings alone do not imply transient analysis or CPU support.
export function installComponents(reg) {
  for (const [type, roles] of Object.entries({
    mcu: ['VDD', 'GND'],
    button: ['A', 'B'],
    switch: ['A', 'B'],
    led: ['A', 'K'],
    resistor: ['P', 'N'],
    capacitor: ['P', 'N'],
    inductor: ['P', 'N'],
  }))
    reg.registerCategory(type, {
      ports: roles,
      view: { button: 'contact', switch: 'contact', led: 'lamp' }[type] ?? 'original',
      validate(def) {
        if (!def.driver || def.bus.kind !== 'pins') throw Error('该类型需要引脚和宿主驱动');
      },
    });
  reg.registerView('contact', {
    plan: () => ({ mode: 'original', interaction: 'contact' }),
    action: (model, evt) => model.transact(evt),
  });
  reg.registerView('lamp', {
    plan: () => ({ mode: 'original', interaction: 'brightness' }),
    action: (model, evt) => model.transact(evt),
  });
  for (const kind of ['button', 'switch']) {
    reg.registerDriver('contact.' + kind, (def) => {
      if (def.category !== kind) throw Error('触点与类型不匹配');
      let closed = false;
      return {
        set() {
          throw Error('请发送触点事件');
        },
        reset() {
          closed = false;
        },
        transact(event) {
          const previous = closed;
          if (kind === 'button' && ['Down', 'Up'].includes(event.action)) closed = event.action === 'Down';
          else if (kind === 'switch' && event.action === 'Checked' && typeof event.value === 'boolean')
            closed = event.value;
          else return { status: 'ignored' };
          return { status: 'matched', changed: previous !== closed, closed };
        },
      };
    });
  }
  for (const [type, key] of [
    ['resistor', 'ohms'],
    ['capacitor', 'farads'],
    ['inductor', 'henries'],
  ]) {
    reg.registerDriver('circuit.' + type, (def, layout) => {
      const field = def.inputs.find((i) => i.name === key);
      if (def.category !== type || !field || field.min < 0) throw Error('缺少非负电气参数 ' + key);
      let value = field.initial;
      const nets = ['P', 'N'].map((role) => layout.pins.find((p) => p.role === role).net);
      return {
        set(name, v) {
          if (name !== key) throw Error('参数不匹配');
          value = v;
        },
        reset() {
          value = field.initial;
        },
        transact(event) {
          return event.action === 'stamp'
            ? { status: 'matched', type, nets: [...nets], [key]: value }
            : { status: 'unsupported' };
        },
      };
    });
  }
  reg.registerDriver('display.led', (def) => {
    if (def.category !== 'led') throw Error('LED 类型不匹配');
    return {
      set() {
        throw Error('需要求解器提供电流');
      },
      reset() {},
      transact({ currentMA }) {
        return { status: 'matched', brightness: ledBrightness(currentMA) };
      },
    };
  });
}
