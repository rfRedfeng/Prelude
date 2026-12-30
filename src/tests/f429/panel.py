"""Browser check for the actual firmware iframe, using an in-memory EDA bus.

Run from the project root after bash examples/f429/build.sh.
Requires Python Playwright with local headless Chromium. Optionally supply a
candidate package with --eext PATH and a matching --readings PATH from
COSIM_F429_CAPTURE=1 bash tests/f429/plugin.sh. No live EDA or network.
"""
import argparse
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
BUS = """
const subscriptions = new Map();
window.sent = [];
window.eda = { sys_MessageBus: {
  publish(topic, payload) {
    if (topic !== 'esp-cosim-control-v51') throw Error('Unexpected command bus ' + topic);
    if (payload.type !== 'poll') window.sent.push(payload);
  },
  subscribe(topic, callback) {
    subscriptions.set(topic, callback);
    return {cancel() { subscriptions.delete(topic); }};
  },
}};
window.deliver = snapshot => subscriptions.get('esp-cosim-telemetry-v51')(snapshot);
"""


def replay():
    # Re-run the actual C/Thumb exercise. Do not hard-code register values,
    # memory contents, peripheral accesses or pin/LED measurements in JS.
    script = """import {trace} from './tests/f429/trace.mjs';
    const {frames,checkpoints,status} = await trace('normal');
    if (status !== 'pass') throw Error('normal firmware verification failed');
    console.log(JSON.stringify({frames,checkpoints}));"""
    return json.loads(subprocess.check_output(
        ['node', '--input-type=module', '-e', script], cwd=ROOT))


def telemetry(frame, phase='paused', enabled=True, memory=0x20000040, **state):
    names = {16: 'PB0', 17: 'PB1'}
    pins = [dict(pin, io=i, name=names[i], connected=True, high=pin.get('level'),
                 mode='输入' if pin.get('drive') is None else '输出')
            for i, pin in enumerate(frame['pins'], start=16)]
    leds = [dict(ref='D' + str(i), ma=v, lit=v > 0.5) for i, v in enumerate(frame['currents'])]
    paused = phase == 'paused'
    regs = frame['regs']
    uid = 'U1'
    packet = dict(phase=phase, paused=paused, us=frame['time'], vdd=3.3,
                  integrated=True, direct=True, standalone=False, coupled=paused,
                  legacyExamples=False, debugEnabled=enabled, panels=[uid], mcuUid=uid,
                  sensors=[], switches=[], trace=[], warnings=[], log=[], leds=leds,
                  boardChip='STM32F429IGT6', pins=pins, connected=paused, hostActive=False,
                  file='normal.bin', terminalNames={str(k): v for k, v in names.items()},
                  devices=[dict(uid=uid, ref=uid, model='STM32F429IGT6', category='mcu')],
                  connections=dict(pins=[]))
    packet.update(state)
    if paused and enabled and not packet.get('acceptance') and not packet.get('debugEdited'):
        packet['debug'] = dict(pc=regs['PC'], registers=regs, retired=frame['step'], us=frame['time'],
                               accesses=frame['accesses'], pins=pins, requestedAddress=memory)
        if memory in (0x20000040, 0x20002000):
            words = frame['memory'][:1] if memory == 0x20000040 else frame['memory'][1:]
            data = [b for word in words for b in word.to_bytes(4, 'little')]
            packet['debug']['memory'] = dict(address=memory, bytes=data)
    return packet


def captured_packets(package, readings):
    """A mismatched bundle, firmware or capture invalidates this UI check."""
    checks = {}
    for row in readings.with_suffix('.sha256').read_text().splitlines():
        digest, path = row.split(maxsplit=1)
        assert Path(path).name not in checks, path
        checks[Path(path).name] = digest
    demo = readings.with_name('plugin-demo.json')
    files = [package, readings, ROOT / 'lab/stm32-f4/normal.bin']
    if demo.exists():
        files.append(demo)
    for path in files:
        assert hashlib.sha256(path.read_bytes()).hexdigest() == checks[path.name], path
    return json.loads(readings.read_text()), json.loads(demo.read_text()) if demo in files else None


