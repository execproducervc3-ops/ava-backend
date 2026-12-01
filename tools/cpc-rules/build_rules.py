"""Draft rules table for every SVG customs procedure code (CPC + national additional code).
Layers, in order of trust:
  1. the code's own description, where it states the relief ("75% of IMP.DUTY & VAT", "CSC payable")   -> confidence: stated
  2. the CET Order 2022 List of Conditional Duty Exemptions, matched by meaning                          -> confidence: law
  3. the returning nationals conditions (Customs form)                                                    -> confidence: law
  4. the procedure itself (temporary admission, re-import, warehousing, transit, export)                 -> confidence: procedure
Anything not covered is left 'to confirm'."""
import json, re, csv
from collections import Counter

CPC = json.load(open('/home/claude/ava-backend/netlify/functions/greenlane-data/svg-cpc.json'))
rows = CPC['codes']
CDE = json.load(open('/tmp/law/cde-items.json'))
CDE_BY = {i['key']: i for i in CDE}
TAXES = ['ICD', 'EXC', 'CSC', 'VAT', 'VSUR']   # import duty, excise, customs service charge, VAT, vehicle surcharge
NAME = {'ICD': 'import duty', 'EXC': 'excise', 'CSC': 'CSC', 'VAT': 'VAT', 'VSUR': 'vehicle surcharge'}

# ---- route and regime from the 4-digit procedure (first digit = requested, next = previous; 70/71 = from warehouse)
def route(c):
    prev = c[2:]
    return {'70': 'from a private bonded warehouse', '71': 'from a public bonded warehouse', '51': 'after temporary admission', '52': 'after inward processing',
            '21': 'after outward processing', '22': 'after temporary export', '23': 'after temporary export'}.get(prev, 'direct')
def regime(c):
    return {'1': 'export', '2': 'temporary export', '3': 're-export', '4': 'entry for home use', '5': 'temporary admission / inward processing', '6': 're-importation',
            '7': 'warehousing', '8': 'transit / transhipment', '9': 'other / special'}[c[0]]

# ---- layer 1: what the description states
TAXWORDS = [('VSUR', r'v(?:ehicle)?\.?\s*sur(?:tax|charge)|\bsurtax'), ('ICD', r'i(?:mp(?:ort)?)?\.?\s*duty|\bicd\b|\biduty'), ('EXC', r'excise|\bext\b|\bexc\b'), ('CSC', r'\bcsc\b'), ('VAT', r'\bvat\b')]
def taxes_in(s):
    return [t for t, re_ in TAXWORDS if re.search(re_, s, re.I)]
def from_description(d):
    s = d.replace('wavier', 'waiver')
    rel, pay, notes = {}, [], []
    # explicit "X payable" / "payable in full"
    for m in re.finditer(r'((?:[\w.]+[ ,&]*){1,5}?)\s*payable(?: in full)?', s, re.I):
        for t in taxes_in(m.group(1)): pay.append(t)
    # "nn% (waiver|on|of|relief) <taxes>"
    m = re.search(r'(\d{1,3})\s*%\s*(?:waiver|relie\w*)?\s*(?:on|of)?\s*(.*)', s, re.I)
    if m:
        pct = int(m.group(1)); tail = m.group(2)
        tail = re.split(r'payable', tail, flags=re.I)[0]
        ts = taxes_in(tail)
        if re.search(r'all\s+(?:duties|taxes)', tail, re.I):
            ts = ['ICD', 'EXC', 'VAT'] + (['CSC'] if re.search(r'csc', tail, re.I) else []) + (['VSUR'] if re.search(r'sur', tail, re.I) else [])
            if not re.search(r'csc', s, re.I): notes.append('"all taxes": whether CSC is included is not stated')
        for t in ts: rel[t] = pct
        if not ts: notes.append(f'{pct}% waiver stated; which taxes it covers is not stated')
        if re.search(r'&\s*100%\s*excise', s, re.I): rel['EXC'] = 100
        m2 = re.search(r'&\s*(\d{1,3})\s*%\s*CSC', s, re.I)
        if m2: rel['CSC'] = int(m2.group(1))
    # "exempt" wording: "-VAT exempt", "ICD & VAT Exempt", "CSC Exempt", "Duty & EXC Exempt", "Not Liable to duty", "relief from CSC"
    m = re.search(r'((?:[\w.]+[ ,&-]*){1,4})\s*exempt', s, re.I)
    if m:
        ts = taxes_in(m.group(1)) or (['ICD'] if re.search(r'duty', m.group(1), re.I) else [])
        if not ts and re.search(r'vat act', s, re.I): ts = ['VAT']
        for t in ts: rel.setdefault(t, 100)
    if re.search(r'vat exempt|vat zero rated|zero rated', s, re.I): rel.setdefault('VAT', 100); notes.append('VAT: ' + ('zero-rated' if re.search('zero', s, re.I) else 'exempt'))
    if re.search(r'not liable to duty|100% on all duties|unaltered 100%', s, re.I): rel.setdefault('ICD', 100)
    if re.search(r'relief from csc|csc waived', s, re.I): rel['CSC'] = 100
    if re.search(r'non-?vat payable', s, re.I): rel.setdefault('VAT', 100)
    for t in pay: rel.pop(t, None)
    return rel, sorted(set(pay)), notes

