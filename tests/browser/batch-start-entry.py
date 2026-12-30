import json, re, subprocess, time, os, sys
PUB=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','public')
# Start entry on a batch must open the entry screen, also when the batch was saved before the manifest was read
# (batch name typed first, a trial, or a reopened batch). Needs Python Playwright and Chrome.
from playwright.sync_api import sync_playwright
H=[dict(line_number=i+1,bol_reference=f'SPXT402{11+i}',master_bol='999-55501234',consignee='Test Person',consignee_code='C1',packages=1,package_code='BX',gross_kg=5,freight=20,freight_currency='USD',departure_code='USMIA',kind='awb') for i in range(3)]
srv=subprocess.Popen(['python3','-m','http.server','8765','-d',PUB],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); time.sleep(1)
DB={}; FAIL=[]
def handle(route, req=None):
    r=route.request; a=re.search(r'action=(\w+)',r.url).group(1); body=json.loads(r.post_data or '{}')
    if a=='batchSave':
        b=body['batch']; b['id']=b.get('id') or 'b1'; DB[b['id']]=b; out=(200,{'ok':True,'id':b['id'],'batch':b})
    elif a=='batchClaim':
        b=DB.get(body['batchId']); ok=b and any(h['key']==body['key'] for h in b['houses'])
        out=(200,{'ok':True,'batch':b}) if ok else (404,{'error':'No such waybill'})
    else: out=(200,{'batches':[]} if a=='batchList' else {})
    route.fulfill(status=out[0],content_type='application/json',body=json.dumps(out[1]))
try:
 with sync_playwright() as pw:
  b=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
  for case in ['fresh batch, read PDF','batch saved before reading (name typed / trial / reopened batch)']:
    DB.clear(); pg=b.new_page(); pg.route('**/.netlify/functions/**',handle)
    pg.goto('http://127.0.0.1:8765/greenlane/index.html'); pg.wait_for_timeout(800)
    pg.evaluate("""async ([h,pre])=>{ WHO={email:'john@test',role:'owner',org:'o1',customs:{}}; SESS='x'; document.querySelector('#login').style.display='none'; show('batch'); newBatch(); if(pre) await saveBatchQuiet(); addHouses(h); drawBatch(); }""",[H,'before' in case])
    pg.locator('[data-bgo]').first.click(); pg.wait_for_timeout(1200)
    dlg=pg.evaluate("[...document.querySelectorAll('body > div')].filter(d=>d.style.position==='fixed').map(d=>d.innerText.replace(/\\s+/g,' ').slice(0,160))")
    shown=not pg.evaluate("document.querySelector('#new').classList.contains('hide')"); FAIL.append(case) if not shown else None; print(('ok  ' if shown else 'FAIL'),case,dlg); pg.close()
finally: srv.terminate()
sys.exit(1 if FAIL else 0)
