"""Exercise per-controller GPIO watches offline with synthetic telemetry."""
import argparse
import json
from pathlib import Path
import re
from runpy import run_path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

panel = run_path(str(Path(__file__).with_name('firmware-panel.py')))
root = panel['ROOT']
model = json.loads((root / 'sensor-sdk/examples/esp32c3.binding.json').read_text())
terminals = {int(pin['role'][2:]): pin for pin in model['pins'] if re.fullmatch(r'IO\d+', pin['role'])}
assert len(terminals) == 13 and 17 not in terminals
bus = panel['BUS'] + """
window.watches = [];
window.panelActions = [];
const publish = eda.sys_MessageBus.publish;
eda.sys_MessageBus.publish = (topic, data) => {
  if (topic==='prelude-control-v1' && data?.type==='pinWatch') watches.push(structuredClone(data));
  if (topic==='prelude-control-v1' && (data==='meter' || ['pinGuide','transport'].includes(data?.type)))
    panelActions.push(structuredClone(data));
  publish(topic, data);
};
"""


def snapshot(slot, selected, extra=False):
    state = panel['state'](slot)
    own = state['controllers'][slot] if slot else state
    state.update(phase='running', startedAt='2026-12-30T06:00:00.000Z', us=1240320,
                 hostActive=True, coupled=True, standalone=True)
    state['devices'] = state['devices'].copy()
    state['devices'].extend(dict(ref=ref, uid=ref, category='display', model=kind)
                            for ref, kind in [('OLED1', 'SSD1306'), ('LCD1', 'LCD1602')])
    if slot:
        state['controllers'][0].update(pinWatch=[19], terminalNames={'19': 'IO19'})
        state.update(pinWatch=[19], terminalNames={'19': 'IO19'})
    own.update(model='ESP32-C3', boardChip=model['match']['mpn'], file='cat-typing-c3.bin',
               terminalNames={str(io): pin['role'] for io, pin in terminals.items()},
               logFormat='esp_log', pinWatch=selected, pins=[], unconnected=[])
    for io, net in [(4, 'SDA'), (5, 'SCL')]:
        state['connections']['pins'].append(dict(io=io, uid=own['uid'], ref=own['ref'],
                                                pad=terminals[io]['number'], net=net, peers=[]))
        own['pins'].append(dict(io=io, connected=True, mode='复用', high=io == 5,
                                drive=False if io == 4 else None, quality='valid',
                                volts=0.021 if io == 4 else 3.3, ma=-0.698 if io == 4 else 0,
                                configuration=dict(mode='alternate', type='open-drain', function='I²C ' + net)))
    if extra:
        # A raw processor output does not make a terminal available on this package.
        own['pins'].append(dict(io=17, connected=False, drive=True))
    for io in selected:
        if io not in (4, 5):
            own['unconnected'].append(dict(io=io, connected=False, drive=io == 7,
                                           configuration=dict(mode='output', type='push-pull')))
    return state


