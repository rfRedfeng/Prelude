"""Include the reviewed classroom projects and adapt the instructions to this build."""
from hashlib import sha256
from pathlib import Path

RELEASE_CHECKS = '02901c1000efaba506d857481bdd4f49a225638867e3093d7800837e2a79b298'
PROJECTS = ['01-Temperature-LED', '02-PWM-Instruments', '03-LCD-OLED']


def guide(text):
    return (text.replace('Prelude.eext', 'Prelude-Engines.eext')
            .replace('Prelude-Release', 'Prelude-Engines')
            .replace('解压配套 Prelude-Source.zip，在 Prelude-Source 根目录', '在解压后的 Prelude-Engines 根目录')
            .replace('**Prelude 0.0.1**', '**Prelude 0.0.1 · 调试开发版**')
            .replace('三个示例不需要开启「允许外部交互」。',
                     '手动导入固件可以仅在本次会话中使用。需要跨次保存 Flash 时，仅对可信的插件勾选「允许外部交互」。该权限同时允许本机文件和网络访问。')
            .replace('「打开示波器」「打开逻辑分析仪」「电压电流表」等菜单',
                     '「加载固件」「示例」「仪器」「图页」。从「仪器」选择示波器或逻辑分析仪，点击画布放置，右键结束。底部库也能放置。电压电流表直接打开读数面板')
            .replace('在空白仿真页搭建温控灯 → 放置', '示例 → 智能温控灯')
            .replace('嵌入式仿真 → 器件与引脚映射', '嵌入式仿真 → 图页 → 器件与引脚映射')
            .replace('首次导入和每次重开', '首次导入或配对未恢复时')
            .replace('关闭后重开需要重新加载固件', '重开后先核对 U1，未恢复本机 Flash 时请重新加载固件')
            .replace('重开后按上述步骤重新绑定', '重开后核对 U1，未恢复本机 Flash 时按上述步骤重新绑定')
            .replace('关掉客户端重开后，按表重新加载镜像。', '重开后若未恢复本机 Flash，按表重新加载镜像。')
            .replace('工程移动、切换或重开后重新加载。', '换电脑或没有本机 Flash 时重新加载。'))


def add_projects(release, dest):
    release = release.resolve()
    checks = release / 'checksums.sha256'
    if sha256(checks.read_bytes()).hexdigest() != RELEASE_CHECKS:
        raise ValueError('三份工程需要经核验的 Prelude 0.0.1 交付清单')
    for row in checks.read_text().splitlines():
        digest, name = row.split('  ', 1)
        rel = Path(name)
        if not (rel.parts[0] == 'docs' or name == 'CHANGELOG.md'
                or (rel.parts[0] == 'examples' and rel.parts[1] in PROJECTS)):
            continue
        src = release / rel
        if src.resolve() != src or sha256(src.read_bytes()).hexdigest() != digest:
            raise ValueError(name)
        target = dest / rel
        target.parent.mkdir(exist_ok=True, parents=True)
        if rel.suffix == '.md':
            target.write_text(guide(src.read_text()))
        else:
            target.write_bytes(src.read_bytes())
    for project in PROJECTS:
        folder = dest / 'examples' / project
        if len(list(folder.glob('*.epro2'))) != 1:
            raise ValueError(project)
        checks = folder / 'checksums.sha256'
        checks.write_text(''.join(f'{sha256(p.read_bytes()).hexdigest()}  {p.relative_to(folder).as_posix()}\n'
                                  for p in sorted(folder.rglob('*')) if p.is_file() and p != checks))
    with (dest / 'docs/功能支持清单.md').open('a') as f:
        f.write('\n本表列出三份工程和教学模型。开发版另含[整机引擎与真实固件测试](../上游整机.md)及[常规模型](../型号清单.md)。具体芯片的外设覆盖以各自的实测项目为准。\n')
    with (dest / 'CHANGELOG.md').open('a') as f:
        f.write('\n## 0.0.1 调试开发版\n\n简化示例和仪器菜单，支持跟随鼠标放置仪器。增加整机模型、统一调试、GPIO 观察及分主控日志。授权后可恢复本地 Flash。\n')
    readme = dest / 'README.md'
    title, body = readme.read_text().split('\n', 1)
    readme.write_text(title + '''

[安装指南](docs/安装指南.md) · [十分钟温控灯](docs/快速开始.md) · [三份工程](docs/示例工程手册.md) · [固件开发](docs/固件开发指南.md) · [功能清单](docs/功能支持清单.md) · [常见问题](docs/常见问题.md) · [STM32](docs/STM32使用教程.md)

**先试一张图**　打开空白 SimulIDE 页，选「嵌入式仿真 → 示例 → 智能温控灯」。接线完成后选「示例固件 → 温控灯」，点击顶部 ▶。测波形时先停机，选择「仪器」里的示波器或逻辑分析仪，点击画布放置。接好地线和信号线，双击仪器，再启动。

三个独立工程在 `examples/01-Temperature-LED`、`examples/02-PWM-Instruments`、`examples/03-LCD-OLED`。选择各自的 `.epro2` 导入。每份目录都带源码、编译镜像和说明。首次运行无需安装开发工具。[许可说明](licenses/README.md) · [更新记录](CHANGELOG.md)
''' + body)
