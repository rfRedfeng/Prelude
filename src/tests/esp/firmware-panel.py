"""Offline import, Flash and embedded or standalone logs in the firmware iframe."""
import argparse
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
BUS = """
const handlers = new Map();
window.subscribed = topic => handlers.has(topic);
window.deliver = state => handlers.get('prelude-telemetry-v1')(state);
window.receive = (topic, message) => handlers.get(topic)(message);
window.commands = [];
window.logCommands = [];
window.replies = [];
window.eda = {sys_MessageBus: {
  publish(topic, message) {
    if (topic==='prelude-control-v1' && message?.type==='firmware') {
      commands.push(structuredClone(message));
    }
    if (topic==='prelude-control-v1' && ['poll','logWindow','logResize','resize','export'].includes(message?.type))
      logCommands.push(structuredClone(message));
    if (topic.startsWith('prelude-build-') && topic.endsWith('-reply'))
      replies.push([topic, structuredClone(message)]);
  },
  subscribe(topic, callback) {
    if (handlers.has(topic)) throw Error('Duplicate subscription '+topic);
    handlers.set(topic, callback);
    return {cancel() {handlers.delete(topic)}};
  }
}};
"""
BUILD = dict(manifests=['flasher_args.json', 'flash_args'], extensions=['.bin'])


def controller(uid, esp):
    chip = 'ESP32-C3' if esp else 'STM32F103C8'
    return dict(uid=uid, ref=uid, boardChip=chip, model=chip, category='mcu',
                imageLabel='选择 .bin' if esp else '导入 .hex / .bin',
                firmwareBuild=BUILD if esp else None, file='',
                firmwareHint=chip + (' · 选择 ESP-IDF 编译目录或固件文件' if esp else ' · 主 Flash'))


def state(slot, esp=True):
    controllers = [controller('U1', True), controller('U2', esp)]
    if not slot:
        controllers = [controller('U1', esp)]
    return {
        **controllers[0], 'mcuUid': 'U1', 'phase': 'empty', 'vdd': 3.3, 'integrated': True,
        'panels': [c['uid'] for c in controllers], 'devices': controllers, 'pins': [],
        'connections': {'pins': []}, 'trace': [], 'warnings': [], 'log': [],
        'controllers': controllers if slot else None,
    }


def build_folder(work):
    app = 'hello-world.bin'
    images = {'0x0': 'bootloader/bootloader.bin', '0x8000': 'partition_table/partition-table.bin',
              '0x10000': app}
    files = {
        'flasher_args.json': json.dumps({'flash_files': images}).encode(),
        'flash_args': '\n'.join(f'{address} {file}' for address, file in images.items()).encode(),
        images['0x0']: b'\xe9\x01' + bytes(range(32)),
        images['0x8000']: b'\xaaP' + bytes(range(32)),
        app: b'\xe9' + bytes(range(256)) * 1024,
    }
    folder = work / 'my build'
    for name, contents in {
        **files, 'config/sdkconfig.json': b'{}', 'log/other.txt': b'unrelated',
        'hello-world.elf': b'ELF', 'bootloader/config.cmake': b'set(var hello)',
    }.items():
        path = folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(contents)
    return folder, files


def prepare(work, package):
    # Compare the selected archive's actual inline scripts with the source.
    source = ROOT / 'extension/iframe/firmware.html'
    html = source.read_bytes()
    for tag, name in re.findall(rb'(<script src="../iframe/([\w-]+\.js)"></script>)', html):
        html = html.replace(tag, b'<script>' + (source.parent / name.decode()).read_bytes() + b'</script>')
    assert html.count(b'const slot=0;') == 1
    assert html.count(b'const logOnly=false;') == 1
    for slot, path in enumerate(['iframe/firmware.html', 'dist/panel-1.html']):
        page = html.replace(b'const slot=0;', f'const slot={slot};'.encode())
        log = page.replace(b'const logOnly=false;', b'const logOnly=true;')
        if package:
            with ZipFile(package) as archive:
                assert page == archive.read(path), f'package/source mismatch in {path}'
                assert log == archive.read(f'dist/log-{slot}.html'), f'log window mismatch in slot {slot}'
        (work / f'panel-{slot}.html').write_bytes(page)
        (work / f'log-{slot}.html').write_bytes(log)


