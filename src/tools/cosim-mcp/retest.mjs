import { digest } from '../../verification/index.mjs';

function locked(message) {
  throw Object.assign(new Error(message), { code: 'retest_locked' });
}

function wiring(before, after) {
  const copy = structuredClone(after);
  let change;
  for (const [i, part] of copy.parts.entries()) {
    const original = before.parts?.[i]?.terminals;
    for (const [pin, net] of Object.entries(part?.terminals ?? {})) {
      if (!original || !Object.hasOwn(original, pin) || original[pin] === net) continue;
      if (change) locked('复测只允许改动一个端子');
      change = { kind: 'wiring', uid: part.uid, pin, from: original[pin], to: net };
      part.terminals[pin] = original[pin];
    }
  }
  // Restoring the one edit must also restore the complete, ordered IR.
  if (!change || digest(copy) !== digest(before)) locked('复测须保持模型、元件参数和电源不变');
  return change;
}

function firmware(before, after) {
  // Compare the actual firmware declaration for each controller, including
  // hashes. A shared image changed for two controllers counts as two edits.
  function split({ firmware, resources, ...fields }) {
    const images = new Set(firmware.map(f => f.asset));
    const fixed = { ...fields, resources: resources.filter(r => !images.has(r.id)),
      firmware: firmware.map(({ asset, ...binding }) => binding) };
    const files = firmware.map(({ asset }) => resources.find(r => r.id === asset) ?? null);
    return { fixed, files };
  }
  const a = split(before), b = split(after);
  if (digest(a.fixed) !== digest(b.fixed)) locked('复测须保持主控、引擎和配套资源不变');
  const edits = a.files.flatMap((file, i) => digest(file) === digest(b.files[i]) ? [] : [i]);
  if (edits.length !== 1) locked('复测只允许更换一个主控的固件');
  const [index] = edits;
  return { kind: 'firmware', uid: after.firmware[index].uid, from: a.files[index], to: b.files[index] };
}

export function compare({ data: before, report }, data) {
  if (report.hashes.case !== digest(data.case)) locked('必须使用前次运行的完整用例和判据');
  const circuitChanged = report.hashes.circuit !== digest(data.circuit);
  const assetsChanged = report.hashes.assets !== digest(data.assets);
  if (circuitChanged && assetsChanged) locked('不能同时更改接线和固件');
  const change = circuitChanged ? wiring(before.circuit, data.circuit)
    : assetsChanged ? firmware(before.assets, data.assets) : { kind: 'replay' };
  return { previousRunId: report.runId, previousStatus: report.status,
    firstDifference: report.firstDifference, change };
}