def exercise(page, work, slot, screenshots):
    page.goto((work / f'panel-{slot}.html').as_uri())
    menu = page.locator('#pinsFilter')
    cards = page.locator('#pads .pad')

    def show(selected, extra=False):
        page.evaluate('s=>deliver(s)', snapshot(slot, selected, extra))
        assert cards.count() == len(selected)
        assert {text.split()[0] for text in cards.locator('strong').all_text_contents()} == {
            terminals[io]['role'] for io in selected}

    def check(action, expected):
        if isinstance(action, str):
            menu.select_option(action)
        else:
            action.click()
        assert page.evaluate('watches.length') == 1
        message = page.evaluate('watches.shift()')
        pins = message.pop('pins')
        assert message == dict(type='pinWatch', slot=slot, uid=f'U{slot + 1}')
        assert sorted(pins) == sorted(expected), pins
        show(pins)

    # The component declares ports before a user has wired or flashed the MCU.
    initial = snapshot(slot, [])
    chip = initial['controllers'][slot] if slot else initial
    initial.update(phase='empty', us=0, hostActive=False, connections=dict(pins=[]))
    chip.update(pins=[], file='')
    page.evaluate('s=>deliver(s)', initial)
    assert page.locator('#fields').is_visible()
    assert '13 个 GPIO，已接线 0 个' in page.locator('#pinsHint').inner_text()
    assert not cards.count() and not menu.locator('[value=wired]').count()
    menu.select_option('7')
    assert page.evaluate('watches.shift()') == dict(type='pinWatch', slot=slot, uid=f'U{slot + 1}', pins=[7])
    assert cards.count() == 1 and '未接' in cards.inner_text()
    show([], extra=True)
    assert '13 个 GPIO，已接线 2 个' in page.locator('#pinsHint').inner_text()
    assert page.locator('#io tr').count() == 2
    assert 'IO17' not in page.locator('#io').text_content()
    if screenshots and not slot:
        page.screenshot(path=screenshots / 'gpio-empty.png')
    options = menu.evaluate('n=>[...n.options].map(o=>o.value)')
    assert {int(v) for v in options if v.isdigit()} == set(terminals), options
    check('0', [0])
    check('clear', [])
    check('all', terminals)
    check('clear', [])
    check('wired', [4, 5])
    check('6', [4, 5, 6])
    check('7', [4, 5, 6, 7])
    assert '0.021 V' in cards.filter(has_text='IO4').inner_text()
    assert '3.300 V' in cards.filter(has_text='IO5').inner_text()
    for io in (6, 7):
        text = cards.filter(has_text=f'IO{io}').inner_text()
        assert not re.search(r'\d\s*(?:V|mA)', text), text
    assert '拉高' in cards.filter(has_text='IO7').inner_text()
    for width, height in [(292, 365), (350, 495), (420, 520)]:
        page.set_viewport_size(dict(width=width, height=height))
        assert page.evaluate("""() => document.documentElement.scrollWidth<=innerWidth+1 &&
             [...document.querySelectorAll('#pinsFilter,#pads .pad,#pads .pinRemove')].every(n=>
                n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().right<=innerWidth+1)""")
    if screenshots and not slot:
        page.evaluate('document.activeElement.blur()')
        page.screenshot(path=screenshots / 'gpio.png')
    # A telemetry refresh between pointer-down and click must retain the remove target.
    button = cards.filter(has_text='IO6').locator('.pinRemove')
    button.evaluate('n=>{window.pendingRemove=n}')
    refresh = snapshot(slot, [4, 5, 6, 7])
    chip = refresh['controllers'][slot] if slot else refresh
    chip['pins'][0].update(drive=None, volts=3.3, high=True, ma=0)
    page.evaluate('s=>deliver(s)', refresh)
    assert '3.300 V' in cards.filter(has_text='IO4').inner_text()
    assert button.evaluate('n=>n===window.pendingRemove')
    check(button, [4, 5, 7])
    check('wired', [4, 5, 7])
    check('clear', [])
    subset = snapshot(slot, [6, 7])
    chip = subset['controllers'][slot] if slot else subset
    chip['unmappedPins'] = [0, 7]
    page.evaluate('s=>deliver(s)', subset)
    assert 'IO0 · 未映射' in menu.text_content()
    assert '未接' in cards.filter(has_text='IO6').inner_text()
    unbound = cards.filter(has_text='IO7').inner_text()
    assert '未映射到原图引脚' in unbound and '拉高' in unbound
    assert not re.search(r'\d\s*(?:V|mA)', unbound)
    assert not page.evaluate('commands.length')


