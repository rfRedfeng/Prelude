"""Fetch only when missing. Extract fixed source releases into the ignored build area."""
import hashlib
from pathlib import Path
import subprocess
import tarfile
import sys

out = Path(__file__).resolve().parents[3] / 'lab/stm32-f1/hal'
out.mkdir(parents=True, exist_ok=True)
sources = [
    ('core', 'danish9661/STM32F1-emulator', '1ac029b74482a3dd74ccddd6b42fd2a18dc96741',
     'e58d1181e619064a68007fe6a70fff32ad1cc52c6b7c569f85054d8bc371798e', ()),
    ('device', 'STMicroelectronics/cmsis-device-f1', 'v4.3.5',
     '2994ffe58af1f819928f11840359565e0293e91dfb840661da77c2e02de24ca3', ('Include/', 'Source/Templates/', 'License.md')),
    ('driver', 'STMicroelectronics/stm32f1xx-hal-driver', 'v1.1.10',
     'dac985f582b763e8a54aee8329fc7cc86e5690d4ed97f48f7bb7a89eb23f94ca', ('Inc/', 'Src/', 'LICENSE.md')),
    ('cmsis', 'ARM-software/CMSIS_5', '5.9.0',
     '9ce693dd15c41f02506adda79323c077912b3211303ca0d9b28b8ebe735a7031', ('CMSIS/Core/Include/', 'LICENSE.txt')),
]
for name, repo, ref, sha, include in sources:
    if '--core-only' in sys.argv and name != 'core':
        continue
    archive = out / (name + '.tgz')
    path = archive if archive.exists() else archive.with_suffix('.tmp')
    if path != archive:
        subprocess.run(['curl', '-fsSL', '--retry', '2', '--max-time', '240',
                        f'https://codeload.github.com/{repo}/tar.gz/{ref}', '-o', path], check=True)
    if hashlib.sha256(path.read_bytes()).hexdigest() != sha:
        raise ValueError(f'archive mismatch: {repo} {ref}')
    if path != archive:
        path.replace(archive)
    if include:
        with tarfile.open(archive) as tar:
            for item in tar:
                rel = item.name.partition('/')[2]
                if item.isfile() and rel.startswith(include) and '..' not in Path(rel).parts:
                    dest = out / name / rel
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(tar.extractfile(item).read())
