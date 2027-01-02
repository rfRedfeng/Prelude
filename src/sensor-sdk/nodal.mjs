// Shared by the EDA transient engine and the standalone component test bench.
// Positive branch current flows from a to b. Fixed potentials are in volts.
/**
 * @typedef {{ a: string, b: string, r: number, drop: number }} Branch
 * @param {Map<string, number>} fixed
 * @param {Set<string>} nodes
 * @param {Branch[]} branches
 * @param {{ a: string, b: string, amps: number }[]} sources
 * @param {{ out: string, plus: string, minus: string, scale: number }[]} controls
 * @returns {Map<string, number>}
 */
export function voltages(fixed, nodes, branches, sources = [], controls = []) {
  const free = [...nodes].filter(n => !fixed.has(n));
  const count = free.length;
  // Bound the augmented matrix to just over 2 MiB, independent of pin count.
  if (count > 512)
    throw new Error('当前节点求解器最多支持 512 个未知节点，请缩小参与联算的电路范围');
  const index = new Map(free.map((n, i) => [n, i]));
  const matrix = free.map((_, i) => {
    const row = new Float64Array(count + 1);
    row[i] = 1e-12; // numerical reference for disconnected islands, not a pull-down
    return row;
  });
  function stamp(a, b, r, drop) {
    const i = index.get(a);
    if (i === undefined)
      return;
    const j = index.get(b);
    matrix[i][i] += 1 / r;
    if (j !== undefined)
      matrix[i][j] -= 1 / r;
    matrix[i][count] += ((fixed.get(b) ?? 0) + drop) / r;
  }
  for (const { a, b, r, drop } of branches) {
    if (!(r > 0) || !Number.isFinite(r) || !Number.isFinite(drop))
      throw Error('支路参数无效');
    stamp(a, b, r, drop);
    stamp(b, a, r, -drop);
  }
  for (const { a, b, amps } of sources) {
    const out = index.get(a);
    const into = index.get(b);
    if (out !== undefined)
      matrix[out][count] -= amps;
    if (into !== undefined)
      matrix[into][count] += amps;
  }
  // Unilateral transconductance into the output, referenced to ground.
  // Do not load either input. A controlled source breaks symmetry, so
  // pivot those systems while retaining the passive fast path.
  for (const { out, plus, minus, scale } of controls) {
    const i = index.get(out);
    if (i === undefined) throw Error('受控输出不能直连固定电源');
    for (const [net, g] of [[plus, scale], [minus, -scale]]) {
      const j = index.get(net);
      if (j === undefined) matrix[i][count] += g * fixed.get(net);
      else matrix[i][j] -= g;
    }
  }
  const active = count > 128 ? [] : undefined;
  for (let k = 0; k < count; k++) {
    if (controls.length) {
      let best = k;
      for (let i = k + 1; i < count; i++)
        if (Math.abs(matrix[i][k]) > Math.abs(matrix[best][k])) best = i;
      if (best !== k) [matrix[best], matrix[k]] = [matrix[k], matrix[best]];
    }
    const pivot = matrix[k][k];
    if (controls.length ? !Number.isFinite(pivot) || pivot === 0 : !(pivot > 0))
      throw new Error('电路矩阵奇异');
    // Build the active column list after pivoting. Large ladders and stars
    // need very few entries per row. Include any fill-in and the RHS.
    if (active) {
      active.length = 0;
      for (let j = k + 1; j <= count; j++)
        if (matrix[k][j] !== 0) active.push(j);
    }
    for (let i = k + 1; i < count; i++) {
      const ratio = matrix[i][k] / pivot;
      if (!ratio)
        continue;
      if (active) {
        for (const j of active) matrix[i][j] -= ratio * matrix[k][j];
      } else {
        for (let j = k + 1; j <= count; j++) matrix[i][j] -= ratio * matrix[k][j];
      }
    }
  }
  const result = new Map(fixed);
  for (let i = count - 1; i >= 0; i--) {
    let rhs = matrix[i][count];
    for (let j = i + 1; j < count; j++) rhs -= matrix[i][j] * result.get(free[j]);
    const v = rhs / matrix[i][i];
    if (!Number.isFinite(v))
      throw new Error('无法求解节点电压');
    result.set(free[i], v);
  }
  return result;
}

// A stabilizing matrix diagonal is not a physical reference. Include only
// active, conductive branches and capacitor companions, not ideal currents.
/**
 * @param {Map<string, number>} fixed
 * @param {Set<string>} nodes
 * @param {{a: string, b: string}[]} parts
 * @param {Set<string>} floating
 * @returns {Set<string>}
 */
export function floatingNodes(fixed, nodes, parts, floating = new Set()) {
  floating.clear();
  for (const n of nodes)
    if (!fixed.has(n)) floating.add(n);
  let before;
  do {
    before = floating.size;
    for (const { a, b } of parts) {
      if (!floating.has(a)) floating.delete(b);
      else if (!floating.has(b)) floating.delete(a);
    }
  } while (floating.size && before !== floating.size);
  return floating;
}
