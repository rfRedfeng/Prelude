// Prelude: extend the SDK archive builder for simulation panels and shared resources.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import fs from 'fs-extra';
import ignore from 'ignore';
import JSZip from 'jszip';

/**
 * 将多行字符串拆分成字符串数组
 */
export function multiLineStrToArray(str: string): Array<string> {
	return str.split(/[\r\n]+/);
}

/**
 * 检查 UUID 是否合法
 */
export function testUuid(uuid?: string): uuid is string {
	const regExp = /^[a-z0-9]{32}$/;
	if (uuid && uuid !== '00000000000000000000000000000000') {
		return regExp.test(uuid.trim());
	}
	else {
		return false;
	}
}

/**
 * 获取正确的 UUID
 */
export function fixUuid(uuid?: string): string {
	uuid = uuid?.trim() || undefined;
	if (testUuid(uuid)) {
		return uuid.trim();
	}
	else {
		return crypto.randomUUID().replaceAll('-', '');
	}
}

/**
 * 获取要打包的文件列表
 */
export function getPackageFileList(rootDir: string): Array<string> {
	const filepathListWithoutFilter = fs.readdirSync(rootDir, { encoding: 'utf-8', recursive: true });
	const edaignoreListWithoutResolve = multiLineStrToArray(fs.readFileSync(path.join(rootDir, '.edaignore'), { encoding: 'utf-8' }));
	const edaignoreList: Array<string> = [];
	for (const edaignoreLine of edaignoreListWithoutResolve) {
		if (edaignoreLine.endsWith('/') || edaignoreLine.endsWith('\\')) {
			edaignoreList.push(edaignoreLine.slice(0, edaignoreLine.length - 1));
		}
		else {
			edaignoreList.push(edaignoreLine);
		}
	}
	const edaignore = ignore().add(edaignoreList);
	const filepathListWithoutResolve = edaignore.filter(filepathListWithoutFilter);
	const fileList: Array<string> = [];
	for (const filepath of filepathListWithoutResolve) {
		if (fs.lstatSync(path.join(rootDir, filepath)).isFile()) {
			fileList.push(filepath.replace(/\\/g, '/'));
		}
	}
	return fileList;
}

/**
 * 打包扩展为 eext 文件
 */
export async function packageExtension(rootDir: string, outputPath: string, manifest?: string): Promise<void> {
	const fileList = getPackageFileList(rootDir);

	const zip = new JSZip();
	// Some desktop builds open extension iframes from an isolated URL.
	const grip = fs.readFileSync(path.join(rootDir, 'iframe/sizing.js'), 'utf8');
	const pixels = fs.readFileSync(path.join(rootDir, 'iframe/display-pixels.js'), 'utf8');
	for (const file of fileList) {
		if (file.endsWith('.html')) {
			let html = fs.readFileSync(path.join(rootDir, file), 'utf8');
			if (path.basename(file) === 'analyzer.html') {
				// Bundle the shared decoder modules for desktop clients with isolated iframe URLs.
				const entry = /<script type="module">\s*import \{ decode, protocols \} from '\.\.\/\.\.\/core\/measurement\/decode\.mjs';/;
				if (!entry.test(html))
					throw Error('逻辑分析仪缺少共享解码入口');
				const compiled = await build({
					entryPoints: [fileURLToPath(new URL('../../core/measurement/decode.mjs', import.meta.url))],
					bundle: true, write: false, format: 'iife', globalName: 'analyzerDecoders', platform: 'browser', target: 'es2020',
				});
				html = html.replace(entry, () => '<script id="decoders">\n' + compiled.outputFiles[0]!.text
					+ '\nconst { decode, protocols } = analyzerDecoders;\n</script>\n<script>');
			}
			html = html
				.replace('<script src="../iframe/sizing.js"></script>', () => `<script>${grip}</script>`)
				.replace('<script src="../iframe/display-pixels.js"></script>', () => `<script>${pixels}</script>`);
			const panel = path.basename(file, '.html');
			if (panel === 'scope' || panel === 'analyzer') {
				if (!html.includes('const slot=-1;'))
					throw Error('仪器窗口缺少实例编号');
				for (let slot = 0; slot < 16; slot++)
					zip.file(`dist/${panel}-${slot}.html`, html.replace('const slot=-1;', `const slot=${slot};`));
				continue;
			}
			zip.file(file, html);
			continue;
		}
		zip.file(file, file === 'extension.json' && manifest ? manifest : fs.createReadStream(path.join(rootDir, file)));
	}

	// Identical release inputs must produce identical archives across rebuilds.
	if (process.env.COSIM_F429 === '1')
		zip.forEach((_, entry) => { entry.date = new Date(Date.UTC(2026, 11, 30)); });
	const nodeStream = zip.generateNodeStream({ type: 'nodebuffer', streamFiles: true, compression: 'DEFLATE', compressionOptions: { level: 9 } });
	const writeStream = fs.createWriteStream(outputPath);

	return new Promise((resolve, reject) => {
		nodeStream.pipe(writeStream);
		writeStream.on('finish', resolve);
		writeStream.on('error', reject);
		nodeStream.on('error', reject);
	});
}
