import type { Image } from './firmware.ts';
import { completeImages, FirmwareBank, localFlash } from './firmware-bank.ts';
import { openSourceSimulation } from './schematic-page.ts';
import { readPage } from './sheet.ts';
import { isSource, ownedRails } from '../../core/devices/power.ts';

const summary = (items: string[], limit = 6) =>
	items.slice(0, limit).join('、') + (items.length > limit ? ' 等 ' + items.length + ' 项' : '');

// Inspect the current drawing, even before the editor has a session. Never
// install listeners, run the clock, or prune the live tab's volatile images.
export async function checkSchematic(images: (tab: string) => Map<string, Image> | undefined) {
	const page = await readPage();
	const view = await openSourceSimulation(page);
	const { board } = view;
	const details: string[] = [];
	const notes: string[] = [];
	let missing = false;
	if (board.controllers.length) {
		const bank = new FirmwareBank(localFlash(), msg => notes.push(msg), new Map(images(page.tabId)));
		await bank.restore(board, view.map);
		await view.ensure();
		try {
			completeImages(board, bank.images);
			details.push('已绑定固件　' + summary(board.controllers.map(c => c.part.ref)));
		}
		catch (e) {
			missing = true;
			details.push(e instanceof Error ? e.message : String(e));
		}
	}
	else details.push('当前电路无需固件');
	const sources: string[] = [], labels: string[] = [];
	for (const part of board.parts) {
		if (isSource(part) && part.power && 'volts' in part.power) {
			const name = part.model === 'RAIL' ? part.nets[1] : part.ref;
			sources.push(name + ' ' + part.power.volts + ' V' + (part.power.enabled ? '' : '（启动时断开）'));
		}
		else if (part.model === 'NET') labels.push(part.nets[1]);
	}
	// Fixed rails in ordinary netlists can also be supplied without a flag.
	// The same ownership rule as the solver excludes LDO outputs and net-only labels.
	const owned = ownedRails(board.parts);
	for (const [net, volts] of [['3V3', 3.3], ['5V', 5]] as const) {
		if (!owned.has(net) && board.parts.some(p => p.nets.includes(net))) sources.push(net + ' ' + volts + ' V（固定）');
	}
	if (!board.parts.some(p => p.nets.includes('GND') && p.model !== 'RAIL'))
		notes.push('未找到接至 GND 的器件，请核对回流路径');
	if (sources.length) details.push('供电设置　' + summary(sources));
	if (labels.length) details.push('仅连接网络　' + summary(labels));
	const open = board.omitted?.map(p => p.ref) ?? [];
	if (open.length) details.push('按开路处理　' + summary(open));
	notes.push(...board.warnings.filter(w => !open.some(ref => w.startsWith(ref + ' · '))));
	if (notes.length) details.push('请核对　' + summary(notes, 4));
	const review = !!(open.length || notes.length);
	details.push('', missing ? '双击所列主控，导入匹配固件后再检查。'
		: review ? '请先核对接线和参与范围，再用联算控制条开始。' : '用「Prelude → 联算控制条」开始。');
	details.push('检查范围为当前单页的仿真模型与固件绑定，未执行 EDA 电气规则检查。');
	await view.ensure();
	return eda.sys_Dialog.showInformationMessage(details.join('\n'),
		missing ? 'Prelude · 需要固件' : review ? 'Prelude · 请核对原理图' : 'Prelude · 原理图检查通过');
}
