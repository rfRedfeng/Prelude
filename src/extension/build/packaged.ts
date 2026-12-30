// The SDK must never repair an identity or borrow another installed extension.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'fs-extra';
import config from '../extension.json' with { type: 'json' };
import { packageExtension } from './utils.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const profile = process.env.PRELUDE_PROFILE ?? 'development';
if (!['development', 'compat', 'marketplace'].includes(profile)) throw Error('未知构建类型');
if (config.uuid !== '2e5226685b954c85b44a0765bcf6c44b' || config.name !== 'maplen-prelude')
	throw Error('Prelude 发布身份已变化，拒绝打包');
const version = config.version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('需要正式产品版本');
const lock = fs.readJsonSync(path.join(root, 'dist/resources.json'));
if (lock.profile !== profile || lock.version !== version || !fs.existsSync(path.join(root, 'dist/stm32f429.wasm')))
	throw Error('编译配置与打包不一致，请重新编译');
const output = path.join(root, 'build/dist', profile, `Prelude-v${version}.eext`);
fs.ensureDirSync(path.dirname(output));
await packageExtension(root, output, JSON.stringify(config));
console.log('Packaging complete', output);
