// Pro 4.1.128 draws one diagonal mask per disabled flag. These are the
// last two arguments to create(), for a verified SimulIDE copy ONLY.
export const simulationFlags = [true, true] as const; // addIntoBom, addIntoPcb

// Migrate the old converter's double mask only on an explicit conversion.
// Do not touch unrelated instruments, individual masks or a source page.
export async function restoreSimulationSymbols(parts: ISCH_PrimitiveComponent[], ensure: () => Promise<void>) {
	const api = eda.sch_PrimitiveComponent;
	for (const part of parts) {
		if (part.getState_AddIntoBom() !== false || part.getState_AddIntoPcb() !== false)
			continue;
		const id = part.getState_PrimitiveId();
		const uid = part.getState_OtherProperty()?.CosimUID;
		if (!uid)
			continue;
		await ensure();
		const p = await api.get(id);
		if (p?.getState_OtherProperty()?.CosimUID !== uid || p.getState_AddIntoBom() !== false || p.getState_AddIntoPcb() !== false)
			throw new Error('仿真元件已改变，取消显示更新');
		await ensure();
		const updated = await api.modify(id, { addIntoBom: true, addIntoPcb: true });
		const check = await api.get(id);
		if (!updated || !check?.getState_AddIntoBom() || !check.getState_AddIntoPcb())
			throw new Error(`${part.getState_Designator()} 未解除仿真副本的双重屏蔽`);
	}
}