def circuit_summary(page, work, slot):
    page.goto((work / f'panel-{slot}.html').as_uri())
    data = snapshot(slot, [])
    data.update(direct=True, standalone=False, phase='armed', hostActive=False, coupled=False, us=0,
                loads=[dict(ref='R1', drop=None, ma=None), dict(ref='R2', drop=-1.25, ma=-0.25, path='2 → 1')])
    if slot:
        data['controllers'][0]['file'] = 'other.bin'
    guide, readings = page.locator('#pinGuide'), page.locator('#circuitReading')

    def send(**values):
        data.update(values)
        page.evaluate('s=>deliver(s)', data)

    send()
    assert guide.is_visible() and guide.get_attribute('title') == '引脚与接线'
    assert readings.is_hidden() and '点一次「开始」' in page.locator('#tip').inner_text()
    guide.click()
    page.locator('#startPrelude').click()
    send(phase='running', coupled=True, hostActive=True)
    assert readings.is_hidden()
    send(us=123456)
    page.locator('#meter').click()
    uid = f'U{slot + 1}'
    assert page.evaluate('panelActions') == [
        dict(type='pinGuide', slot=slot, uid=uid),
        dict(type='transport', slot=slot, uid=uid, action='startPrelude'), 'meter']
    assert page.locator('#circuitTime').inner_text() == '123.456 ms'
    assert all(t in readings.inner_text() for t in ['R2 2 → 1', '-1.250 V', '-0.250 mA'])
    for width, height in [(292, 365), (350, 495), (350, 530)]:
        page.set_viewport_size(dict(width=width, height=height))
        assert page.evaluate("""() => document.documentElement.scrollWidth<=innerWidth+1 &&
            [...document.querySelectorAll('#circuitSummary,#circuitReading,#pinGuide,#meter')].every(n=>
              n.scrollWidth<=n.clientWidth+1 && n.getBoundingClientRect().right<=innerWidth+1)""")
    send(stalled=True)
    assert '未推进' in page.locator('#circuitState').inner_text()
    send(stalled=False, phase='paused', paused=True, loads=[dict(ref='R1', drop=0, ma=0, path='1 → 2')])
    assert '暂停' in page.locator('#circuitState').inner_text()
    assert '0.000 mA' in readings.inner_text()
    send(loads=[])
    assert 'IO4' in readings.inner_text() and '0.021 V' in readings.inner_text()
    chip = data['controllers'][slot] if slot else data
    for pin in chip['pins']:
        pin.update(quality='floating')
    send()
    assert '暂无有效读数' in readings.inner_text() and not re.search(r'\d', readings.inner_text())
    send(wiringEdited=True)
    assert readings.is_hidden() and not page.locator('#circuitTime').inner_text()
    send(direct=False)
    assert guide.is_hidden()
    data['panels'][slot] = None
    send(direct=True)
    assert guide.is_hidden() and page.locator('#circuitSummary').is_hidden()


def log_example(page, work, screenshots):
    page.set_viewport_size(dict(width=720, height=460))
    page.goto((work / 'log-0.html').as_uri())
    state = snapshot(0, [4, 5, 6, 7])
    state['firmwareLog'] = dict(dropped=0, lines=[
        'I (24) demo: 双屏显示 · 模拟日志样例',
        'I (36) i2c: SDA = IO4, SCL = IO5, 400 kHz',
        'D (45) i2c: probe 0x3C · ACK',
        'I (51) oled: SSD1306 · 128 × 64',
        'D (58) i2c: probe 0x27 · ACK',
        'I (62) lcd: LCD1602 · 16 × 2',
        'I (126) demo: 显示任务启动',
        'I (232) lcd: typing "Hello"',
        'D (402) oled: frame 01 · 1024 B',
        'I (650) lcd: typing "Hello ESP32"',
        'D (812) oled: frame 02 · 1024 B',
        'I (1040) lcd: typing "Hello ESP32-C3"',
    ])
    page.evaluate('s=>deliver(s)', state)
    assert page.locator('#idfRows span').count() == len(state['firmwareLog']['lines'])
    page.screenshot(path=screenshots / 'logs.png')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--eext', type=Path)
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    with TemporaryDirectory() as temp, sync_playwright() as pw:
        work = Path(temp)
        panel['prepare'](work, args.eext)
        if args.screenshots:
            args.screenshots.mkdir(parents=True, exist_ok=True)
        browser = pw.chromium.launch(headless=True)
        try:
            page = browser.new_page(offline=True, viewport=dict(width=420, height=620), device_scale_factor=2)
            errors = []
            page.on('pageerror', lambda exc: errors.append(str(exc)))
            page.set_default_timeout(3500)
            page.add_init_script(script=bus)
            for slot in (0, 1):
                exercise(page, work, slot, args.screenshots)
                circuit_summary(page, work, slot)
            if args.screenshots:
                log_example(page, work, args.screenshots)
            assert not errors, errors
            print('GPIO watches, per-controller pin guides, meter and live electrical readings passed', browser.version)
        finally:
            browser.close()


if __name__ == '__main__':
    main()
