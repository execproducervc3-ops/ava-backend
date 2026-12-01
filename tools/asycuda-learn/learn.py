#!/usr/bin/env python3
"""Learn SVG tariff facts from real ASYCUDA World import entries (exported XML).

ASYCUDA's live tariff is the authority; Customs' published tariff PDF lags behind it (missing national lines,
older rates). For every import item this records, per tariff line, only tariff facts - never names, values or parties:
  description as ASYCUDA prints it, ICD / VAT / CSC rates, excise (ad valorem % of value, or a rate per unit),
  the bottle deposit levy, and the supplementary units ASYCUDA asked for.
Usage: learn.py entry1.xml entry2.xml ...   (merges into greenlane-data/svg-tariff-asycuda.json)
"""
import sys, json, os, xml.etree.ElementTree as ET
OUT = os.path.join(os.path.dirname(__file__), '../../netlify/functions/greenlane-data/svg-tariff-asycuda.json')
def t(e, p):
    x = e.find(p)
    if x is None or x.find('null') is not None: return None
    return (x.text or '').strip() or None
num = lambda x: float(x) if x not in (None, '') else None
data = json.load(open(OUT)) if os.path.exists(OUT) else {'_source': 'Learned from real ASYCUDA World import entries; tariff facts only', 'lines': {}}
L = data['lines']; added = 0
for f in sys.argv[1:]:
    r = ET.parse(f).getroot()
    if t(r, 'Identification/Type/Type_of_declaration') != 'IM': continue
    reg = t(r, 'Identification/Registration/Date') or ''
    for it in r.findall('Item'):
        hs = t(it, 'Tarification/HScode/Commodity_code')
        if not hs: continue
        code = hs + (t(it, 'Tarification/HScode/Precision_1') or '000')
        tx = {t(l, 'Duty_tax_code'): (num(t(l, 'Duty_tax_Base')), num(t(l, 'Duty_tax_rate')), num(t(l, 'Duty_tax_amount'))) for l in it.findall('Taxation/Taxation_line') if t(l, 'Duty_tax_code')}
        cif = num(t(it, 'Valuation_item/Total_CIF_itm'))
        units = [t(s, 'Suppplementary_unit_code') for s in it.findall('Tarification/Supplementary_unit') if t(s, 'Suppplementary_unit_code')]
        desc = (t(it, 'Goods_description/Description_of_goods') or '').replace('\r', '').split('\n')[-1].strip()
        e = L.get(code, {})
        pref = t(it, 'Tarification/Preference_code')
        cpc = t(it, 'Tarification/Extended_customs_procedure') or '4000'
        if pref or cpc != '4000' or t(it, 'Tarification/National_customs_procedure') not in (None, '000'):
            # a preference or a concession changes the duty charged: keep the description, units, excise kind and levy only
            e.update({'desc': desc or e.get('desc'), 'units': units}); e.setdefault('seen', 0)
            if 'EXT' in tx: b, rt, amt = tx['EXT']; e['excise'] = {'kind': 'pct', 'rate': rt} if cif and abs(b - cif) < 0.02 else {'kind': 'per', 'rate': rt, 'unit': units[1] if len(units) > 1 else 'NMB'}
            if 'DBL' in tx: e['dbl'] = {'rate': tx['DBL'][1], 'unit': 'NMB'}
            L[code] = e; continue
        e.update({'desc': desc or e.get('desc'), 'duty': tx.get('ICD', (0, 0, 0))[1], 'vat': tx.get('VAT', (0, 0, 0))[1] if 'VAT' in tx else e.get('vat'), 'csc': tx.get('CSC', (0, 6, 0))[1], 'units': units})
        if 'EXT' in tx:
            b, rt, amt = tx['EXT']
            e['excise'] = {'kind': 'pct', 'rate': rt} if cif and abs(b - cif) < 0.02 else {'kind': 'per', 'rate': rt, 'unit': units[1] if len(units) > 1 else 'NMB'}
        if 'DBL' in tx: e['dbl'] = {'rate': tx['DBL'][1], 'unit': 'NMB'}
        e['seen'] = e.get('seen', 0) + 1; e['last'] = reg
        L[code] = e; added += 1
json.dump(data, open(OUT, 'w'), indent=1, sort_keys=True)
print(f'{added} items read; {len(L)} lines known from ASYCUDA')
