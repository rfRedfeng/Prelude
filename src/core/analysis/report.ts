import type { AnalysisCapture } from './capture.ts';
import type { Point } from './metrics.ts';
import type { timerReference } from './theory.ts';
import type { PlantConfig } from '../plants/index.ts';

export interface AnalysisSummary extends ReturnType<AnalysisCapture['summary']> {
	version: string;
	runId: string;
	sheetVersion: string;
	us: number;
	firmware: {ref:string; profile:string; name:string}[];
	parts: {ref:string; profile:string; ohms?:number; farads?:number; henries?:number; closed?:boolean; power?:object}[];
	nodes?: {net:string; v:number|null}[];
	branches?: {ref:string; path:string; drop:number|null; ma:number|null; mw:number|null; status?:string; temperatureC?:number; watts?:number}[];
	theory?: ReturnType<typeof timerReference>;
	plantConfig?: PlantConfig;
	sensor?: string;
	mcu?: string;
	warnings: string[];
	sweep: {ref:string; name:string; value:number; startUs:number; endUs:number; v:number|null; ma?:number|null; min:number|null; max:number|null; hz?:number|null; duty?:number|null; status?:string}[];
}
export interface AnalysisSeries {
	summary: AnalysisSummary;
	points: Point[];
}
export interface AnalysisReport extends AnalysisSeries {
	baseline?: AnalysisSeries;
}
