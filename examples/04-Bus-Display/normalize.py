"""Normalize a complete, single-sheet export of the F429 bus example."""
import argparse
import json
from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def normalize(source: Path, output: Path):
    target = output / 'Prelude-04.epro2'
    if source.resolve() == target.resolve():
        raise ValueError('请使用单独导出的工程副本')
    with ZipFile(source) as archive:
        data_file, = [name for name in archive.namelist() if name.endswith('.epru')]
        original = json.loads(archive.read('project2.json'))
        body = archive.read(data_file).decode('utf-8')
    meta = dict(title=target.stem, cbb_project=False, editorVersion=original['editorVersion'],
                introduction='', description='', custom_tags='')
    body = body.replace('extend_lib_EDA-Cosim', 'extend_lib_Prelude')
    frame = {'@Project Name': target.stem, '@Schematic Name': HERE.name, '@Page Name': HERE.name,
             '@Board Name': '', 'Drawed': '', 'Reviewed': ''}

    def clean(field, value):
        if field == 'Company' and value != '嘉立创EDA':
            return ''
        return frame.get(field, value)

    docs = {}
    for line in body.splitlines():
        head, value = map(json.loads, line.removesuffix('|').split('||', 1))
        if head['type'] == 'DOCHEAD':
            value.update(user={}, client='0000000000000001')
            doc, kind = value['uuid'], value['docType']
            if kind not in ('SIMULATION_SCH', 'SYMBOL', 'DEVICE', 'BLOB', 'SIMULATION', 'CONFIG'):
                raise ValueError('请只导出示例 04 的独立仿真工程')
            if doc in docs:
                raise ValueError('同一工程内的文档标识不能重复')
            docs[doc] = []
        if head['type'] == 'META' and kind in ('SIMULATION', 'SIMULATION_SCH'):
            value['title'] = HERE.name
        if head['type'] == 'ATTR':
            value['value'] = clean(value['key'], value['value'])
        if head['type'] == 'META' and kind == 'DEVICE':
            fields = value.get('attributes') or {}
            for field in fields:
                if fields[field]:
                    fields[field] = clean(field, fields[field])
        docs[doc].append((head, value))
    order = sorted(docs.values(), key=lambda d: d[0][1]['docType'] in ('BLOB', 'SIMULATION', 'CONFIG'))
    body = '|\n'.join(encode(h) + '||' + encode(v) for rows in order for h, v in rows)
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output) as tmp:
        staged = Path(tmp) / target.name
        with ZipFile(staged, 'w') as archive:
            for name, data in [('project2.json', encode(meta)), (target.stem + '.epru', body)]:
                archive.writestr(ZipInfo(name, (2026, 12, 30, 0, 0, 0)), data.encode(), compress_type=ZIP_DEFLATED)
        checks = run_path(str(HERE.parent / 'prepare.py'))
        refs, = [row[3] for row in checks['PROJECTS'] if row[0] == HERE.name]
        checks['check_project'](staged, refs)
        staged.replace(target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('project', type=Path)
    parser.add_argument('--output', type=Path, required=True, help='将通过检查的 Prelude-04.epro2 写入此目录')
    args = parser.parse_args()
    normalize(args.project, args.output)
