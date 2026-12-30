"""Exercise the shipped signal generator panel without an EDA installation."""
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
    with TemporaryDirectory() as root, sync_playwright() as pw:
        file = Path(root) / "firmware.html"
        file.write_bytes(html)
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": 338, "height": 580}, offline=True)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script("""
          window.sent = [];
          window.eda = {sys_MessageBus: {
            subscribe(topic, cb) { window.renderPacket = cb; return {cancel() {}}; },
            publish(topic, command) { if (command?.type === 'generator') sent.push(command); },
          }};
        """)
        page.goto(file.as_uri())
        config = dict(mode="off", lowV=0, highV=3.3, frequencyHz=1000, dutyPercent=50, pulseUs=1000, outputOhms=50)
        fields = [
            dict(name=name, min=low, max=high) for name, low, high in [
                ("lowV", 0, 3.3), ("highV", 0, 3.3), ("frequencyHz", 1, 10000),
                ("dutyPercent", 1, 99), ("pulseUs", 1, 10000000), ("outputOhms", 1, 1000000),
            ]
        ]

        def deliver(*, reading=None, **state):
            packet = dict(
                phase="running", panels=["FG1"], mcuUid="U1", devices=[
                    dict(uid="FG1", ref="FG1", category="source", model="信号发生器")
                ], generatorFields=fields, generators=[dict(uid="FG1", config=config, reading=reading)],
                integrated=True, us=1200, coupled=True,
            )
            page.evaluate("packet => renderPacket(packet)", {**packet, **state})

        deliver(coupled=False, phase="armed")
        page.locator("#generatorMode").select_option("pwm")
        page.locator('[name="dutyPercent"]').fill("25")
        deliver(coupled=False, phase="armed")
        expect(page.locator('[name="dutyPercent"]')).to_have_value("25")
        page.locator("#generatorApply").click()
        expected = {**config, "mode": "pwm", "dutyPercent": 25}
        assert page.evaluate("sent.at(-1)") == dict(type="generator", slot=0, uid="FG1", config=expected)
        config.update(expected)
        deliver(reading=dict(connected=True, driveV=3.3, volts=3.142857, ma=3.142857))
        expect(page.locator("#cards")).to_contain_text("3.143 V")
        expect(page.locator("#generatorTrigger")).to_be_disabled()
        config.update(mode="pulse")
        deliver(reading=dict(connected=True, driveV=0, volts=0, ma=0))
        page.locator("#generatorTrigger").click()
        assert page.evaluate("sent.at(-1)") == dict(type="generator", slot=0, uid="FG1", trigger=True)
        deliver(paused=True)
        expect(page.locator("#generatorTrigger")).to_be_disabled()
        deliver(wiringEdited=True)
        expect(page.locator("#generatorApply")).to_be_disabled()
        assert not errors, errors
        browser.close()
    print("V01 panel: independent fields, update and trigger messages, readings and pause verified")


if __name__ == "__main__":
    main()
