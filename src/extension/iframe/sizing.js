// Host-owned windows need modifyIFrame, CSS resize only resizes their contents.
function installGrip(resize, wide) {
	const grip = document.createElement('button');
	grip.id = 'resizeGrip';
	grip.type = 'button';
	grip.title = '拖动调整窗口大小，单击切换紧凑或标准尺寸';
	grip.setAttribute('aria-label', '调整窗口大小');
	grip.style.cssText = 'position:fixed;display:block!important;right:0;bottom:0;z-index:5;width:22px;height:22px;padding:0;cursor:nwse-resize;touch-action:none;border:0;border-radius:0;background:repeating-linear-gradient(135deg,transparent 0 3px,#9fbdd5 3px 5px);clip-path:polygon(100% 8%,100% 100%,8% 100%)';
	document.body.append(grip);
	let start, moved = false, last = 0;
	grip.onpointerdown = (e) => {
		if (e.button !== 0) return;
		start = { x: e.screenX, y: e.screenY, w: window.innerWidth, h: window.innerHeight };
		moved = false;
		grip.setPointerCapture(e.pointerId);
	};
	grip.onpointermove = grip.onpointerup = (e) => {
		if (!start) return;
		const dx = e.screenX - start.x, dy = e.screenY - start.y;
		moved ||= Math.abs(dx) + Math.abs(dy) >= 4;
		if (moved && (e.type === 'pointerup' || Date.now() - last >= 80)) {
			last = Date.now();
			resize(start.w + dx, start.h + dy);
		}
		if (e.type === 'pointerup') start = undefined;
	};
	grip.onpointercancel = grip.onlostpointercapture = () => { start = undefined; };
	grip.onclick = (e) => {
		if (moved && e.detail) return;
		const compact = window.innerWidth > (wide ? 740 : 320);
		if (wide) resize(compact ? 660 : 880, compact ? 430 : 544);
		else resize(compact ? 300 : 350, compact ? 365 : 495);
	};
}
