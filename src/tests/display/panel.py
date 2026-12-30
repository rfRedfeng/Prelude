"""Render the plugin iframe using the firmware captures from plugin.test.mjs."""
import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
LAB = ROOT / 'lab/display'
BUS = """
const subscriptions = new Map();
window.eda = {sys_MessageBus: {
  publish(topic, message) {
    const prefix='esp-cosim-display-ready-v2-';
    if (topic.startsWith(prefix) && message==='ready') {
      const slot=topic.slice(prefix.length);
      window.readySlot=slot;
      const frame=window.initialFrames?.[slot];
      if (frame) window.deliverDisplay(slot,frame);
    }
  },
  subscribe(topic, callback) {
    subscriptions.set(topic, callback);
    return {cancel() { subscriptions.delete(topic); }};
  }
}};
window.deliver = snapshot => subscriptions.get('esp-cosim-telemetry-v51')(snapshot);
window.deliverDisplay = (slot,frame) => subscriptions.get('esp-cosim-display-v2-'+slot)?.(frame);
window.subscribed = topic => subscriptions.has(topic);
"""
# Read back the center of every dot, including cell gaps and dark pixels.
SAMPLE = """(c,{width,height}) => {
 const ctx=c.getContext('2d');
 const rgba=ctx.getImageData(0,0,c.width,c.height).data;
 const w=c.width/width, h=c.height/height, a=[];
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
   const i=4*(Math.floor((y+.5)*h)*c.width+Math.floor((x+.5)*w));
   const lit=c.dataset.kind==='lcd'?rgba[i+1]<60:rgba[i+2]>150;
   const n=y*Math.ceil(width/8)+(x>>3);
   a[n]=(a[n]||0)|(lit?(128>>(x&7)):0);
 }
 return a;
}"""


def exercise(page, directory, states):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script(script=BUS)
    page.goto((directory / 'firmware.html').as_uri())
    canvas = page.locator('#displayPixels')
    for kind in ('oled', 'lcd'):
        first, last = states[kind]
        for state in (first, last):
            frame, = state['displays']
            assert frame['kind'] == kind and frame['on'] and frame['writes']
            page.evaluate('s=>deliver(s)', state)
            assert not errors, errors
            assert canvas.is_visible() and canvas.evaluate(SAMPLE, frame) == frame['pixels']
            assert not page.locator('#debug').is_visible()
            assert str(frame['writes']) in page.locator('#screenTraffic').inner_text()
            assert page.locator('#flipScreen').is_visible() == (kind == 'oled')
        page.locator('#screenRoutes summary').click()
        assert page.locator('#branchMeter').is_visible()
        assert 'PB7' in page.locator('#screenRoutes').inner_text()
        page.locator('#screenRoutes summary').click()
        if kind == 'oled':
            page.locator('#flipScreen').click()
            assert canvas.get_attribute('data-flip') == 'true'
            assert canvas.evaluate(SAMPLE, frame) == frame['pixels']
        else:
            assert canvas.get_attribute('data-flip') == 'false'
            assert frame['lines'][1] in canvas.get_attribute('aria-label')
        for width in [220, 350, 540]:
            page.set_viewport_size(dict(width=width, height=495))
            assert page.evaluate("""() => ['html','#instance','#screen'].every(id=>{
             const n=document.querySelector(id);return n.scrollWidth<=n.clientWidth+1})""")
        for change in [dict(phase='empty'), dict(wiringEdited=True), dict(displays=[])]:
            page.evaluate('s=>deliver(s)', {**last, **change})
            assert not canvas.is_visible() and canvas.evaluate('c=>c.width') == 0
    assert not errors, errors


