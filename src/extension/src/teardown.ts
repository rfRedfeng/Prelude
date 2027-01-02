// Release in order even if a tab, window or model already disappeared.
// Preserve the first failure for the caller after all resources are detached.
export async function releaseAll(...steps: (() => unknown)[]) {
	const errors: unknown[] = [];
	for (const release of steps) {
		try { await release(); }
		catch (error) { errors.push(error); }
	}
	if (errors.length) throw errors[0];
}
