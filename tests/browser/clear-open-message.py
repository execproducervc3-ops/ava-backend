import json, re, subprocess, time, os
ROOT=os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..'))
# a refused file's message can be cleared: its own button, and Reset entry. Needs Python Playwright and Chrome.
from playwright.sync_api import sync_playwright
srv=subprocess.Popen(['python3','-m','http.server','8765','-d',os.path.join(ROOT,'public')],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); time.sleep(1)
def handle(route, req=None): route.fulfill(status=200,content_type='application/json',body=json.dumps({'batches':[]}))
try:
 with sync_playwright() as pw:
  b=pw.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox']); pg=b.new_page(); errs=[]; pg.on('pageerror',lambda e: errs.append(str(e)))
  pg.route('**/.netlify/functions/**',handle); pg.goto('http://127.0.0.1:8765/greenlane/index.html'); pg.wait_for_timeout(800)
  pg.evaluate("()=>{ WHO={email:'john@test',role:'owner',org:'o1',customs:{}}; SESS='x'; document.querySelector('#login').style.display='none'; show('new'); }")
  pg.set_input_files('#openFiles',os.path.join(ROOT,'tests/fixtures/manifest-degroupage.xml')); pg.wait_for_timeout(1500)
  print('after open:', pg.inner_text('#openOut').replace('\n',' | '))
  pg.click('[data-clearopen]'); print('after Clear:', repr(pg.inner_text('#openOut')))
  pg.set_input_files('#openFiles',os.path.join(ROOT,'tests/fixtures/manifest-degroupage.xml')); pg.wait_for_timeout(1500)
  pg.click('#resetEntry'); pg.wait_for_timeout(300); print('after Reset:', repr(pg.inner_text('#openOut')), pg.inner_text('#readState'))
  print('errors', errs)
finally: srv.terminate()
