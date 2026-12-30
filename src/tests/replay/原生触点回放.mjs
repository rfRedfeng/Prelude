// 只接收已核对过当前会话归属的 Switch 或 Push 通道。外部输入是绝对状态。
export function contacts(sim, mapping) {
  if (
    mapping.length !== sim.board.switches.length ||
    new Set(mapping.map((m) => m.uid)).size !== mapping.length ||
    new Set(mapping.map((m) => m.channel)).size !== mapping.length ||
    mapping.some(
      (m) =>
        !/^(?:Switch|Push)-\d+$/.test(m.channel) ||
        typeof m.checked !== 'boolean' ||
        !sim.board.switches.some((s) => s.uid === m.uid),
    )
  )
    throw Error('开关映射不完整');
  const channels = new Map(mapping.map((m) => [m.channel, m.uid]));
  function apply(channel, state) {
    const uid = channels.get(channel);
    if (!uid || typeof state !== 'boolean') throw Error('未确认的开关通道或状态');
    if (sim.closed.has(uid) === state) return false;
    sim.toggle(uid);
    return true;
  }
  for (const m of mapping) apply(m.channel, m.checked);
  return (type, data) => {
    if (type === 'SESSION_STOP') channels.clear();
    if (type !== 'COMPONENT_UPDATE') return false;
    // Down/Up 已在引擎独立验证。客户端尚待核对，须由适配器确认后归一化。
    if (data?.updateCirID?.startsWith('Push-')) {
      if (!['Down', 'Up'].includes(data.attrInput)) throw Error('按键动作未确认');
      return apply(data.updateCirID, data.attrInput === 'Down');
    }
    if (data?.attrInput !== 'Checked') return false;
    return apply(data.updateCirID, data.updateValueStr);
  };
}
