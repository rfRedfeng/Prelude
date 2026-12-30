"""Exercise the packaged sensor inputs and external Flash panel in Chromium."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright


def flash_pages(page, slot):
    """Deliver replies separately so that old packets can arrive out of order."""
    uid = "FL1"
    started = "2026-12-30T00:00:00.000Z"
    topic = f"prelude-telemetry-v1-storage-{slot}"
    status, grid = page.locator("#memoryStatus"), page.locator("#memoryGrid")
    cells, target = page.locator("#memoryRows td"), page.locator("#memoryRows td.target")
    address = page.locator("#memoryAddress")
    # The example wraps a page program from FF to 00, then erases sector zero.
    saved = [0x5A] + [0xFF] * 254 + [0xA5]
    erased = [0xFF] * 256

    def show(programs=2, erases=1, **changes):
        packet = dict(phase="paused", paused=True, panels=[None] * slot + [uid], mcuUid="U1",
                      startedAt=started, integrated=True, us=90000, coupled=True, loads=[], leds=[],
                      branches=[], sensors=[], connections=dict(buses=[dict(uid=uid, protocol="spi")]),
                      devices=[dict(uid=uid, ref=uid, category="storage", model="W25Q32JV", route=[])],
                      storage=[dict(uid=uid, capacity=4194304, programs=programs, erases=erases, busy=False)])
        page.evaluate("packet=>renderPacket(packet)", {**packet, **changes})

    def request(base, history=False):
        expected = dict(uid=uid, startedAt=started, address=base, lastProgram=history)
        assert page.evaluate("requests.splice(0)") == [dict(type="storagePage", slot=slot, **expected)]
        return expected

    def respond(query, data, base=None, **changes):
        result = None if data is None else dict(address=query["address"] if base is None else base,
                                                bytes=data, lastProgramAddress=0, lastEraseAddress=0)
        page.evaluate("([t,r])=>handlers.get(t)?.(r)", [topic, {**query, **changes, "page": result}])

    def jump(text):
        address.fill(text)
        address.press("Enter")

    show()
    assert not page.evaluate("requests.length")
    page.locator("#flashMemory").click()
    current = request(0)
    respond(current, erased)
    expect(status).to_contain_text("全 FF")
    expect(cells).to_have_count(256)
    expect(page.locator("#memoryPrev")).to_be_disabled()
    expect(page.locator("#memoryMeta")).to_contain_text("上次擦除扇区 000000")
    show()
    assert not page.evaluate("requests.length")
    for text in ("400000", "0xG1", "0x0000001"):
        jump(text)
        expect(status).to_contain_text("请输入")
        assert not page.evaluate("requests.length")
    jump("0xff")
    respond(request(0), erased)
    expect(target).to_have_attribute("title", "0x0000FF · 255")
    page.locator("#memoryNext").click()
    second = request(0x100)
    respond(current, saved)
    respond(second, saved, base=0)
    respond(second, saved[:-1])
    expect(grid).to_be_hidden()
    respond(second, [0x12] + erased[1:])
    expect(target).to_have_text("12")
    page.locator("#memoryLast").click()
    history = request(0x100, True)
    respond(second, erased)
    expect(grid).to_be_hidden()
    respond(history, saved, base=0)
    expect(status).to_contain_text("历史快照 · 000000–0000FF · 2 字节非 FF")
    assert cells.all_text_contents() == [f"{value:02X}" for value in saved]
    expect(address).to_be_hidden()
    for width in (350, 292, 240):
        page.set_viewport_size(dict(width=width, height=495))
        assert page.locator("#instance").evaluate("n=>n.scrollWidth<=n.clientWidth+1")
    page.locator("#memoryNow").click()
    respond(request(0x100), erased)
    page.locator("#memoryPrev").click()
    respond(request(0), erased)
    expect(status).to_contain_text("全 FF")
    jump("0x3FFFFF")
    end = request(0x3FFF00)
    respond(end, erased)
    expect(target).to_have_attribute("title", "0x3FFFFF · 255")
    expect(page.locator("#memoryNext")).to_be_disabled()
    show(programs=3)
    respond(request(0x3FFF00), erased[:-1] + [0x77])
    expect(target).to_have_text("77")
    show(programs=3)
    assert not page.evaluate("requests.length")
    show(programs=3, erases=2)
    respond(request(0x3FFF00), erased)
    expect(target).to_have_text("FF")

    # Stop or change runs while an earlier reply is still in flight.
    show(phase="armed", storage=[], startedAt=None)
    respond(end, saved)
    expect(grid).to_be_hidden()
    expect(cells).to_have_count(0)
    started = "2026-12-30T00:01:00.000Z"
    show(programs=0, erases=0)
    fresh = request(0x3FFF00)
    respond(end, saved)
    respond(fresh, saved, uid="FL2")
    expect(grid).to_be_hidden()
    respond(fresh, erased)
    page.locator("#memoryLast").click()
    respond(request(0x3FFF00, True), None)
    expect(status).to_contain_text("还没有已完成的页编程")
    expect(grid).to_be_hidden()
    page.locator("#flashOverview").click()
    expect(page.locator("#cards")).to_be_visible()
    assert not page.evaluate("t=>handlers.has(t)", topic)
    page.locator("#flashMemory").click()
    delayed = request(0x3FFF00)
    uid = "FL2"
    show()
    respond(delayed, saved)
    expect(page.locator("#memory")).to_be_hidden()
    assert not page.evaluate("t=>handlers.has(t)", topic)
    page.locator("#flashMemory").click()
    respond(request(0), erased)
    expect(target).to_have_attribute("title", "0x000000 · 255")
    show(wiringEdited=True)
    expect(grid).to_be_hidden()
    expect(cells).to_have_count(0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    args = parser.parse_args()
    with ZipFile(args.package) as archive:
        html = archive.read("iframe/firmware.html")
        extra = archive.read("dist/panel-2.html")
        bundle = archive.read("dist/index.js")
        for profile in (
            b"rohm.bh1750.i2c.v1", b"bosch.bmp280.i2c.v1", b"aosong.dht11.single-wire.v1",
            b"st.l3gd20.spi.v1", b"winbond.w25q32jv.spi.v1",
        ):
            assert profile in bundle, profile
    with TemporaryDirectory() as root, sync_playwright() as pw:
        file = Path(root) / "firmware.html"
        file.write_bytes(html)
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": 420, "height": 680}, offline=True)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.set_default_timeout(3500)
        page.add_init_script("""
          window.sent = [];
          window.requests = [];
          window.handlers = new Map();
          window.renderPacket = data => handlers.get('prelude-telemetry-v1')(data);
          window.eda = {sys_MessageBus: {
            subscribe(topic, cb) {
              if (handlers.has(topic)) throw Error('duplicate subscription ' + topic);
              handlers.set(topic, cb);
              return {cancel() {handlers.delete(topic)}};
            },
            publish(topic, command) {
              if (topic !== 'prelude-control-v1') return;
              if (['input','variation'].includes(command?.type)) sent.push(command);
              if (command?.type === 'storagePage') requests.push(command);
            },
          }};
        """)
        page.goto(file.as_uri())

        def deliver(uid, model, category, protocol, sensor=None, storage=None, address=None, paused=False, variation=None):
            packet = dict(
                phase="paused" if paused else "running", paused=paused, panels=[uid], mcuUid="U1", integrated=True, us=90000,
                variations={uid: variation} if variation else {},
                coupled=True, loads=[], leds=[], branches=[], storage=storage or [],
                devices=[dict(uid=uid, ref=uid, category=category, model=model, route=[], reason="器件库")],
                sensors=[sensor] if sensor else [],
                connections=dict(buses=[dict(uid=uid, protocol=protocol, address=address)]),
            )
            page.evaluate("packet => renderPacket(packet)", packet)

        field = dict(name="pressure", min=300, max=1100, unit="hPa", value=1013.25)
        deliver("BP1", "BMP280", "sensor", "i2c", dict(uid="BP1", inputs=[field]), address=118, paused=True)
        expect(page.get_by_text("暂停时可修改输入。", exact=False)).to_be_visible()
        page.get_by_role("spinbutton", name="气压").fill("980.55")
        page.get_by_role("button", name="设置", exact=True).click()
        assert page.evaluate("sent.at(-1)") == dict(type="input", slot=0, uid="BP1", name="pressure", value=980.55)
        expect(page.get_by_text("I2C 0x76 · 查看接线")).to_be_visible()
        page.get_by_role("button", name="定时随机", exact=True).click()
        page.get_by_text("模型允许的输入范围").click()
        expect(page.get_by_text("气压 300～1100 hPa")).to_be_visible()
        assert page.evaluate("sent.filter(x=>x.type==='variation').length") == 0
        lower = page.get_by_role("spinbutton", name="气压 hPa下限")
        upper = page.get_by_role("spinbutton", name="气压 hPa上限")
        expect(page.get_by_text("种子", exact=False)).to_have_count(0)
        step = page.get_by_role("spinbutton", name="气压 hPa每次最多 ±")
        step.fill("-2")
        page.get_by_role("button", name="启用随机").click()
        assert page.evaluate("sent.filter(x=>x.type==='variation').length") == 0
        step.fill("2.5")
        lower.fill("1000.0")
        upper.fill("990.0")
        page.get_by_role("button", name="启用随机").click()
        expect(page.get_by_text("下限不能大于上限。")).to_be_visible()
        assert page.evaluate("sent.filter(x=>x.type==='variation').length") == 0
        upper.fill("1010.0")
        page.get_by_role("button", name="启用随机").click()
        change = page.evaluate("sent.at(-1)")
        assert change["uid"] == "BP1"
        assert change["config"]["ranges"] == [dict(name="pressure", min=1000, max=1010, maxStep=2.5)]
        assert "seed" not in change["config"]
        frozen = page.locator("#clock").text_content()
        deliver("BP1", "BMP280", "sensor", "i2c", dict(uid="BP1", inputs=[{**field, "value": 1005}]),
                address=118, paused=True, variation=change["config"])
        expect(page.get_by_role("button", name="应用随机参数")).to_be_enabled()
        expect(page.get_by_role("spinbutton", name="气压 hPa下限")).to_have_value("1000")
        expect(page.get_by_role("spinbutton", name="气压 hPa上限")).to_have_value("1010")
        expect(step).to_have_value("2.5")
        expect(page.locator("#clock")).to_have_text(frozen)

        field = dict(name="humidity", min=20, max=90, unit="%RH", value=55)
        deliver("TH1", "DHT11", "sensor", "single-wire", dict(uid="TH1", inputs=[field]))
        page.get_by_role("spinbutton", name="湿度").fill("62")
        page.get_by_role("button", name="设置", exact=True).click()
        assert page.evaluate("sent.at(-1)") == dict(type="input", slot=0, uid="TH1", name="humidity", value=62)
        expect(page.get_by_text("SINGLE-WIRE · 查看接线")).to_be_visible()

        deliver("FL1", "W25Q32JV", "storage", "spi", storage=[
            dict(uid="FL1", capacity=4194304, busy=True, programs=2, erases=1),
        ])
        expect(page.locator("#cards")).to_contain_text("4 MiB")
        expect(page.locator("#cards")).to_contain_text("忙")
        expect(page.locator("#cards")).to_contain_text("编程次数")
        expect(page.get_by_text("SPI · 查看接线")).to_be_visible()
        flash_pages(page, 0)
        other = Path(root) / "panel-2.html"
        other.write_bytes(extra)
        page.goto(other.as_uri())
        flash_pages(page, 2)
        assert not errors, errors
        browser.close()
    print("Sensor inputs, variation limits, SPI Flash metrics, page reads, history and stale replies verified")


if __name__ == "__main__":
    main()
