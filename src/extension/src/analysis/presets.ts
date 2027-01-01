import { pidFields } from '../../../kernel/pid-profile.ts';
type Values = Record<'kp'|'ki'|'kd'|'target',number>;
function checked(value:unknown): Values {
	const v = value as Values;
	if (!v || pidFields.some(({key,min,max}) => !Number.isFinite(v[key]) || v[key]<min || v[key]>max))
		throw Error('请检查参数范围或先保存这一组');
	return { kp:v.kp,ki:v.ki,kd:v.kd,target:v.target };
}

export class Presets {
	private local = new Map<string,Values>();
	async access(q:Record<string,unknown>, page:{project:string;frame:string}) {
		if (typeof q.slot !== 'string' || !['A','B','C'].includes(q.slot)) throw Error('请选择 A、B 或 C');
		const key = 'prelude.pid.v1.'+[page.project,page.frame,q.slot].map(encodeURIComponent).join('/');
		if (q.op === 'preset') {
			const data = checked(q.params);
			this.local.set(key,data);
			let saved = false;
			try { saved = !!await eda.sys_Storage?.setExtensionUserConfig(key,data); } catch { /* Session only. */ }
			return { notice:saved ? '参数组已保存' : '已暂存参数组，关闭图页会话后丢失' };
		}
		const preset = checked(this.local.get(key) ?? eda.sys_Storage?.getExtensionUserConfig(key));
		return { preset, notice:'参数已载入，确认后再下发' };
	}
}
