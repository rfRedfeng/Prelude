// 离线研究，输入来自 JLCEDA components。仅判断器件身份，不宣告可以运行。
import { readFileSync } from 'node:fs';
export const { profiles, models } = JSON.parse(
  readFileSync(new URL('./模型目录样例.json', import.meta.url)),
);

// 只测候选解析。正式入库和发布条件独立判断。
export function candidate(input, rows = profiles) {
  if (input.dnp) return 'excluded';
  const { supplier, supplierPart, manufacturer, mpn, footprintName, symbolPins } = input;
  const exact = (p) => p.mpn === mpn && [p.manufacturer, ...p.manufacturerAliases].includes(manufacturer);
  const found = rows.filter((p) =>
    supplierPart ? supplier === p.supplier && supplierPart === p.supplierPart : exact(p),
  );
  if (!found.length) return rows.some(exact) ? 'review' : 'unknown';
  if (found.length !== 1) return 'review';
  const [p] = found;
  if (
    (mpn && mpn !== p.mpn) ||
    (manufacturer && ![p.manufacturer, ...p.manufacturerAliases].includes(manufacturer)) ||
    footprintName !== p.footprintName ||
    !symbolPins ||
    Object.keys(symbolPins).length !== Object.keys(p.symbolPins).length ||
    Object.entries(p.symbolPins).some(([num, name]) => symbolPins[num] !== name)
  )
    return 'review';
  return p.profileId;
}

export function identify({ props, pinInfoMap }, { dnp = false } = {}) {
  if (dnp) return 'excluded';
  const pins = Object.values(pinInfoMap ?? {});
  const symbolPins = Object.fromEntries(pins.map((p) => [p.number, p.name]));
  if (Object.keys(symbolPins).length !== pins.length) return 'review';
  return candidate({
    supplier: props.Supplier,
    supplierPart: props['Supplier Part']?.trim(),
    mpn: props['Manufacturer Part']?.trim(),
    manufacturer: props.Manufacturer,
    footprintName: props.FootprintName,
    symbolPins,
  });
}
