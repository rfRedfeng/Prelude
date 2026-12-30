import { rs485 } from './protocols/rs485.mjs';
import { i3c } from './protocols/i3c.mjs';
import { i2s } from './protocols/i2s.mjs';
import { can } from './protocols/can.mjs';
import { dht11 } from './protocols/dht11.mjs';
import { i2c } from './protocols/i2c.mjs';
import { spi } from './protocols/spi.mjs';
import { uart } from './protocols/uart.mjs';

// Both the analyzer and standalone consumers assemble the same built-in decoders.
export const protocols = [i2c, spi, uart, dht11, i2s, rs485, can, i3c];
const byId = new Map(protocols.map(protocol => [protocol.id, protocol]));

// Input rows are [time_ps, D0_V, D1_V, D2_V, D3_V]. null means unobserved.
export function decode(rows, end, opts) {
	const { protocol, threshold } = opts;
	const component = byId.get(protocol);
	if (!component || !rows.length || !Number.isFinite(end) || !Number.isFinite(threshold)) return [];
	const level = (row, channel) => Number.isFinite(row[channel]) ? Number(row[channel] >= threshold) : null;
	return component.decode(rows, end, opts, level);
}
