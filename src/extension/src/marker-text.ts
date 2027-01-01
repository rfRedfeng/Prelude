// The editor's temporary marker layer has no font or text primitives.
// Each digit is 6 × 12 sheet units, with three units between strokes.
const segments = [
	[0,12,6,12],[6,12,6,6],[6,6,6,0],[6,0,0,0],
	[0,0,0,6],[0,6,0,12],[0,6,6,6],
];
const glyphs:Record<string,string> = {
	0:'012345',1:'12',2:'01643',3:'01623',4:'5612',5:'05623',6:'056234',
	7:'012',8:'0123456',9:'012356',E:'05643','-':'6','+':'6',
};
export function number(n:number|null) {
	if (n === null || !Number.isFinite(n)) return '--';
	const magnitude = Math.abs(n);
	const sign = n < 0 ? '-' : '+';
	if (magnitude === 0) return '+0';
	if (magnitude < 0.001 || magnitude >= 10000) {
		const exponential = magnitude.toExponential(0).replace('e+','E').replace('e','E');
		return exponential.length <= 5 ? sign + exponential : '--';
	}
	return sign + Number(magnitude < 1 ? magnitude.toFixed(3) : magnitude.toPrecision(4)).toString();
}

export function digits(text:string,base:number,draw:(a:number,c:number,d:number,e:number)=>void) {
	let dx=72;
	for (const char of [...text].reverse()) {
		if (char==='.') {
			dx-=5;
			draw(dx+1,base,dx+1.3,base);
			continue;
		}
		dx-=9;
		for (const s of glyphs[char]) {
			const [a,c,d,e]=segments[Number(s)];
			draw(dx+a,base+c,dx+d,base+e);
		}
		if (char==='+') draw(dx+3,base+3,dx+3,base+9);
	}
}

export function unit(amps:boolean,write:(a:number,b:number,c:number,d:number)=>void) {
	if(amps) {
		write(76,0,76,8);write(76,8,84,8);write(80,8,80,0);write(84,8,84,0);
		write(88,0,91,12);write(91,12,94,0);write(89,5,93,5);
	} else {write(79,12,84,0);write(84,0,89,12);}
}
