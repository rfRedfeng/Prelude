import manifest from '../extension.json' with { type: 'json' };

export type Playback = 'RUNNING' | 'PAUSED' | 'STOPPED';

// Refresh only our extension's menu. Keep the schematic, examples, instruments
// and help entries. The user decides whether Prelude is pinned in the header.
export function playbackMenus(state: Playback): ISYS_HeaderMenus {
	const menus = originalMenus();
	const group = menus.simulationSchematicSimulIDE![0];
	const run = group.menuItems!.find(item => item?.id === 'preludeRun')!;
	if (state !== 'STOPPED') {
		const label = state === 'PAUSED' ? '已暂停' : '运行中';
		group.title += ' · ' + label;
		run.title += ' · ' + label;
	}
	const actions = state === 'RUNNING' ? ['pausePrelude', 'stopPrelude']
		: state === 'PAUSED' ? ['resumePrelude', 'stopPrelude', 'step'] : ['startPrelude'];
	run.menuItems = run.menuItems!.filter(item => item?.registerFn && actions.includes(item.registerFn));
	return menus;
}

// Menu painting is separate from the engine queue. A slow menu API must not
// delay STOP or paint the result of a stale start over a newer pause.
let desired: Playback = 'STOPPED';
let updates = Promise.resolve();
export function syncPlaybackMenu(state: Playback) {
	if (desired === state || typeof eda.sys_HeaderMenu?.replaceHeaderMenus !== 'function') return;
	desired = state;
	updates = updates.then(async () => {
		if (state !== desired) return;
		try {
			await eda.sys_HeaderMenu.replaceHeaderMenus(playbackMenus(state));
		}
		catch {
			// Preserve all control paths even when dynamic menu updates fail.
			try { await eda.sys_HeaderMenu.replaceHeaderMenus(originalMenus()); }
			catch { eda.sys_Message.showToastMessage('Prelude 菜单刷新失败，请用主控面板控制联算'); }
		}
	});
}

function originalMenus(): ISYS_HeaderMenus {
	return JSON.parse(JSON.stringify(manifest.headerMenus));
}
