// Both readings use the branch's reference direction. A negative product
// means supplied power, e.g. a capacitor discharging into an external load.
export function withPower<T extends { drop: number | null; ma: number | null }>(sample: T) {
	const { drop, ma } = sample;
	const mw = drop === null || ma === null ? null : drop * ma;
	return { ...sample, mw: mw === 0 ? 0 : mw };
}