# ---- layer 2: CET conditional duty exemption list, matched by meaning
PREFIX_SEC = {'Agr': ['II'], 'Fish': ['III'], 'Fsh': ['III'], 'Hlth': ['VIII'], 'Shp': ['IV'], 'Air': ['V'], 'Hot': ['VI'], 'Tou': ['VI'], 'Edu': ['VII'], 'Health': ['VIII'], 'Gov': ['IX'], 'GOV': ['IX'],
              'Mil': ['X'], 'Dip': ['XI'], 'Ind': ['I']}
STOP = set('the of and for or in by to a an as such use used imported goods including incl includ etc approved with on be are is which other its their'.split())
def toks(s): return {w for w in re.findall(r'[a-z]{3,}', s.lower()) if w not in STOP}
MANUAL = {'I04': 'I.C', 'IF3': 'I.C', 'A04': 'II.C', 'G05': 'XIII.H', 'G06': 'IX.A', 'V10': 'XIII.J', 'V11': 'XIII.J', 'I08': 'I.A'}
def match_cde(desc, add):
    if add in MANUAL: return CDE_BY.get(MANUAL[add]), 1
    p = desc.split(':')[0].strip() if ':' in desc[:8] else ''
    secs = PREFIX_SEC.get(p)
    if not secs and add and add[0] == 'V' and add[1:].isdigit(): secs = ['XIII']
    if not secs and add in ('P01', 'P02', 'P03'): secs = ['XII']
    if not secs: return None, 0
    d = toks(desc.split(':', 1)[-1])
    best, score = None, 0
    for it in CDE:
        if it['sec'] not in secs: continue
        t = toks(it['text'][:260]); sc = len(d & t) / (len(d) or 1)
        if sc > score: best, score = it, sc
    return (best, score) if score >= 0.34 else (None, score)
def approver(text):
    found = []
    for m in re.finditer(r'(?:approved by|admitted (?:as such )?by|admitted by|certified by|granted by|to the satisfaction of|specified by|on the signed declaration of)\s+(?:the\s+)?((?:appropriate |Senior |Competent |proper )?(?:Comptroller of Customs(?: and Excise)?|Cabinet|Minister(?: of \w+)?|Ministry of \w+|Director General of Finance and Planning|Fisheries Officer|Medical Officer|Authority|Customs Authorities|Officer|head of the denomination))', text, re.I):
        found.append(m.group(1).strip())
    if found: return ' / '.join(dict.fromkeys(f[0].upper() + f[1:] for f in found))
    if re.search(r'Comptroller', text): return 'Comptroller of Customs'
    if 'Comptroller' in text: return 'Comptroller of Customs'
    if 'Cabinet' in text: return 'Cabinet'
    return ''

