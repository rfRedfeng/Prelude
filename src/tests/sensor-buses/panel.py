"""Exercise the packaged sensor inputs and external Flash panel in Chromium."""
import argparse
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    args = parser.parse_args()
    with ZipFile(args.package) as archive:
        html = archive.read("iframe/firmware.html")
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
        page.add_init_script("""
          window.sent = [];
          window.eda = {sys_MessageBus: {
            subscribe(topic, cb) { window.renderPacket = cb; return {cancel() {}}; },
            publish(topic, command) { if (['input','variation'].includes(command?.type)) sent.push(command); },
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
        expect(page.get_by_text("气压 300～1100 hPa")).to_be_visible()
        assert page.evaluate("sent.filter(x=>x.type==='variation').length") == 0
        lower = page.get_by_role("spinbutton", name="气压 hPa下限")
        upper = page.get_by_role("spinbutton", name="气压 hPa上限")
        lower.fill("1000.0")
        upper.fill("990.0")
        page.get_by_role("button", name="启用随机").click()
        expect(page.get_by_text("下限不能大于上限。")).to_be_visible()
        assert page.evaluate("sent.filter(x=>x.type==='variation').length") == 0
        upper.fill("1010.0")
        page.get_by_role("button", name="启用随机").click()
        change = page.evaluate("sent.at(-1)")
        assert change["uid"] == "BP1"
        assert change["config"]["ranges"] == [dict(name="pressure", min=1000, max=1010)]
        frozen = page.locator("#clock").text_content()
        deliver("BP1", "BMP280", "sensor", "i2c", dict(uid="BP1", inputs=[{**field, "value": 1005}]),
                address=118, paused=True, variation=change["config"])
        expect(page.get_by_role("button", name="应用随机参数")).to_be_enabled()
        expect(page.get_by_role("spinbutton", name="气压 hPa下限")).to_have_value("1000")
        expect(page.get_by_role("spinbutton", name="气压 hPa上限")).to_have_value("1010")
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
        assert not errors, errors
        browser.close()
    print("Sensor settings, non-I2C terminal views and SPI Flash metrics verified")


if __name__ == "__main__":
    main()
