import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { capabilities, diagnostic, execute, validateSteps } from '../cli/index.mjs';
import { createHost } from '../cli/assembly.mjs';
import { assembleCircuit } from '../core/api/index.ts';
import { evaluate, plan, policyFor } from './evaluate.mjs';

export function digest(value) {
  return createHash('sha256').update(JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v
  )).digest('hex');
}

export async function verify(input, { root, budget, sessionOptions, origin = 'api' } = {}) {
  // Capture inputs before the first await. A caller can safely edit its next revision.
  const data = structuredClone(input);
  const scenario = data.case;
  const run = plan(scenario);
  validateSteps(run);
  const host = createHost(data);
  const receipt = {
    version: 1, origin, runId: randomUUID(), name: scenario.name,
    caseVersion: scenario.version, policy: policyFor(scenario),
    hashes: { circuit: digest(data.circuit), assets: digest(data.assets), case: digest(scenario) },
    models: [], engines: [], solver: host.solver.id, solverVersion: host.solver.version, clock: 'simulation-us',
  };
  try {
    const { models, errorInterrupts } = host;
    const { board, circuit } = assembleCircuit(data.circuit, models);
    receipt.models = circuit.parts.map(({ uid, profile, version }) => ({ uid, profile, version }));
    const { engines } = capabilities(host);
    receipt.engines = engines.filter(e => data.assets?.firmware?.some(b => b?.engine === e.id));
    const evidence = await execute({ ...data, case: run }, { root, budget, sessionOptions, host });
    receipt.errorInterrupts = Object.fromEntries(data.assets.firmware.map(({ uid, engine }) =>
      [uid, errorInterrupts.get(engine) ?? []]));
    const result = evaluate(scenario, evidence, receipt);
    for (const { checks } of result.steps) {
      for (const check of checks) {
        if (check.kind === 'port' || check.kind === 'pin') {
          check.network = board.controllers.find(c => c.part.uid === check.uid)?.gpio.get(check.io);
        }
      }
    }
    return { ...receipt, ...result, evidenceHash: digest(evidence), evidence };
  } catch (error) {
    return { ...receipt, status: 'unverified', stopped: false, steps: [], firstDifference: null,
      error: diagnostic(error), reason: '运行或证据不完整，未作通过判定' };
  }
}

export async function saveReport(directory, report) {
  // An existing run is immutable. Require a fresh leaf even when the write is retried.
  await mkdir(dirname(directory), { recursive: true });
  await mkdir(directory);
  await writeFile(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
}