out = []
for r in rows:
    c, a, d = r['cpc'], r['add'], r['desc']
    rel, pay, notes = from_description(d)
    basis, conf, appr, cond, src = [], 'to confirm', '', '', ''
    if rel or pay: basis.append('stated in the code description'); conf = 'stated'
    # concession families
    if c[:2] in ('43', '44') or (c[0] == '4' and c[1] in '3') or (c in ('8100',) and a == 'G01'):
        it, sc = match_cde(d, a)
        if it:
            src = f"CET Order 2022, List of Conditional Duty Exemptions, {it['key']}"
            if 'ICD' not in rel: rel['ICD'] = 100
            appr = approver(it['text']); cond = it['text'][:400]
            basis.append('conditional duty exemption (CET)'); conf = 'stated' if conf == 'stated' else 'law'
            notes.append('CET exemption covers import duty only; CSC and VAT not stated by the CET list')
    # "goods entered under multiple authorities: cond. duty exemption, CSC & VAT acts"
    if re.search(r'multiple authorities', d, re.I):
        tail = d.split(':', 1)[-1]; rel = {}
        if re.search(r'cond\.? duty exemption', tail, re.I): rel['ICD'] = 100
        for t in taxes_in(tail): rel[t] = 100
        conf = 'stated'; basis.append('relief under each Act named'); notes.append('each Act\'s own conditions apply')
    # 43xx is the conditional duty exemption regime: a code that only says what is payable still has import duty relieved
    if c[:2] == '43' and pay and 'ICD' not in rel and 'ICD' not in pay:
        rel['ICD'] = 100; notes.append('import duty relief inferred from the conditional duty exemption regime (43xx)')
    # VAT Act (Cap. 445, 2009 revised edition) Fifth Schedule: exempt imports tied to CET exemption items
    VAT5 = {'XI': ('item 9 and 3', 'diplomatic and international organisation goods'), 'XII': ('item 3 and 5', 'removal and travel goods'),
            'II': ('item 11', 'only for a taxable agriculture business, not private or domestic use'), 'III': ('item 11', 'only for a taxable fishing business, not private or domestic use'),
            'VIII': ('item 13', 'goods for use in health')}
    VAT5_ITEMS = {'XIII.I': ('item 10', 'development aid, as approved by the Minister'), 'XIII.Q': ('item 14', 'donated clothing, as approved by the Minister'), 'XIII.V': ('item 15', 'disaster relief, as approved by the Minister')}
    it_key = (src.split(', ')[-1] if src.startswith('CET') else '')
    hit = VAT5_ITEMS.get(it_key) or VAT5.get(it_key.split('.')[0] if it_key else '')
    if hit and 'VAT' not in pay:
        rel.setdefault('VAT', 100); src += f"; VAT Act Fifth Schedule {hit[0]}"; notes.append('VAT exempt: ' + hit[1])
    if a == 'P02': rel.update({'VAT': 100}); src = (src + '; ' if src else '') + 'VAT Act Fifth Schedule item 6'; notes.append('personal effects (not merchandise) of a citizen or resident who died abroad')
    if a == 'P20': src = 'VAT Act Fifth Schedule item 7'; notes.append('unsolicited gift from a person abroad, each item not over EC$130; not baggage, wine, spirits or tobacco'); conf = 'law' if conf == 'to confirm' else conf
    if c[0] == '6' and re.search(r'unaltered|not liable|re-?import', d, re.I): rel.setdefault('VAT', 100); src = src or 'VAT Act Fifth Schedule item 4'; notes.append('returned unaltered, no change of ownership; not if the export was zero-rated')
    if c[0] == '8' and re.search(r'tran', d, re.I): src = src or 'VAT Act Fifth Schedule item 8'
    if a == 'L36': src = 'VAT Act Third Schedule (zero-rated: e.g. non-packaged rice, cane sugar, milk, baby formula, non-packaged flour, cooking oil, salt, toilet paper, diapers, computers, solar panels and water heaters)'; conf = 'law'
    if a == 'L35': src = 'VAT Act Fourth and Fifth Schedules (exempt supplies and imports)'; rel.setdefault('VAT', 100); conf = 'law'
    if a == 'P10':
        rel = {'ICD': 75, 'EXC': 75, 'VAT': 75}; pay = ['CSC', 'VSUR']; conf = 'law'; basis.append('returning nationals conditions')
        src = 'Customs: Duty Free Concession for Returning Nationals (form)'; appr = 'Comptroller of Customs'
        cond = 'Lived abroad at least 10 years; returning to reside permanently; one motor vehicle per household (trucks excluded); pays 25% of import duty, excise and VAT; CSC in full; vehicle surcharge in full if over 4 years old'
    if a == 'P11':
        rel = {'ICD': 100, 'EXC': 100, 'VAT': 100, 'CSC': 100}; pay = []; conf = 'law'; basis.append('returning nationals conditions')
        src = 'Customs: Duty Free Concession for Returning Nationals (form)'; appr = 'Comptroller of Customs'
        cond = 'Household and personal effects, new or used, completely free of all taxes; lived abroad at least 10 years; returning to reside permanently; conditions apply'; src += '; VAT Act Fifth Schedule item 5'
        notes.append('form says "free of all taxes"; whether CSC is included should be confirmed')
    if a.startswith('W') or a.startswith('C') and c[:2] == '47':
        appr = appr or 'Cabinet'; src = src or 'Duties and Taxes (Exemption in the Public Interest) Act, Cap. 426, s.2 (Cabinet may exempt from any duties or taxes)'
        if a.startswith('W') or 'cabinet' in d.lower(): notes.append('Cabinet decision reference required; for motor vehicles, taxes fall due if sold or given away within 4 years (Cap. 426 s.3(2))') if 'vehicle' in d.lower() or a in ('C01', 'C03', 'C04', 'C08', 'G10') else None
    if c[:2] == '45' and a.startswith('L') and not rel: notes.append('relief under the named Act or agreement; check its terms'); conf = conf if conf != 'to confirm' else 'to confirm'
    if c == '4000' and a == '000': rel, pay, conf, basis = {}, [], 'procedure', ['normal entry: all taxes payable']
    if c in ('4200',) and a == '000': conf, basis = 'procedure', ['entry for home use with simultaneous re-export: check']
    # special procedures
    reg = regime(c)
    if c[0] == '5' and not rel: notes.append('duty secured by bond/guarantee; goods must be re-exported within the time allowed'); conf = 'procedure' if conf == 'to confirm' else conf
    if c[0] == '7': rel = rel or {'ICD': 100, 'EXC': 100, 'VAT': 100, 'CSC': 100}; notes.append('taxes suspended while in bond; paid on removal for home use'); conf = 'procedure' if conf == 'to confirm' else conf
    if c[0] == '8' and a == '000': rel = {'ICD': 100, 'EXC': 100, 'VAT': 100, 'CSC': 100}; notes.append('transit/transhipment: taxes suspended under guarantee'); conf = 'procedure'
    if c[0] in '123' and a in ('000',): rel = {}; notes.append('export: no import taxes'); conf = 'procedure'
    PROC = {('4070', '000'): 'out of a private bonded warehouse for home use: taxes suspended in bond are now payable',
            ('4071', '000'): 'out of a Customs (public) warehouse for home use: taxes suspended in bond are now payable',
            ('4051', '000'): 'after temporary admission, kept for home use: taxes now payable; link to the temporary admission entry',
            ('4052', '000'): 'after inward processing, kept for home use: taxes now payable; link to the inward processing entry',
            ('4100', '000'): 'payment of taxes on goods previously relieved (e.g. a concession item sold or used otherwise): link to the original entry',
            ('4000', '800'): 'certified entry for goods short-shipped: link to the original entry; adjusts the taxes paid',
            ('4000', '801'): 'certified entry for goods short-landed: link to the original entry; adjusts the taxes paid',
            ('4000', '802'): 'certified entry for goods short-packed: link to the original entry; adjusts the taxes paid'}
    if (c, a) in PROC and not rel: notes.append(PROC[(c, a)]); conf = 'procedure'
    if c[0] == '6' and a == '000' and not rel: notes.append('re-importation: duty relief depends on the goods returning unaltered (see the national codes); VAT exempt if unaltered and no change of ownership (VAT Act Fifth Schedule item 4)'); conf = 'procedure'
    if re.match(r'I[AF]\d', a): notes.append('industry concession (CET list I / Fiscal Incentives order): enter the approval or order reference; "non-VAT registered" codes suggest VAT is payable')
    if conf == 'to confirm' and not rel:
        if re.search(r'agreement|act\b|act#|chapter|corp|authority|company|house owners|direct imports|association|college|university', d, re.I):
            notes.append('relief is set by the named Act or agreement: enter its reference; taxes relieved to be confirmed from its terms')
        elif re.search(r'cabinet|concession|waiver', d, re.I):
            notes.append('relief is set by the Cabinet decision or concession letter: enter its reference and the percentage granted')
    out.append({'cpc': c, 'add': a, 'code': f'{c} {a}', 'description': d, 'regime': reg, 'route': route(c),
                'relief': {t: rel[t] for t in TAXES if t in rel}, 'payable': pay,
                'relief_text': ', '.join(f"{rel[t]}% {NAME[t]}" for t in TAXES if t in rel) or ('none — all taxes payable' if conf == 'procedure' and c[0] == '4' else ''),
                'payable_text': ', '.join(NAME[t] for t in pay), 'approver': appr, 'source': src, 'conditions': cond,
                'notes': '; '.join(dict.fromkeys(n for n in notes if n)), 'confidence': conf})

json.dump(out, open('/tmp/law/rules.json', 'w'), indent=1)
print(len(out), 'rows'); print(Counter(o['confidence'] for o in out))
print('with relief stated or found:', sum(1 for o in out if o['relief'] or o['payable'] or o['confidence'] == 'procedure'))
for k in ['4700 W27', '4700 W01', '4300 G07', '4300 G11', '4300 A01', '4300 F07', '4500 L36', '4700 P10', '4300 V08', '4300 D01', '4300 T08', '5100 820', '6023 822', '4700 W52', '4500 U04', '4700 C05']:
    o = next(x for x in out if x['code'] == k); print(f"{k:9s} {o['confidence']:9s} relief[{o['relief_text']}] payable[{o['payable_text']}] appr[{o['approver']}] src[{o['source'][:60]}]")
