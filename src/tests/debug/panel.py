"""Check a packaged iframe against COSIM_DEBUG_CAPTURE from that same build."""
import argparse
import json
import runpy
import tempfile
from pathlib import Path
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('package', type=Path)
parser.add_argument('readings', type=Path)
parser.add_argument('--screenshot', type=Path)
args = parser.parse_args()
bus = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'f429/panel.py'))['BUS']
s = json.loads(args.readings.read_text())
uid = s['mcuUid']
slot = s['panels'].index(uid)
assert s['debug']['cores'][1]['state'] == 'held'
assert s['debug']['cores'][0]['pc'] == 0x40000457
with tempfile.TemporaryDirectory() as work, sync_playwright() as pw:
    with ZipFile(args.package) as archive:
        html = Path(work) / 'firmware.html'
        html.write_bytes(archive.read('iframe/firmware.html'))
    browser = pw.chromium.launch(headless=True)
    page = browser.new_page(viewport=dict(width=460, height=910), offline=True)
    page.set_default_timeout(2500)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script(script=bus)
    page.goto(html.as_uri())

    def deliver():
        page.evaluate('s => {window.deliver(s);window.sent.length=0}', s)
        assert not errors, errors

    deliver()
    page.locator('#debugTab').click()
    deliver()
    selector = page.locator('#debugCore')
    expect(selector.locator('option')).to_have_count(2)
    expect(page.locator('#debugPC')).to_contain_text('40000457')
    expect(page.locator('#debugMode')).to_contain_text('Xtensa LX7')
    if args.screenshot:
        page.screenshot(path=args.screenshot)
    selector.select_option('1')
    assert not page.evaluate('window.sent')
    expect(page.locator('#debugMode')).to_contain_text('尚未释放')
    expect(page.locator('#debugPC')).to_contain_text('40000400')
    expect(page.locator('#debugRegisters .delta')).to_have_count(0)
    page.locator('#instruction').click()
    assert page.evaluate('window.sent') == [dict(type='transport', uid=uid, slot=slot, action='instruction', core=1)]
    deliver()
    expect(selector).to_have_value('1')
    selector.select_option('0')
    page.locator('#debugTarget').fill('40000457')
    page.locator('#debugRun').click()
    assert page.evaluate('window.sent') == [dict(type='transport', uid=uid, slot=slot, action='runToPC',
                                                 core=0, address=0x40000457)]
    deliver()
    for width, height in [(350, 495), (292, 315)]:
        page.set_viewport_size(dict(width=width, height=height))
        assert page.evaluate("['html','nav','main','#debug'].every(id=>{const n=document.querySelector(id);return n.scrollWidth<=n.clientWidth+1})")
    assert not errors, errors
    print('S3 plugin panel OK', browser.version, 'core 0/1, held, odd PC, step, narrow views')
    capture = Path(str(args.readings) + '.bindings')
    if capture.exists():
        with ZipFile(args.package) as archive:
            html = Path(work) / 'bindings.html'
            html.write_bytes(archive.read('iframe/bindings.html'))
        page = browser.new_page(viewport=dict(width=860, height=640), offline=True)
        page.set_default_timeout(3000)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.add_init_script(script=bus.replace('esp-cosim-control-v51', 'cosim-map-control-v1')
                                     .replace('esp-cosim-telemetry-v51', 'cosim-map-state-v1'))
        page.goto(html.as_uri())
        page.evaluate('s => window.deliver(s)', json.loads(capture.read_text()))
        assert not errors, errors
        search = page.locator('#modelQuery')
        picker = page.locator('#profile')
        current = picker.input_value()
        assert current
        for term, target in [('f411CE', 'stm32f411ce'), ('ESP32-C6', 'esp32c6')]:
            search.fill(term)
            expect(page.locator('#modelCount')).to_contain_text('匹配 1 个')
            expect(picker).to_have_value(current)
            expect(picker.locator('option[value="' + target + '.debug.virtual.v1"]')).to_have_count(1)
        search.fill('f407')
        picker.select_option('stm32f407vg.debug.virtual.v1')
        search.fill('xyznotfound')
        expect(page.locator('#modelCount')).to_contain_text('匹配 0 个')
        expect(picker).to_have_value('stm32f407vg.debug.virtual.v1')
        search.fill('')
        assert picker.locator('option').count() > 250
        assert not errors, errors
        print('Binding model filter OK · F411CE, C6, F407VG, no match and clear')
    browser.close()