def exercise_logs(browser, work, slot):
    uid = f'U{slot + 1}'
    lines = [f'I ({n}) SENSOR: sample {n}' for n in range(100)]
    lines += ['W (100) GPIO: no input', 'E (101) SENSOR: timeout']
    started = '2026-12-30T06:00:00.000Z'

    def send(data, **options):
        value = state(slot)
        value.update(phase='running', us=1234, startedAt=started)
        value.update(options)
        if slot:
            value.update(file='other.bin', logFormat='esp_log', uart='other UART',
                         firmwareLog=dict(lines=['I (1) OTHER: main'], dropped=0))
        own = value['controllers'][slot] if slot else value
        own.update(file='counter.bin', logFormat='esp_log')
        own.update(data)
        value['panels'][slot] = own['uid']
        if not slot:
            value['mcuUid'] = own['uid']
        page.evaluate('s=>deliver(s)', value)

    def last(kind):
        return page.evaluate('kind=>logCommands.findLast(m=>m.type===kind)', kind)

    def attached(name):
        page.goto((work / f'{name}-{slot}.html').as_uri())
        send(dict(firmwareLog=dict(lines=lines, dropped=0)))

    def fits(width, height, minimum):
        page.set_viewport_size(dict(width=width, height=height))
        assert page.evaluate("""minimum=>{
          const rows=document.getElementById('idfRows').getBoundingClientRect();
          return rows.height>=minimum && rows.bottom<=innerHeight &&
            document.documentElement.scrollWidth<=innerWidth+1 &&
            [...document.querySelectorAll('#firmware button,#firmware input,#level')].every(n=>{
              const r=n.getBoundingClientRect();
              return r.left>=0 && r.right<=innerWidth+1 && n.scrollWidth<=n.clientWidth+1;
            });
        }""", minimum), f'log viewport clipped at {width} × {height}'

    page = browser.new_page(offline=True, viewport=dict(width=350, height=495))
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.set_default_timeout(3500)
    page.add_init_script(script=BUS)
    attached('panel')
    page.locator('[aria-controls=firmware]').click()
    send(dict(firmwareLog=dict(lines=lines, dropped=0)))
    rows = page.locator('#idfRows')
    assert 'SENSOR: timeout' in rows.inner_text() and 'OTHER' not in rows.inner_text()
    for width, height in [(292, 365), (350, 495)]:
        fits(width, height, 100)
    page.locator('#logWindow').click()
    assert last('logWindow') == dict(type='logWindow', uid=uid, slot=slot)
    page.locator('#resizeGrip').evaluate('n=>n.click()')
    assert last('resize')['slot'] == slot and not last('logResize')
    attached('log')
    assert page.locator('#firmware').is_visible()
    assert not page.locator('header:visible,nav:visible,footer:visible,#logWindow:visible,'
                            'main>section:not(#firmware):visible').count()
    for width, height, minimum in [(350, 315, 100), (660, 430, 210), (880, 544, 320)]:
        fits(width, height, minimum)
    page.locator('#resizeGrip').evaluate('n=>n.click()')
    assert last('logResize') == dict(type='logResize', width=660, height=430, slot=slot)
    page.wait_for_function("()=>logCommands.some(m=>m.type==='poll'&&m.logs)")
    assert last('poll')['slot'] == slot and not last('resize')

    assert rows.locator('[data-level=E]').inner_text() == lines[-1]
    page.locator('#filter').fill('sensor')
    page.locator('#level').select_option('E')
    assert rows.inner_text() == lines[-1]
    assert page.locator('[aria-controls=serial],#serial').count() == 0
    send(dict(uart='hello\r\nplain', firmwareLog=dict(lines=lines, dropped=0)))
    page.locator('#logSource').select_option('uart')
    assert not page.locator('#level').is_visible()
    assert rows.text_content() == 'hello\r\nplain'
    page.locator('#filter').fill('plain')
    assert rows.inner_text() == 'plain'
    page.locator('#txt').click()
    assert last('export') == dict(type='export', format='txt', raw=True, slot=slot, startedAt=started)
    page.locator('#logSource').select_option('esp_log')
    assert page.locator('#filter').input_value() == 'sensor'
    assert rows.inner_text() == lines[-1]
    page.locator('#level').select_option('')
    page.locator('#filter').fill('')
    page.locator('#idfFollow').uncheck()
    rows.evaluate('n=>n.scrollTop=40')
    send(dict(firmwareLog=dict(lines=lines + ['V (102) TEST: extra'], dropped=0)))
    assert rows.evaluate('n=>n.scrollTop') == 40
    page.locator('#idfFollow').check()
    assert rows.evaluate('n=>n.scrollTop+n.clientHeight>=n.scrollHeight-1')
    send({}, compact=True)
    assert 'TEST: extra' in rows.inner_text()
    previous = dict(file='previous.bin', firmwareLog=dict(lines=['D (1) STOP: last'], dropped=3))
    send(dict(previous=previous), phase='armed', us=0)
    assert rows.inner_text() == 'D (1) STOP: last'
    assert '上次运行 · previous.bin' in page.locator('#idfFile').inner_text()
    for fmt in ('txt', 'jsonl'):
        page.locator('#' + fmt).click()
        assert last('export') == dict(type='export', format=fmt, slot=slot, startedAt=started)
    page.locator('#filter').fill('STOP')
    send(dict(uid='U9', ref='U9'), compact=True)
    assert 'STOP' not in rows.inner_text() and page.locator('#txt').is_disabled()
    send(dict(uid='U9', ref='U9', logFormat='uart', uart='first\r\nsecond\r\n'))
    assert page.locator('#filter').input_value() == '' and not page.locator('#level').is_visible()
    assert not page.locator('#logSource').is_visible()
    assert rows.text_content() == 'first\r\nsecond\r\n'
    assert not page.evaluate('commands.length')
    assert not errors, errors
    page.close()


