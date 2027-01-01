// PID1 virtual firmware ABI. Physical serial protocols have device-specific units and limits.
export const pidFields = [
	{ key:'kp', title:'Kp', min:0, max:2, scale:4096 },
	{ key:'ki', title:'Ki', min:0, max:0.125, scale:4096 },
	{ key:'kd', title:'Kd', min:0, max:8, scale:4096 },
	{ key:'target', title:'目标 V', min:0.1, max:3.3, scale:1000 },
] as const;
