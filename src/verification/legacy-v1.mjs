// Older v1 scenarios relied on these implicit acceptance requirements. Keep
// replay compatible without applying an exercise to explicitly scoped checks.
export function legacyStepReason(inputs, checks, errorInterrupts) {
  if (inputs.some(x => ['temperature', 'humidity'].includes(x.name)
    && !checks.some(c => c.kind === 'reads' && c.uid === x.uid && (c.equals !== undefined || c.min > 0))))
    return '缺少传感器读取增量判据';
  if (checks.some(c => c.kind === 'reads' && c.equals === 0)
    && !(checks.some(c => c.kind === 'interrupts' && (c.min ?? c.equals) > 0
        && Object.hasOwn(errorInterrupts, c.uid) && errorInterrupts[c.uid]?.includes(c.irq))
      && checks.some(c => c.kind === 'current' || c.kind === 'port')))
    return '故障保护需要同时验证通信异常和输出响应';
}
