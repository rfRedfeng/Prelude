import type { FirmwareFile } from '../../core/contracts/index.ts';
import type { EspChip } from './c3-image.ts';
import type { EspManifest } from './flash-manifest.ts';
import { checkedLayout, checkImage, checkSegment, defaultTable, imageKind, maxImage, readPartitions, sector } from './c3-image.ts';
import { parseEspManifest } from './flash-manifest.ts';

interface Placement extends FirmwareFile {
	offset: number;
}

const path = (name: string) => name.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');
const base = (name: string) => path(name).split('/').pop()!;
const hex = (offset: number) => '0x' + offset.toString(16).toUpperCase();
const guide = '请选择 build 目录、同时选三个 .bin 或使用合并镜像';

function fromManifest(manifest: EspManifest, binaries: FirmwareFile[]) {
	const remaining = new Set(binaries);
	const placements = manifest.files.map(({ name, offset }) => {
		const matches = binaries.filter(file => path(file.name) === name || (file.name === base(name)
			&& manifest.files.filter(f => base(f.name) === file.name).length === 1));
		if (!matches.length) throw Error(`烧录清单缺少文件 ${name}，请选择完整的 build 目录`);
		if (matches.length !== 1 || !remaining.delete(matches[0])) throw Error(`烧录清单中的 ${name} 匹配到重复文件`);
		return { name, offset, bytes: matches[0].bytes };
	});
	if (remaining.size) throw Error('所选文件不全属于烧录清单，请只选同一项目的编译产物');
	return placements;
}

function fromBinaries(binaries: FirmwareFile[]): Placement[] {
	const tables = binaries.filter(f => imageKind(f.bytes) === 'partition');
	const apps = binaries.filter(f => imageKind(f.bytes) === 'application');
	const boots = binaries.filter(f => ['bootloader', 'image'].includes(imageKind(f.bytes)));
	if (tables.length > 1 || apps.length > 1 || boots.length > 1)
		throw Error('存在多个同类固件，无法确定烧录位置，请选择含烧录清单的 build 目录');
	if (apps.length + boots.length + tables.length !== binaries.length)
		throw Error('无法识别附加文件或镜像已损坏，请选择含烧录清单的 build 目录');
	const missing = [!boots.length && '引导程序 bootloader.bin', !tables.length && '分区表 partition-table.bin', !apps.length && '应用程序 app .bin'].filter(Boolean);
	if (missing.length) throw Error(`缺少${missing.join('、')}。${guide}`);
	const partitions = readPartitions(tables[0].bytes, defaultTable).filter(p => p.app);
	if (partitions.length !== 1)
		throw Error('分区表中有多个应用分区，不能猜测写入位置，请选择含烧录清单的 build 目录');
	return [{ ...boots[0], offset: 0 }, { ...tables[0], offset: defaultTable }, { ...apps[0], offset: partitions[0].offset }];
}

function orderFiles(plan: readonly Placement[]) {
	if (!plan.length) throw Error('请至少选择一个要写入的固件文件');
	const sorted = [...plan].sort((a, b) => a.offset - b.offset);
	let end = 0;
	for (const file of sorted) {
		if (!Number.isSafeInteger(file.offset) || file.offset < 0) throw Error('Flash 地址必须是非负整数');
		if (!(file.bytes instanceof Uint8Array) || !file.bytes.length) throw Error(`${file.name} 为空或无效`);
		if (file.offset < end) throw Error(`固件写入范围重叠 · ${file.name}`);
		end = file.offset + file.bytes.length;
		if (end > maxImage) throw Error('写入超出 16 MiB Flash 范围');
	}
	return { sorted, end };
}

function destination(file: Placement, partitions: ReturnType<typeof readPartitions>) {
	const partition = partitions.find(p => p.offset === file.offset);
	if (!partition?.app && imageKind(file.bytes) === 'application') {
		const options = partitions.filter(p => p.app).map(p => hex(p.offset));
		const reason = partition ? '指向数据分区' : '与分区表不符';
		throw Error(`应用程序 ${file.name} 的地址 ${hex(file.offset)} ${reason}，应用分区起始地址为 ${options.join('、')}`);
	}
	if (!partition || file.bytes.length > partition.size)
		throw Error(`${file.name} 的烧录地址 ${hex(file.offset)} 或大小与分区表不符，请核对分区起始地址`);
	if (partition.type === 2 || partition.type === 3)
		throw Error(`${hex(file.offset)} 是保留的引导程序或分区表区域，不能写入数据`);
	return partition;
}

function apply(chip: EspChip, bytes: Uint8Array, files: Placement[], partitions: ReturnType<typeof readPartitions>) {
	const apps: Placement[] = [];
	for (const file of files) {
		const partition = destination(file, partitions);
		const kind = imageKind(file.bytes);
		if (partition.app) {
			if (kind !== 'application') throw Error(`${file.name} 不是 ESP-IDF 应用程序`);
			// Check the actual file before filling gaps. A later data partition
			// must not mask a truncated app digest with erased bytes.
			checkSegment(file.bytes, chip, true);
			apps.push(file);
			// The new image may be shorter. Do not leave stale program bytes
			// in this slot or erase the following OTA slot.
			bytes.fill(0xFF, partition.offset, partition.offset + partition.size);
		}
		else if (kind !== 'unknown') {
			throw Error(`${file.name} 不是数据分区文件，请核对应用程序的写入地址`);
		}
		bytes.set(file.bytes, file.offset);
	}
	return apps;
}

