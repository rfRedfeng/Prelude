// 调研用纯函数。输入为可信器件档案与装配状态，不修改原始网络。
// 单一板与层级作用域内使用。net 必须是已消歧的网络 ID。
export function traceGraph(parts) {
  const edges = new Map();
  const pending = [];
  const decisions = [];
  function add(a,b,via) {
    if (!a || !b || a === b) return;
    for (const [x,y] of [[a,b],[b,a]]) {
      if (!edges.has(x)) edges.set(x, []);
      edges.get(x).push({net:y, via});
    }
  }
  for (const p of parts) {
    const {ref,pins,fit,kind,state} = p;
    if (fit === false) continue;
    if (fit !== true) { pending.push(ref); continue; }
    const link = (a,b) => add(pins[a],pins[b],ref+'['+a+'-'+b+']');
    if (kind === 'resistor') {
      // 仅接受明确的零欧标注。未知单位、DNP、空值和 R0 位号都不能触发合并。
      if (/^0(?:\.0+)?\s*(?:Ω|R|ohms?)$/i.test(String(p.value).trim())) link(1,2);
      else decisions.push(ref);
    } else if (kind === 'tsa016') {
      link(1,2); link(3,4);
      if (state === 'pressed') {
        // 同一触点组的另一脚可能悬空，不能依赖某一特定焊盘有外部网络。
        link(pins[1] ? 1 : 2, pins[3] ? 3 : 4);
      } else if (state !== 'released') pending.push(ref);
    } else if (kind === 'jumper3') {
      if (state === '12') link(1,2);
      else if (state === '23') link(2,3);
      else if (state !== 'open') pending.push(ref);
    } else if (kind === 'spst') {
      if (state === 'closed') link(1,2);
      else if (state !== 'open') pending.push(ref);
    } else pending.push(ref);
  }
  // BFS 返回一条最短证据路径，空数组表示同一原始网络。null 只代表未找到已证实路径。
  function path(start,end) {
    if (!start || !end) return null;
    const seen = new Set([start]);
    const todo = [{net:start, via:[]}];
    for (const here of todo) {
      if (here.net === end) return here.via;
      for (const e of edges.get(here.net) || []) {
        if (seen.has(e.net)) continue;
        seen.add(e.net);
        todo.push({net:e.net,via:here.via.concat(e.via)});
      }
    }
    return null;
  }
  return {path,pending,decisions};
}
