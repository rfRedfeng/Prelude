// Recognize only the five-component series circuit produced by the SimulIDE editor.
// CircId is assigned on every run. Never infer it from the designator or part order.
export function nativeLoop(xml) {
  if (typeof xml !== 'string' || !xml.startsWith('<circuit ') || xml.length > 65536)
    throw Error('需要独立的 SimulIDE 单灯图页');
  const items = Array.from(xml.matchAll(/<item\s+([^>]+)>/g), match =>
    Object.fromEntries(Array.from(match[1].matchAll(/([\w]+)="([^"]*)"/g), v => [v[1], v[2]])));
  const components = items.filter(i => !['Connector', 'Wire', 'Ammeter'].includes(i.itemtype));
  const byType = type => components.find(i => i.itemtype === type);
  const sw = byType('Switch'), rail = byType('Rail'), led = byType('Led');
  const r = byType('Resistor'), ground = byType('Ground');
  if (components.length !== 5 || ![sw, rail, led, r, ground].every(c=>c?.CircId)
      || sw.Poles !== '1' || sw.DT !== 'false' || sw.Norm_Close !== 'false'
      || !['true', 'false'].includes(sw.Checked)) throw Error('只支持单路电源、常开 SPST、电阻、LED 与地');
  const peers = new Map();
  function connect(a, b) {
    if (!a || !b || a === b || peers.has(a) || peers.has(b)) throw Error('存在无效接线或分支');
    peers.set(a, b);
    peers.set(b, a);
  }
  for (const item of items) if (item.itemtype === 'Connector') connect(item.startpinid, item.endpinid);
  const wires = new Map();
  for (const {CircId:id} of items.filter(i => i.itemtype === 'Wire')) {
    wires.set(id+'-lPin', id+'-rPin');
    wires.set(id+'-rPin', id+'-lPin');
  }
  function follow(pin) {
    let next = peers.get(pin);
    const visited = new Set();
    while (wires.has(next) && !visited.has(next)) {
      visited.add(next);
      next = peers.get(wires.get(next));
    }
    return next;
  }
  const ends = (id, left, right) => [id+'-'+left, id+'-'+right];
  function through(from, [a,b]) {
    const to = follow(from);
    if (to !== a && to !== b) throw Error('检查开关与限流电阻的串联接线');
    return to === a ? b : a;
  }
  const afterSwitch = through(rail.CircId+'-outnod', ends(sw.CircId, 'pinP0','switch0pinN'));
  const afterR = through(afterSwitch, ends(r.CircId,'lPin','rPin'));
  if (follow(afterR) !== led.CircId+'-lPin' || follow(led.CircId+'-rPin') !== ground.CircId+'-Gnd')
    throw Error('检查 LED 极性和接地');
  return {switchId:sw.CircId, checked:sw.Checked==='true', railId:rail.CircId, ledId:led.CircId};
}

export function switchLevel(loop, event) {
  if (event?.updateCirID !== loop.switchId || event.attrInput !== 'Checked') return undefined;
  const value = event.updateValueStr;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw Error('无法识别开关状态');
}
