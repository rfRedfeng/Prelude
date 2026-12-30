"""Run a locally bundled smoke test in an offline Chromium context."""
from pathlib import Path
import subprocess
import sys

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2]
bundle = root / 'lab/stm32-f1/check.js'
entry = 'hal/browser.mjs' if '--hal' in sys.argv else 'browser.mjs'
subprocess.run([
    'extension/node_modules/.bin/esbuild', 'kernel/stm32f1/' + entry,
    '--bundle', '--platform=browser', '--format=iife', '--global-name=StmSmoke',
    '--loader:.bin=binary', '--loader:.wasm=binary', '--outfile=' + str(bundle),
], check=True, cwd=root)

with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    try:
        page = browser.new_page(offline=True)
        page.add_script_tag(path=str(bundle))
        result = page.evaluate('() => StmSmoke.check()')
        print(browser.version, result)
        for name, expected in [('button', [False, True, False]), ('thermal', [True, False, True])]:
            assert len(result[name]) == len(expected)
            for ma, on in zip(result[name], expected):
                assert (3.50 < ma < 3.53) if on else (ma == 0)
    finally:
        browser.close()