def exercise(browser, work, folder, files, slot):
    page = browser.new_page(offline=True, viewport=dict(width=350, height=495))
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.set_default_timeout(3500)
    page.add_init_script(script=BUS)
    page.goto((work / f'panel-{slot}.html').as_uri())

    def send(value):
        page.evaluate('s=>deliver(s)', value)

    button = page.locator('#build')
    picker = page.locator('#buildFiles')
    send(state(slot, False))
    assert not button.is_visible() and not page.locator('#flash').is_visible()
    assert page.locator('#local').inner_text() == '导入 .hex / .bin'
    esp = state(slot)
    send(esp)
    assert button.is_visible() and button.is_enabled()
    assert not page.locator('#flash').is_visible(), 'An importer without flash rows must stay unchanged'
    assert picker.evaluate("n=>n.type==='file'&&n.webkitdirectory")
    assert page.locator('#local').inner_text() == '选择 .bin'
    for width in (292, 300, 350, 540):
        page.set_viewport_size(dict(width=width, height=365))
        assert page.evaluate("""() => {
          const buttons = [...document.querySelectorAll('#selectFile button:not([hidden])')];
          return document.documentElement.scrollWidth <= innerWidth + 1 &&
            buttons.length === 2 && buttons.every(n=>{
              const r=n.getBoundingClientRect();
              return r.left>=0 && r.right<=innerWidth+1 && r.bottom<=innerHeight &&
                n.scrollWidth<=n.clientWidth+1 && n.scrollHeight<=n.clientHeight+1;
            });
        }"""), f'firmware controls clipped at {width}px'
    page.set_viewport_size(dict(width=350, height=495))
    send({**esp, 'hostActive': True})
    assert button.is_disabled() or not button.is_visible()
    send(esp)
    with page.expect_file_chooser() as event:
        button.click()
    assert event.value.element.get_attribute('id') == 'buildFiles'
    picker.dispatch_event('cancel')
    assert not page.evaluate('commands.length')
    assert button.is_enabled()

    # A controller may be rebound while the system directory picker is open.
    with page.expect_file_chooser() as pending:
        button.click()
    switched = state(slot)
    switched['panels'][slot] = 'U9'
    switched['devices'][slot]['uid'] = 'U9'
    if not slot:
        switched['mcuUid'] = 'U9'
    send(switched)
    pending.value.set_files(folder)
    assert not page.evaluate('commands.length')
    send(esp)

    def select():
        count = page.evaluate('commands.length')
        with page.expect_file_chooser() as event:
            button.click()
        event.value.set_files(folder)
        page.wait_for_function('n=>commands.length>n', arg=count)
        message = page.evaluate('commands.at(-1)')
        assert message['uid'] == 'U' + str(slot + 1) and message['slot'] == slot
        action = message['action']
        assert isinstance(action['build'], str) and action['build']
        topic = 'prelude-build-' + action['build']
        assert page.evaluate('topic=>subscribed(topic)', topic)
        assert all(set(item) == {'name', 'size'} for item in action['files'])
        names = [item['name'] for item in action['files']]
        assert sorted(names) == sorted(files), names
        assert all(item['size'] == len(files[item['name']]) for item in action['files'])
        return topic, names

    topic, names = select()
    assert button.is_disabled() and page.locator('#local').is_disabled()
    for index, offset, length in [(-1, 0, 1), (0, -1, 1), (0, 0, 0),
                                  (names.index('hello-world.bin'), 0, 65537),
                                  (names.index('flash_args'), len(files['flash_args']), 1)]:
        page.evaluate('([topic,msg])=>receive(topic,msg)',
                      [topic, dict(index=index, offset=offset, length=length)])
    assert not page.evaluate('replies.length')
    for name, offset, length in [('flasher_args.json', 0, 17), ('bootloader/bootloader.bin', 1, 17),
                                 ('partition_table/partition-table.bin', 3, 17),
                                 ('hello-world.bin', 65536, 65536), ('hello-world.bin', 262144, 1)]:
        query = dict(index=names.index(name), offset=offset, length=length)
        page.evaluate('([topic,msg])=>receive(topic,msg)', [topic, query])
        page.wait_for_function('()=>replies.length===1')
        reply, body = page.evaluate('replies.shift()')
        assert reply == topic + '-reply'
        assert body['index'] == query['index'] and body['offset'] == offset
        assert body['bytes'] == list(files[name][offset:offset + query['length']])
    page.evaluate('t=>receive(t,{done:true})', topic)
    assert not page.evaluate('t=>subscribed(t)', topic)

    loaded = state(slot)
    summary = '引导程序 0x0 · 分区表 0x8000 · 应用 0x10000'
    selected = loaded['controllers'][slot] if slot else loaded
    selected.update(file='hello-world.bin', firmwareSummary=summary)
    loaded['phase'] = 'armed'
    send(loaded)
    assert page.locator('#firmwareSummary').inner_text() == summary
    assert page.locator('#local').inner_text() == '更换固件'
    send(state(slot, False))
    assert not page.locator('#firmwareSummary').is_visible()
    assert not button.is_visible()
    send(esp)
    second, _ = select()
    assert second != topic
    page.evaluate("()=>window.dispatchEvent(new Event('pagehide'))")
    assert not page.evaluate('t=>subscribed(t)', second)
    assert not errors, errors
    page.close()