def exercise(page, url, run, captured, demo=None, capture=None):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script(script=BUS)
    page.goto(url)
    assert not errors, errors
    frames, labels = run['frames'], run['checkpoints']
    initial = frames[0]
    panel = page.locator('#debug')

    def deliver(frame, **kwargs):
        page.evaluate('s => window.deliver(s)', telemetry(frame, **kwargs))
        assert not errors, errors

    def click(selector, payload):
        page.evaluate('() => {window.sent.length = 0}')
        page.locator(selector).click(timeout=2500)
        actual = page.evaluate('window.sent')
        assert actual == [payload], (selector, actual, payload)

    def transport(selector, action, uid='U1', **kwargs):
        click(selector, dict(type='transport', action=action, uid=uid, slot=0, **kwargs))

    def layout(width, height):
        page.set_viewport_size(dict(width=width, height=height))
        result = page.evaluate("""() => ['html','nav','main','#debug','footer'].map(selector => {
          const n = document.querySelector(selector);
          return [selector, n.clientWidth, n.scrollWidth, n.clientHeight];
        })""")
        for name, box, content, size in result:
            assert content <= box + 1 and size > 0, (width, height, name, result)

    def body():
        return panel.inner_text().lower()

    def tab(name, frame):
        click(f'[aria-controls={name}]', 'snapshot')
        deliver(frame)

    if captured:
        # Deliver each complete host message as recorded, without reconstructing
        # fields or borrowing the plain-board's U1/D1 references.
        observed = []

        def show(key):
            page.evaluate('s => window.deliver(s)', {**captured[key], 'pinWatch': observed})
            assert not errors, errors

        uid = captured['armed']['mcuUid']
        assert page.evaluate('window.sent[0]') == 'snapshot'
        show('armed')
        expect(page.locator('#pins')).to_be_visible()
        click('#debugTab', 'snapshot')
        show('armed')
        expect(panel).to_be_visible()
        expect(page.locator('#debugStart')).to_be_enabled()
        expect(page.locator('#instruction')).to_be_hidden()
        transport('#debugStart', 'debugStart', uid)
        show('reset')
        expect(page.locator('#instruction')).to_be_enabled()
        expect(page.locator('#debugStop')).to_be_visible()
        expect(page.locator('#debugCount')).to_contain_text('执行 0 条')
        expect(page.locator('#debugAddress')).to_have_value('')
        expect(page.locator('#debugMemory')).to_contain_text('输入地址')
        expect(page.locator('#debugWatch')).to_be_empty()
        layout(350, 495)
        show('before_svc')
        expect(page.locator('#debugAddress')).to_have_value('0x20002000')
        expect(page.locator('#debugMemory')).to_contain_text('20002000  4D 34 20 6C')
        expect(page.locator('#debugMemory')).to_contain_text('20002004  61 62 00 00')
        expect(page.locator('#debugRegisters')).to_contain_text('0x13579BDF')
        expect(page.locator('#debugWatch')).to_be_empty()
        expect(page.locator('#debugPins')).to_be_empty()
        page.locator('#debugFilter').select_option('17')
        observed = [17]
        assert page.evaluate('window.sent.at(-1)') == dict(type='pinWatch', slot=0, uid=uid, pins=observed)
        show('before_svc')
        expect(page.locator('#debugPins')).to_contain_text('PB1 · 拉低')
        expect(page.locator('#debugPins')).to_contain_text('流入 2.364 mA')
        expect(page.locator('#debugPins .pad')).to_have_count(1)
        if capture:
            layout(460, 975)
            page.locator('#debug').evaluate('n => n.scrollTop = 0')
            page.screenshot(path=capture.with_name(capture.stem+'-gpio.png'))
            layout(350, 495)
        page.evaluate('window.sent.length = 0')
        lamp, resistor = captured['watched']['watches'][uid]
        page.locator('#debugPick').select_option(lamp)
        assert page.evaluate('window.sent') == [dict(type='watch', slot=0, uid=uid, targets=[lamp])]
        show('lamp')
        expect(page.locator('#debugWatch')).to_contain_text('D3')
        expect(page.locator('#debugWatch')).not_to_contain_text('D7')
        expect(page.locator('#debugWatch')).to_contain_text('4.783 mW')
        page.locator('#debugPick').select_option(resistor)
        show('watched')
        expect(page.locator('#debugWatch')).to_contain_text('2.849 mW')
        page.locator('#debugWatch [aria-label="D3 监视量"]').select_option(label='电流')
        page.locator('#debugWatch [aria-label="R2 监视量"]').select_option(label='功率')
        expect(page.locator('#debugWatch output').first).to_contain_text('2.364 mA')
        expect(page.locator('#debugWatch output').first).not_to_contain_text('mW')
        expect(page.locator('#debugWatch output').last).to_contain_text('2.849 mW')
        expect(page.locator('#debugWatch output').last).not_to_contain_text('mA')
        if capture:
            layout(460, 975)
            page.locator('#debug').evaluate('n => n.scrollTop = 0')
            page.screenshot(path=capture.with_name(capture.stem+'-watch.png'))
        layout(292, 315)
        click('[aria-controls=pins]', 'snapshot')
        show('watched')
        expect(page.locator('#pads .pad')).to_have_count(1)
        expect(page.locator('#pads')).to_contain_text('PB1')
        expect(page.locator('#pinsWatch .watch')).to_have_count(2)
        expect(page.locator('#pinsWatch output').last).not_to_contain_text('mA')
        click('#pinsWatch [aria-label="移除 D3"]', dict(type='watch', slot=0, uid=uid, targets=[resistor]))
        show('resistor')
        expect(page.locator('#pinsWatch')).not_to_contain_text('D3')
        click('#pinsWatch [aria-label="移除 R2"]', dict(type='watch', slot=0, uid=uid, targets=[]))
        show('before_svc')
        expect(page.locator('#pinsWatch')).to_be_empty()
        observed = []
        click('#pads .pinRemove', dict(type='pinWatch', slot=0, uid=uid, pins=observed))
        click('#debugTab', 'snapshot')
        show('before_svc')
        layout(292, 315)
        transport('#instruction', 'instruction', uid)
        show('svc')
        expect(page.locator('#debugMode')).to_contain_text('异常 11')
        transport('#debugStop', 'debugStop', uid)
        show('stopped')
        expect(page.locator('#debugLive')).to_be_hidden()
        expect(page.locator('#debugStart')).to_be_enabled()
        expect(page.locator('#debugStop')).to_be_hidden()
        # Exercise the original example picker through the controller slot.
        assert len(captured['armed']['courseExamples']) == 4
        page.locator('#examples').click()
        click('#courseDemo',dict(type='firmware',uid=uid,action='courseDemo',slot=0))
        if demo:
            # Replay the internal example on the very same panel. A user BIN
            # must lose the preset addresses even if it matches a demo name.
            def example(key):
                page.evaluate('s => window.deliver(s)', demo[key])
                assert not errors, errors
            example('armed')
            transport('#debugStart', 'debugStart', uid)
            example('reset')
            expect(page.locator('#debugPoints option')).to_have_count(11)
            page.locator('#debugPoints').select_option(label='执行 SVC 前')
            target_pc = demo['before_svc']['debug']['pc']
            transport('#debugRun', 'runToPC', uid, address=target_pc)
            example('before_svc')
            expect(page.locator('#debugAddress')).to_have_value('0x20002000')
            expect(page.locator('#debugWatch')).to_be_empty()
            expect(page.locator('#debugPins')).to_be_empty()
            page.locator('#debugFilter').select_option('17')
            expect(page.locator('#debugPins')).to_contain_text('流入 2.364 mA')
            layout(350, 495)
            if capture:
                layout(460, 975)
                page.locator('#debug').evaluate('n => n.scrollTop = 0')
                page.screenshot(path=capture)
            transport('#instruction', 'instruction', uid)
            example('svc')
            expect(page.locator('#debugMode')).to_contain_text('异常 11')
            show('reset')
            expect(page.locator('#debugPreset')).to_be_hidden()
            expect(page.locator('#debugTarget')).to_have_value('')
        show('armed')
        print('Matched capture OK: armed, reset, before_svc, svc, stopped')
        page.set_viewport_size(dict(width=350, height=495))
        page.reload()

    assert page.evaluate('window.sent[0]') == 'snapshot'
    deliver(initial, phase='armed', enabled=False)
    expect(page.locator('#debugTab')).to_be_hidden()
    expect(page.locator('#pins')).to_be_visible()
    # A supply lamp and a contact elsewhere on the page do not appear as MCU data.
    owner = dict(uid='U1', ref='U1', model='test', category='mcu')
    parts = [owner, dict(uid='status', ref='POWER_LIGHT', model='led', category='led'),
             dict(uid='key', ref='POWER_KEY', model='switch', category='switch')]
    deliver(initial, devices=parts, leds=[dict(ref='POWER_LIGHT', uid='status', lit=True, ma=2.5)],
            switches=[dict(uid='key', ref='POWER_KEY', closed=True)])
    expect(page.locator('#pinsWatch')).to_be_empty()
    expect(page.locator('#pads')).not_to_contain_text('POWER_')
    deliver(initial, devices=[owner], leds=[], switches=[])
    expect(page.locator('#pinsPick')).to_be_hidden()
    expect(page.locator('#pads')).not_to_contain_text('POWER_')
    deliver(initial, phase='armed', examples=[dict(action='userExample',title='选择示例',hint='仅在示例中显示')])
    expect(page.locator('#choose')).to_be_hidden()
    page.locator('#examples').click()
    expect(page.locator('#choose')).to_contain_text('仅在示例中显示')
    page.locator('#examples').click()
    deliver(initial, phase='armed')
    expect(page.locator('#debugTab')).to_be_visible()
    click('#debugTab', 'snapshot')
    deliver(initial, phase='armed')
    expect(panel).to_be_visible()
    expect(page.locator('#instruction')).to_be_disabled()
    deliver(initial, phase='armed', file='')
    expect(page.locator('#debugStart')).to_be_disabled()
    deliver(initial, phase='armed')
    transport('#debugStart', 'debugStart')
    deliver(initial)
    assert f"{initial['regs']['PC']:08x}" in body(), body()
    expect(page.locator('#debugPreset')).to_be_hidden()
    target = frames[labels['before_svc']]['regs']['PC']
    points = [dict(label='执行 SVC 前', address=target)]
    deliver(initial, debugPoints=points, file='双灯与混编 · normal.bin')
    expect(page.locator('#debugPreset')).to_be_visible()
    page.locator('#debugPoints').select_option(label='执行 SVC 前')
    transport('#debugRun', 'runToPC', address=target)
    deliver(frames[labels['before_svc']], debugPoints=points, file='双灯与混编 · normal.bin')
    expect(page.locator('#debugPC')).to_contain_text(f'{target:08X}')
    deliver(initial)
    expect(page.locator('#debugPreset')).to_be_hidden()
    expect(page.locator('#debugTarget')).to_have_value('')
    layout(350, 495)
    transport('#instruction', 'instruction')
    deliver(frames[1])
    assert f"{frames[1]['regs']['PC']:08x}" in body(), body()
    expect(page.locator('#debugCount')).to_contain_text('1 条')
    expect(page.locator('#debugRegisters .delta').filter(has_text='R0')).to_be_visible()
    expect(page.locator('#debugAddress')).to_have_value('0x20000040')
    layout(292, 315)
    for i in range(2, labels['sum_written'] + 1):
        transport('#instruction', 'instruction')
        deliver(frames[i])
    expect(page.locator('#debugMemory')).to_contain_text('2E 00 00 00')
    page.locator('#debugTarget').fill('not-a-pc')
    page.evaluate('() => {window.sent.length = 0}')
    page.locator('#debugRun').click()
    expect(page.locator('#debugError')).to_contain_text('十六进制')
    assert not page.evaluate('window.sent')
    copied = frames[labels['copy_returned']]
    pc = copied['regs']['PC']
    page.locator('#debugTarget').fill(hex(pc))
    transport('#debugRun', 'runToPC', address=pc)
    deliver(copied)
    assert f"{pc:08x}" in body(), body()
    page.locator('#debugAddress').fill('0x20002000')
    click('#debugRead', dict(type='debugMemory', address=0x20002000, uid='U1', slot=0))
    deliver(copied, memory=0x20002000)
    assert '4d 34 20 6c' in body(), body()
    # An MMIO address has no SRAM payload. Clear any previously displayed bytes.
    page.locator('#debugAddress').fill('0x40011004')
    click('#debugRead', dict(type='debugMemory', address=0x40011004, uid='U1', slot=0))
    deliver(copied, memory=0x40011004)
    expect(page.locator('#debugMemory')).to_contain_text('超出')
    assert '4d 34 20 6c' not in body()
    page.locator('#debugAddress').fill('0x20002000')
    click('#debugRead', dict(type='debugMemory', address=0x20002000, uid='U1', slot=0))
    deliver(copied, memory=0x20002000)
    # Replay an actual GPIOB ODR store from the same session.
    write = next(f for f in frames if any(a['kind'] == 'write' and a['address'] == 0x40020414
                                          for a in f['accesses']))
    deliver(write, memory=0x20002000)
    expect(page.locator('#debugAccess')).to_contain_text('写 0x40020414')
    page.locator('#debug details').filter(has_text='片内外设').locator('summary').click()
    page.locator('#debugGroup').select_option('GPIOB')
    expect(page.locator('#debugPeripherals')).to_contain_text('ODR')
    deliver(frames[labels['supervisor']], memory=0x20002000)
    expect(page.locator('#debugMode')).to_contain_text('异常 11')
    deliver(frames[labels['finished']], memory=0x20002000)
    expect(page.locator('#debugMode')).to_contain_text('线程模式')
    expect(page.locator('#debugPins')).to_be_empty()
    page.locator('#debugFilter').select_option('17')
    assert page.evaluate('window.sent.at(-1)') == dict(type='pinWatch', slot=0, uid='U1', pins=[17])
    expect(page.locator('#debugPins')).to_contain_text('PB1')
    expect(page.locator('#debugPins')).to_contain_text('流入 2.364 mA')
    layout(292, 315)
    layout(350, 495)
    tab('pins', frames[labels['finished']])
    expect(page.locator('#pinsWatch')).to_be_empty()
    expect(page.locator('#pads')).to_contain_text('流入 2.364 mA')
    tab('debug', frames[labels['finished']])
    transport('#debugStop', 'debugStop')
    deliver(initial, phase='armed')
    expect(page.locator('#instruction')).to_be_disabled()
    # A host-owned pause exposes stepping, but only the host can stop its run.
    deliver(initial, hostActive=True)
    expect(page.locator('#debugStop')).to_be_hidden()
    expect(page.locator('#instruction')).to_be_enabled()
    click('#step', 'step')
    for reason in ('acceptance', 'debugEdited'):
        deliver(initial, hostActive=True, **{reason: True})
        expect(page.locator('#debugLive')).to_be_hidden()
        expect(page.locator('#instruction')).to_be_disabled()
    deliver(initial, phase='armed', enabled=False)
    expect(page.locator('#debugTab')).to_be_hidden()
    expect(panel).to_be_hidden()
    expect(page.locator('#pins')).to_be_visible()
    assert not errors, errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--eext', type=Path)
    parser.add_argument('--readings', type=Path)
    parser.add_argument('--screenshot', type=Path)
    options = parser.parse_args()
    if options.readings and not options.eext:
        parser.error('--readings requires the matching --eext package')
    captured = demo = None
    if options.readings:
        captured, demo = captured_packets(options.eext, options.readings)
    if options.screenshot and not demo:
        parser.error('--screenshot requires a matched example capture')
    run = replay()
    with tempfile.TemporaryDirectory() as work, sync_playwright() as pw:
        # Only read the actual iframe and the grip script, never its host bundle.
        directory = Path(work) / 'iframe'
        directory.mkdir()
        for name in ('firmware.html', 'sizing.js'):
            path = 'iframe/' + name
            if options.eext:
                with ZipFile(options.eext) as package:
                    data = package.read(path)
            else:
                data = (ROOT / 'extension' / path).read_bytes()
            (directory / name).write_bytes(data)
        browser = pw.chromium.launch(headless=True)
        try:
            page = browser.new_page(viewport=dict(width=350, height=495), offline=True)
            page.set_default_timeout(2500)
            expect.set_options(timeout=1500)
            exercise(page, (directory / 'firmware.html').as_uri(), run, captured, demo, options.screenshot)
            print('F429 plugin panel OK', browser.version, '350x495, 292x315', options.eext or 'source')
        finally:
            browser.close()


if __name__ == '__main__':
    main()
