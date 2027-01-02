import type { Settings } from './config.ts';

const clamp = (v: number) => Math.max(0, Math.min(1, v));

// A reverse-acting process (e.g. cooling) needs the opposite control sign
// on both the tracking error and the measurement derivative.
export const direction = (c: Settings) => c.kind === 'firstOrder' && c.gain < 0 ? -1 : 1;

// Virtual controller only. Firmware drive mode bypasses this code entirely.
export function controller() {
	let integral = 0, previous = 0, gate = 0;
	return (value: number, dt: number, c: Settings) => {
		const sign = direction(c);
		const error = sign * (c.target - value);
		if (c.mode === 'hysteresis') {
			if (error >= c.band) gate = 1;
			else if (error <= -c.band) gate = 0;
			return gate;
		}
		// Derivative on measurement avoids kicking at a set point step.
		const rate = dt && c.mode === 'pid' ? sign * (value - previous) / dt : 0;
		previous = value;
		const command = c.kp * error - c.kd * rate + integral;
		const change = c.ki * error * dt;
		// Integrate only the part that can still affect a limited actuator.
		if (change > 0 && command < 1) integral += Math.min(1 - command, change);
		else if (change < 0 && command > 0) integral += Math.max(-command, change);
		integral = clamp(integral);
		return clamp(c.kp * error - c.kd * rate + integral);
	};
}