def floating(page, directory, states):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    first, last = ([state['displays'][0] for state in pair]
                   for pair in zip(states['oled'], states['lcd']))
    # Static OLED replies during ready. LCD replies only after the page loads.
    page.add_init_script(script='window.initialFrames=' + json.dumps(first[:1]))
    html = directory / 'windows.html'
    html.write_text('<style>body{margin:0;width:272px;background:#15191f}iframe{display:block;border:0;width:100%}</style>'
                    '<iframe src="displays.html" height="158"></iframe>'
                    '<iframe src="../dist/display-1.html" height="78"></iframe>')
    page.set_viewport_size(dict(width=272, height=236))
    page.goto(html.as_uri())
    oled, lcd = page.frames[1:]

    def check(window, frame):
        assert not errors, errors
        canvas = window.locator('canvas')
        assert canvas.count() == 1 and canvas.is_visible()
        assert frame['ref'] in canvas.get_attribute('aria-label')
        assert canvas.evaluate(SAMPLE, frame) == frame['pixels']
        assert window.evaluate("""() => document.documentElement.scrollWidth<=innerWidth
                                && document.documentElement.scrollHeight<=innerHeight""")

    assert oled.evaluate('readySlot') == '0' and lcd.evaluate('readySlot') == '1'
    check(oled, first[0])
    assert not lcd.locator('canvas').is_visible()
    for window in (oled, lcd):
        window.evaluate('frame=>deliverDisplay(1,frame)', first[1])
    check(lcd, first[1])
    check(oled, first[0])
    for window in (oled, lcd):
        window.evaluate('frame=>deliverDisplay(0,frame)', last[0])
    check(oled, last[0])
    check(lcd, first[1])
    assert oled.evaluate("""() => {
      window.dispatchEvent(new Event('pagehide'));
      return !subscribed('esp-cosim-display-v2-0');
    }""")
    # A new frame for the remaining screen must not touch the closed one.
    oled.evaluate('frame=>deliverDisplay(0,frame)', first[0])
    lcd.evaluate('frame=>deliverDisplay(1,frame)', last[1])
    check(oled, last[0])
    check(lcd, last[1])
    page.screenshot(path=LAB / 'floating.png')
    page.set_viewport_size(dict(width=230, height=150))
    page.goto((directory.parent / 'dist/display-15.html').as_uri())
    assert page.evaluate('readySlot') == '15'
    assert not page.locator('canvas').is_visible()
    page.evaluate('frame=>deliverDisplay(15,frame)', last[0])
    check(page, last[0])
    assert page.evaluate("""() => {
      window.dispatchEvent(new Event('pagehide'));
      return !subscribed('esp-cosim-display-v2-15');
    }""")


def snapshot(page, directory, states):
    # Put four live plugin windows in a single capture. No reconstructed pixels.
    html = directory / 'capture.html'
    html.write_text('<style>body{margin:0;height:max-content;background:#15191f;display:grid;align-content:start;grid-template-columns:1fr 1fr;gap:6px}'
                    'iframe{border:0;width:100%;height:495px}</style>' +
                    '<iframe src="firmware.html"></iframe>' * 4)
    page.set_viewport_size(dict(width=754, height=1100))
    page.goto(html.as_uri())
    for i, state in enumerate(states['oled'] + states['lcd']):
        frame = page.frames[i+1]
        frame.evaluate('s=>deliver(s)', state)
        height = frame.evaluate("""() => Math.ceil(document.querySelector('#device')
          .getBoundingClientRect().bottom + document.querySelector('footer').offsetHeight+12)""")
        frame.frame_element().evaluate('(f,h)=>f.style.height=h+"px"', height)
        assert frame.locator('#displayPixels').is_visible()
        assert frame.evaluate("""() => {
          const box = id => document.querySelector(id).getBoundingClientRect();
          return box('#device').bottom <= box('footer').top && box('footer').bottom <= innerHeight + 1;
        }"""), 'screen controls clipped in compact view'
    page.locator('body').screenshot(path=LAB / 'panels.png')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--eext', type=Path)
    args = parser.parse_args()
    states = json.loads((LAB / 'panels.json').read_text())
    with TemporaryDirectory() as work, sync_playwright() as pw:
        directory = Path(work) / 'iframe'
        directory.mkdir()
        for name in ['firmware.html', 'displays.html', 'sizing.js', 'display-pixels.js']:
            path = 'iframe/' + name
            if args.eext:
                with ZipFile(args.eext) as pkg:
                    data = pkg.read(path)
                source = (ROOT / 'extension' / path).read_bytes()
                for script in ('sizing.js', 'display-pixels.js'):
                    inline = b'<script>' + (ROOT / 'extension/iframe' / script).read_bytes() + b'</script>'
                    source = source.replace(f'<script src="../iframe/{script}"></script>'.encode(), inline)
                assert data == source, f'package/source mismatch in {name}'
            else:
                data = (ROOT / 'extension' / path).read_bytes()
            (directory / name).write_bytes(data)
        dist = directory.parent / 'dist'
        dist.mkdir()
        template = (directory / 'displays.html').read_bytes()
        assert template.count(b'const slot=0;') == 1
        for slot in range(1, 16):
            data = template.replace(b'const slot=0;', f'const slot={slot};'.encode())
            path = dist / f'display-{slot}.html'
            if args.eext:
                with ZipFile(args.eext) as pkg:
                    assert pkg.read('dist/' + path.name) == data, f'package/source mismatch in {path.name}'
            path.write_bytes(data)
        browser = pw.chromium.launch(headless=True)
        try:
            page = browser.new_page(viewport=dict(width=350, height=495), offline=True)
            page.set_default_timeout(2500)
            exercise(page, directory, states)
            snapshot(page, directory, states)
            floating(page, directory, states)
            print('OLED + LCD iframe pixel checks passed', browser.version, args.eext or 'source')
        finally:
            browser.close()


if __name__ == '__main__':
    main()
