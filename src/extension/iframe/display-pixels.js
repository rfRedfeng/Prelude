// The detail and floating views consume the same packed, row-major display frame.
const displayKeys=new WeakMap();
function drawDisplayPixels(canvas,frame){
 if(!frame){
  canvas.width=0;
  displayKeys.delete(canvas);
  return;
 }
 const {uid,ref,kind,width,height,pixels,on,backlight,lines}=frame;
 const key=JSON.stringify([uid,ref,kind,width,height,on,backlight,lines,pixels]);
 if(key===displayKeys.get(canvas))return;
 const lcd=kind==='lcd';
 canvas.setAttribute('aria-label',ref+' '+(on?(lines?.join(' / ')||'单色点阵'):'显示关闭'));
 canvas.dataset.kind=kind;
 canvas.style.backgroundColor=lcd?(backlight?'#b7d879':'#647056'):'';
 const dot=lcd?8:1;
 canvas.width=width*dot;
 canvas.height=height*dot;
 const ctx=canvas.getContext('2d');
 ctx.fillStyle=lcd?canvas.style.backgroundColor:'#021119';
 ctx.fillRect(0,0,canvas.width,canvas.height);
 const stride=Math.ceil(width/8);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const lit=on&&(pixels[y*stride+(x>>3)]&(128>>(x&7)));
  if(!lit&&!lcd)continue;
  ctx.fillStyle=lcd?(lit?'#10291b':backlight?'#aecf71':'#606b52'):'#80e8ff';
  ctx.fillRect(x*dot,y*dot,lcd?dot-1:dot,lcd?dot-1:dot);
 }
 displayKeys.set(canvas,key);
}

function displayStatus({writes,on,kind,backlight}){
 if(!writes)return '等待固件写入';
 return (on?'显示开启':'显示关闭')+(kind==='lcd'?(backlight?' · 背光亮':' · 背光灭'):'');
}