def exercise_flash(browser, work, folder, files):
    page = browser.new_page(offline=True, viewport=dict(width=350, height=495))
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    page.set_default_timeout(3500)
    page.add_init_script(script=BUS)
    page.goto((work / 'panel-1.html').as_uri())
    select = page.locator('#flashToggle')
    rows = page.locator('.flashRow')
    write = page.locator('#flashWrite')
    notice = page.locator('#flashMessage')
    checked = page.locator('.flashRow input:checked')
    defaults = [dict(label='引导程序', offset=0), dict(label='分区表', offset=0x8000),
                dict(label='应用', offset=0x10000)]

    def send(target='esp32c3', file='', active=False, uid='U2', saved=False, fault=False):
        value = state(1)
        own = value['controllers'][1]
        own.update(file=file, uid=uid, firmwareBuild={**BUILD, 'flash': defaults, 'target': target})
        own.update(firmwareSummary='保留引导与分区表，应用 @ 0x10000' if file else '',
                   flashSaved=saved, flashFault=fault)
        value['panels'][1] = uid
        value.update(phase='running' if active else 'armed' if file else 'empty', hostActive=active)
        page.evaluate('s=>deliver(s)', value)

    def address(index):
        return rows.nth(index).locator('.flashAddress')

    def choose(index, filename):
        row = rows.nth(index)
        with page.expect_file_chooser() as picker:
            row.locator('.flashFile').click()
        picker.value.set_files(folder / filename)
        assert row.locator('input[type=checkbox]').is_checked()
        assert row.locator('.flashFile').inner_text() == Path(filename).name

    def transmit(pairs, ok):
        count = page.evaluate('commands.length')
        write.click()
        assert write.is_disabled()
        assert page.evaluate('commands.length') == count + 1
        command = page.evaluate('commands.at(-1)')
        assert command['uid'] == 'U2' and command['slot'] == 1
        action = command['action']
        assert action['flash'] is True
        assert action['files'] == [dict(name=Path(name).name, offset=offset, size=len(files[name]))
                                   for name, offset in pairs]
        topic = 'prelude-build-' + action['build']
        for i, (name, _) in enumerate(pairs):
            request = dict(index=i, offset=0, length=16)
            page.evaluate('([t,req])=>receive(t,req)', [topic, request])
            assert page.evaluate('replies.shift()') == [
                topic + '-reply', dict(index=i, offset=0, bytes=list(files[name][:16]))]
        page.evaluate('([t,ok])=>receive(t,{done:true,ok})', [topic, ok])
        assert not page.evaluate('t=>subscribed(t)', topic)

    send()
    assert select.is_visible() and not write.is_visible()
    select.click()
    assert rows.count() == 3 and checked.count() == 0 and write.is_disabled()
    assert [address(i).input_value() for i in range(3)] == ['0x0', '0x8000', '0x10000']
    assert '0x0' in page.locator('#flashHint').inner_text()
    boot, table, app = 'bootloader/bootloader.bin', 'partition_table/partition-table.bin', 'hello-world.bin'
    choose(0, boot)
    choose(1, table)
    choose(2, app)
    for width, height in ((292, 365), (300, 365), (350, 495), (540, 610)):
        page.set_viewport_size(dict(width=width, height=height))
        assert page.evaluate("""() => {
          const $=id=>document.querySelector(id);
          const rows=$('#flashRows');
          const buttons=document.querySelectorAll('.flashAddress,#flashActions button,#flashToggle');
          return document.documentElement.scrollWidth<=innerWidth+1 &&
            rows.scrollWidth<=rows.clientWidth+1 && rows.scrollHeight<=rows.clientHeight+1 &&
            [...buttons].every(n=>{
               const rect=n.getBoundingClientRect();
               return rect.left>=0 && rect.right<=innerWidth+1 && rect.bottom<=$('nav').getBoundingClientRect().top+1
                  && n.scrollWidth<=n.clientWidth+1;
            });
        }"""), f'manual Flash controls clipped at {width} × {height}'

    address(2).fill('10000xyz')
    write.click()
    assert '十六进制' in notice.inner_text() and not page.evaluate('commands.length')
    address(2).fill('0x8001')
    write.click()
    assert '重叠' in notice.inner_text() and not page.evaluate('commands.length')
    address(2).fill('10000')
    send()
    assert checked.count() == 3 and address(2).input_value() == '10000'
    pairs = [(boot, 0), (table, 0x8000), (app, 0x10000)]
    transmit(pairs, False)
    assert checked.count() == 3 and write.is_enabled()
    transmit(pairs, True)
    assert checked.count() == 0 and write.is_disabled()
    assert all(not row.locator('input[type=file]').evaluate('x=>x.files.length') for row in rows.all())
    send(file='old-image.bin')
    assert '保留' in page.locator('#flashHint').inner_text()
    current = page.locator('#flashCurrent')
    assert current.is_visible() and 'old-image.bin' in current.inner_text()
    assert '0x10000' in current.get_attribute('title')
    choose(2, boot)
    choose(2, app)
    address(2).fill('0X20000')
    transmit([(app, 0x20000)], True)
    send(file='old-image.bin')
    page.locator('#flashAdd').click()
    assert rows.count() == 4
    choose(3, app)
    address(3).fill('3a000')
    transmit([(app, 0x3a000)], True)
    send(file='old-image.bin')
    rows.nth(3).locator('.flashClear').click()
    assert rows.count() == 3
    choose(2, app)
    send(file='old-image.bin', active=True)
    assert not write.is_visible() and write.is_disabled()
    send(target='esp32s3')
    assert not write.is_visible() and checked.count() == 0
    select.click()
    assert rows.count() == 3 and address(2).input_value() == '0x10000'
    assert all(not row.locator('input[type=file]').evaluate('x=>x.files.length') for row in rows.all())
    choose(1, table)
    send(target='esp32s3', uid='U9')
    assert checked.count() == 0 and not write.is_visible()
    # A confirmation is scoped to the selected chip and the saved image.
    erase = page.locator('#unload')
    before = page.evaluate('commands.length')
    send(file='saved.bin', saved=True, active=True)
    assert erase.is_disabled()
    send(file='saved.bin', saved=True)
    assert erase.inner_text() == '清除 Flash'
    erase.click()
    assert erase.inner_text() == '确认清除？'
    send(file='saved.bin', saved=True, uid='U9')
    assert erase.inner_text() == '清除 Flash'
    erase.click()
    assert page.evaluate('commands.length') == before
    erase.click()
    assert page.evaluate('commands.at(-1)') == dict(type='firmware', action='unload', slot=1, uid='U9')
    send(fault=True)
    assert erase.is_enabled() and '校验失败' in page.locator('#firmwareSummary').text_content()
    send(target='esp32s3', uid='U9')
    select.click()
    choose(2, app)
    page.evaluate("()=>window.dispatchEvent(new Event('pagehide'))")
    assert rows.count() == 0 and not select.is_visible()
    assert not errors, errors
    page.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--eext', type=Path)
    package = parser.parse_args().eext
    with TemporaryDirectory() as temp, sync_playwright() as pw:
        work = Path(temp)
        prepare(work, package)
        folder, files = build_folder(work)
        browser = pw.chromium.launch(headless=True)
        try:
            for slot in (0, 1):
                exercise(browser, work, folder, files, slot)
                exercise_logs(browser, work, slot)
            exercise_flash(browser, work, folder, files)
            print('ESP folder import, manual Flash, embedded and standalone logs, slot isolation and STM32 controls passed',
                  browser.version, package or 'source')
        finally:
            browser.close()


if __name__ == '__main__':
    main()
