import { digits, number } from './marker-text.ts';
import type { MarkerGroups } from './current-markers.ts';

export type Bubble = {
	x:number; y:number; v:number|null; ma:number|null; pinned:boolean;
	reference?:string; vertical?:boolean;
};

export function probeMarkers(b:Bubble, groups:MarkerGroups):string {
	if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) return '';
	const x = b.x + 12, y = b.y + 12;
	const line = 'line' as EDMT_IndicatorMarkerType;
	function pen(color:string) {
		const marks = groups.get(color) ?? [];
		groups.set(color,marks);
		return (a:number,c:number,d:number,e:number) => {
			marks.push({type:line,startX:x+a,startY:y+c,endX:x+d,endY:y+e});
		};
	}
	// Overlap horizontal strokes to keep schematic lines behind the digits.
	// Every mark is temporary and belongs to the same sheet refresh as the LEDs.
	const bg = pen('#112234');
	for (let i=1;i<=41;i+=1.6) bg(1,i,99,i);
	const frame = pen(b.pinned ? '#ffbd47' : '#3487bd');
	frame(-12,-12,0,0);
	const outline = groups.get(b.pinned ? '#ffbd47' : '#3487bd')!;
	outline.push({type:'rectangle' as EDMT_IndicatorMarkerType,left:x,right:x+100,top:y+42,bottom:y});
	outline.push({type:'circle' as EDMT_IndicatorMarkerType,x:b.x,y:b.y,r:b.pinned?3:2});
	const voltage = number(b.v), current = number(b.ma);
	const volts = pen('#97d6ff'), amps = pen('#73f0be');
	digits(voltage,24,volts);
	digits(current,6,amps);
	volts(83,36,87,24); volts(87,24,91,36);
	amps(76,6,76,14); amps(76,14,84,14); amps(80,14,80,6); amps(84,14,84,6);
	amps(88,6,91,18); amps(91,18,94,6); amps(89,11,93,11);
	const ground = !b.reference || b.reference === 'GND';
	if (ground) {
		volts(9,36,9,31); volts(4,31,14,31); volts(6,28,12,28); volts(8,25,10,25);
	}
	else {
		volts(4,25,9,35); volts(9,35,14,25); volts(14,25,4,25);
	}
	const direction = current === '--' ? 0 : Math.sign(b.ma!);
	if (direction) {
		const arrow = (a:number,c:number,d:number,e:number) => b.vertical
			? amps(9+c,12+a*direction,9+e,12+d*direction)
			: amps(9+a*direction,12+c,9+d*direction,12+e);
		arrow(-5,0,5,0); arrow(1,-4,5,0); arrow(1,4,5,0);
	}
	return JSON.stringify([x,y,voltage,current,b.pinned,ground,!!b.vertical]);
}