function combine(chip: EspChip, plan: readonly Placement[], manifest?: EspManifest) {
	const { sorted, end } = orderFiles(plan);
	const boot = sorted[0];
	if (boot.offset !== 0 || (manifest?.bootloader && boot.name !== manifest.bootloader))
		throw Error('缺少位于地址 0 的引导程序');
	checkSegment(boot.bytes, chip);
	const tables = sorted.filter(file => manifest?.partition
		? file.name === manifest.partition : imageKind(file.bytes) === 'partition');
	if (tables.length !== 1 || imageKind(tables[0].bytes) !== 'partition' || tables[0].bytes.length > sector)
		throw Error('无法确定分区表，请核对烧录地址与分区表文件');
	const [table] = tables;
	const partitions = readPartitions(table.bytes, table.offset);
	const bytes = new Uint8Array(end).fill(0xFF);
	bytes.set(boot.bytes);
	bytes.set(table.bytes, table.offset);
	const apps = apply(chip, bytes, sorted.filter(file => file !== boot && file !== table), partitions);
	const app = manifest?.app ? apps.find(f => f.name === manifest.app) : apps[0];
	if (!app) throw Error('未将应用程序写入正确的应用分区');
	checkedLayout(bytes, chip, table.offset);
	const extra = sorted.length > 3 ? `，另含 ${sorted.length - 3} 个文件` : '';
	return {
		name: base(app.name), bytes,
		summary: `已合并引导程序 0x0、分区表 ${hex(table.offset)}、应用 ${hex(app.offset)}${extra}`,
	};
}

// Any write at address zero starts a new image. Without it only complete
// application and data partitions from a verified current layout are writable.
export function writeEspFlash(chip: EspChip, files: readonly Placement[], current?: Uint8Array) {
	if (files.some(file => file.offset === 0)) {
		if (files.length > 1) return combine(chip, files);
		const { sorted: [image] } = orderFiles(files);
		if (!checkedLayout(image.bytes, chip)) throw Error('地址 0 需要完整的合并镜像或同时选择引导程序、分区表和应用');
		return { name: base(image.name), bytes: Uint8Array.from(image.bytes), summary: '已写入完整合并镜像 0x0' };
	}
	const { sorted, end } = orderFiles(files);
	const layout = current && checkedLayout(current, chip);
	if (!current || !layout) throw Error('仅更新分区前，请先导入含引导程序、分区表和应用的完整固件');
	if (sorted.some(f => f.offset <= layout.table || ['bootloader', 'partition'].includes(imageKind(f.bytes))))
		throw Error('不能单独更换引导程序或分区表，请同时提供新的引导程序、分区表和应用');
	const bytes = new Uint8Array(Math.max(end, current.length)).fill(0xFF);
	bytes.set(current);
	const apps = apply(chip, bytes, sorted, layout.partitions);
	checkedLayout(bytes, chip, layout.table);
	const updates = sorted.map(f => (apps.includes(f) ? '应用 ' : '数据 ') + hex(f.offset));
	return {
		name: base((apps[0] ?? sorted[0]).name), bytes,
		summary: `已更新${updates.join('、')}，保留原引导程序和分区表`,
	};
}

// Host adapters supply only explicitly selected files. The kernel neither
// enumerates the build directory nor executes esptool command-line arguments.
export function assembleEsp(chip: EspChip, files: readonly FirmwareFile[]): FirmwareFile & { summary?: string } {
	if (!files.length) throw Error(guide);
	for (const file of files) {
		if (!file.bytes.length || file.bytes.length > maxImage) throw Error(`${base(file.name)} 为空或超过 16 MiB`);
	}
	const manifests = files.filter(f => /^(flasher_args\.json|flash_args)$/i.test(base(f.name)));
	if (manifests.length > 1) throw Error('存在多个烧录清单，请选择一个 build 目录');
	const binaries = files.filter(f => f !== manifests[0]);
	if (manifests.length) {
		const manifest = parseEspManifest(manifests[0].name, manifests[0].bytes);
		if (manifest.chip && manifest.chip !== chip) throw Error(`烧录清单芯片与 ESP32-${chip} 不匹配`);
		return combine(chip, fromManifest(manifest, binaries), manifest);
	}
	if (binaries.length === 1) {
		const [{ name, bytes }] = binaries;
		if (imageKind(bytes) === 'partition') throw Error(`只选了分区表，缺少引导程序与应用程序。${guide}`);
		checkImage(bytes, chip);
		if (imageKind(bytes) === 'image' && /(^|[-_.])bootloader\.bin$/i.test(base(name)) && bytes.length <= defaultTable)
			throw Error(`只选了引导程序，缺少分区表和应用程序。${guide}`);
		return { name: base(name), bytes };
	}
	return combine(chip, fromBinaries(binaries));
}
