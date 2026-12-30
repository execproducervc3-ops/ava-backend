// House air waybills (IATA Cargo-XML XFZB 3.00): building them from a forwarder's houses, the checks that stand in for
// IATA's schema, reading Customs' XFNM replies, and sending through a pretend ASYCUDA IATA service (REST and SOAP).
// Run: node tests/xfzb.js   (uses xmllint, if present, to check every file is well-formed XML)
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const X = require('../public/greenlane/xfzb.js');
const IATA = require('../netlify/functions/greenlane-iata.js');
let pass = 0, fail = 0; const out = [];
const ok = (n, c, info = '') => { c ? pass++ : fail++; out.push(`${c ? 'ok  ' : 'FAIL'} ${n}${info && !c ? ' — ' + info : ''}`); };
const wellFormed = xml => { try { const f = path.join(os.tmpdir(), `xfzb-${Date.now()}-${Math.random().toString(36).slice(2)}.xml`); fs.writeFileSync(f, xml); try { cp.execSync(`xmllint --noout ${JSON.stringify(f)}`, { stdio: 'pipe' }); return true; } catch (e) { return false; } finally { fs.unlinkSync(f); } } catch (e) { return null; } };

const master = { mawb: '001-12345675', flight: 'AA 1234', carrier: 'AA', date: '2026-12-30', origin: 'USMIA', destination: 'VCAIA', sender: 'GLFWD01', forwarder: { name: 'MIAMI FORWARDER LLC', city: 'MIAMI', country: 'US' } };
const house = (o = {}) => ({ bol_reference: 'GLA100001', exporter: 'AMAZON.COM', exporter_city: 'MIAMI', departure_code: 'USMIA', consignee: 'JOHN SMITH', consignee_address: 'MCKIES HILL, KINGSTOWN', consignee_phone: '+1 784 555 0100', consignee_code: '1234567', packages: 2, gross_kg: 3.4, description: 'CLOTHING AND SHOES', value: 120.5, freight: 18, freight_currency: 'USD', hs_code: '6204.62', ...o });

// ---- building
const b = X.build(house(), master, { now: Date.UTC(2026, 11, 30, 15, 0, 0) });
ok('builds one XFZB', b.ok && /<rsm:HouseWaybill /.test(b.xml), JSON.stringify(b.error || ''));
ok('header says house waybill 703, version 3.00, Creation', /<ram:TypeCode>703</.test(b.xml) && /<ram:VersionID>3\.00</.test(b.xml) && /<ram:PurposeCode>Creation</.test(b.xml));
ok('uses the XFZB 3.00 namespaces', /xmlns:rsm="iata:housewaybill:1"/.test(b.xml) && /xmlns:ram="iata:datamodel:3"/.test(b.xml));
ok('sender is a certified party (schemeID C)', /<ram:PrimaryID schemeID="C">GLFWD01</.test(b.xml));
ok('house number in the business header', /<rsm:BusinessHeaderDocument>\s*<ram:ID>GLA100001</.test(b.xml));
ok('master air waybill linked', /<ram:TransportContractDocument>\s*<ram:ID>001-12345675</.test(b.xml));
ok('Miami to Argyle as MIA / SVD', (b.xml.match(/<ram:ID>MIA</g) || []).length >= 2 && (b.xml.match(/<ram:ID>SVD</g) || []).length >= 2);
ok('value for Customs carried with currency', /<ram:DeclaredValueForCustomsAmount currencyID="USD">120\.50</.test(b.xml) && !/NilCustomsValueIndicator/.test(b.xml));
ok('consignee city taken from the address', /<ram:ConsigneeParty>[\s\S]*<ram:CityName>KINGSTOWN</.test(b.xml));
ok('consignee country defaults to VC', /<ram:ConsigneeParty>[\s\S]*?<ram:CountryID>VC</.test(b.xml));
ok('shipper country from the place of loading (US)', /<ram:ConsignorParty>[\s\S]*?<ram:CountryID>US</.test(b.xml));
ok('consignee phone included', /<ram:CompleteNumber>\+1 784 555 0100</.test(b.xml));
ok('consignee TIN as a customs note (CNE / T)', /<ram:IncludedCustomsNote>\s*<ram:ContentCode>T<\/ram:ContentCode>\s*<ram:Content>1234567<\/ram:Content>\s*<ram:SubjectCode>CNE</.test(b.xml));
ok('flight as main carriage by air (mode 4)', /<ram:ModeCode>4<\/ram:ModeCode>\s*<ram:ID>AA1234</.test(b.xml));
ok('item line has HS code, weight, pieces, description, chargeable weight', /<ram:TypeCode listAgencyID="1">620462</.test(b.xml) && /<ram:PieceQuantity>2</.test(b.xml) && /<ram:Identification>CLOTHING AND SHOES</.test(b.xml) && /<ram:ChargeableWeightMeasure unitCode="KGM">3\.4</.test(b.xml));
// element order inside the house consignment, as in the 3.00 sample
const order = ['NilCarriageValueIndicator', 'DeclaredValueForCustomsAmount', 'NilInsuranceValueIndicator', 'TotalChargePrepaidIndicator', 'WeightTotalChargeAmount', 'TotalDisbursementPrepaidIndicator', 'IncludedTareGrossWeightMeasure', 'TotalPieceQuantity', 'SummaryDescription', 'ConsignorParty', 'ConsigneeParty', 'FreightForwarderParty', 'OriginLocation', 'FinalDestinationLocation', 'SpecifiedLogisticsTransportMovement', 'IncludedCustomsNote', 'ApplicableOriginCurrencyExchange', 'IncludedHouseConsignmentItem'];
const hc = b.xml.split('<ram:IncludedHouseConsignment>')[1] || '';
const pos = order.map(t => hc.indexOf('<ram:' + t));
ok('house consignment elements in the 3.00 order', pos.every(p => p >= 0) && pos.every((p, i) => i === 0 || p > pos[i - 1]), JSON.stringify(order.filter((t, i) => pos[i] < 0)));
const wf = wellFormed(b.xml);
if (wf !== null) ok('well-formed XML (xmllint)', wf); else out.push('..   (xmllint not present)');

// no value: filed as "no value declared", with a warning
const nv = X.build(house({ value: null }), master);
ok('no value -> NilCustomsValueIndicator plus a warning', nv.ok && /<ram:NilCustomsValueIndicator>true</.test(nv.xml) && nv.warnings.some(w => /no value/.test(w)));
// escaping and odd characters
const odd = X.build(house({ consignee: 'K & D <TRADING>\u0007', description: 'TOYS "MIXED"' }), master);
ok('names with & < > are escaped, control characters dropped', odd.ok && /K &amp; D &lt;TRADING&gt;</.test(odd.xml) && !/\u0007/.test(odd.xml) && wellFormed(odd.xml) !== false);

// ---- checks that stop a file
const err = (o, re) => { const r = X.build(house(o), master); return !r.ok && r.error.some(e => re.test(e)); };
ok('no description is refused', err({ description: '' }, /no description/));
ok('no consignee city is refused', err({ consignee_address: 'KINGSTOWN', consignee_city: '' }, /no consignee city/));
ok('no pieces is refused', err({ packages: 0 }, /no number of pieces/));
ok('no weight is refused', err({ gross_kg: null }, /no gross weight/));
ok('no shipper is refused', err({ exporter: '' }, /no shipper name/));
ok('house number over 35 is refused', err({ bol_reference: 'X'.repeat(36) }, /35/));
const vague = X.build(house({ description: 'PERSONAL EFFECTS' }), master);
ok('a vague description is warned about, not refused', vague.ok && vague.warnings.some(w => /too vague/.test(w)));
const p = X.problems([house(), house()], { ...master, mawb: '001-12345678' });
ok('the same house twice is refused', p.errors.some(e => /used twice/.test(e)));
ok('a master number that fails the check digit is warned', p.warnings.some(w => /check digit/.test(w)));
ok('a master that is not an air waybill is refused', X.problems([house()], { ...master, mawb: 'MAEU123' }).errors.some(e => /not an air waybill/.test(e)));
ok('no sender ID is refused', X.problems([house()], { ...master, sender: '' }).errors.some(e => /sender/.test(e)));

// ---- a forwarder-sized flight
const many = Array.from({ length: 1500 }, (_, i) => house({ bol_reference: 'GLA' + (200000 + i), consignee: 'CUSTOMER ' + (i + 1), value: 10 + i % 300 }));
const t0 = Date.now(), all = X.buildAll(many, master);
ok(`builds 1,500 house air waybills (${Date.now() - t0} ms)`, all.ok && all.count === 1500 && all.files.every(f => /^XFZB-GLA\d+\.xml$/.test(f.name)));
ok('one file per house, each its own number', new Set(all.files.map(f => f.hawb)).size === 1500);

// ---- Customs' replies
const xfnm = (status, cond, reason) => `<?xml version="1.0"?><rsm:Response xmlns:rsm="iata:response:2" xmlns:ram="iata:datamodel:3"><rsm:MessageHeaderDocument><ram:ID>R1</ram:ID></rsm:MessageHeaderDocument><rsm:BusinessHeaderDocument><ram:ID>001-12345675-GLA100001</ram:ID><ram:StatusCode>${status}</ram:StatusCode></rsm:BusinessHeaderDocument><rsm:ResponseStatus><ram:ConditionCode>${cond}</ram:ConditionCode><ram:Reason>${reason}</ram:Reason></rsm:ResponseStatus></rsm:Response>`;
const r1 = X.parseXFNM(xfnm('Processed', 'Acknowledgement', 'OK'));
ok('reads Processed as accepted', r1.ok && r1.accepted && !r1.rejected && r1.document === '001-12345675-GLA100001');
const r2 = X.parseXFNM(xfnm('Received', 'Acknowledgement', 'Waiting for master'));
ok('reads Received as waiting for its master', r2.waiting && !r2.accepted);
const r3 = X.parseXFNM(xfnm('Rejected', 'Error', 'Consignee name missing'));
ok('reads Rejected with its reason', r3.rejected && r3.reason === 'Consignee name missing');
ok('something else is not an XFNM', X.parseXFNM('<html></html>').error);

// ---- sending, against a pretend ASYCUDA IATA service
(async () => {
  ok('not set up: says so and sends nothing', (await IATA.send(b.xml, { env: {} })).notSetUp === true);
  ok('refuses plain http to a real host', /https/.test((await IATA.send(b.xml, { env: { GL_IATA_MODE: 'rest', GL_IATA_URL: 'http://customs.example/iata/' } })).error || ''));
  let tokenCalls = 0, last = null;
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      const j = o => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/iata/token') {
        tokenCalls++;
        const good = req.headers.authorization === 'Basic ' + Buffer.from('AA#001:secret').toString('base64');
        if (!good) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ errorMessage: 'IATA-002 Unauthorised' })); }
        return j({ access_token: 'tok123', token_type: 'Bearer', expires_in: 300 });
      }
      if (req.url === '/iata/sendMessageXFZB') {
        if (req.headers.authorization !== 'Bearer tok123') { res.writeHead(401); return res.end('{}'); }
        const q = JSON.parse(body); last = q;
        const xml = Buffer.from(q.messageXML, 'base64').toString('utf8');
        if (q.structure !== 4) return j({ success: false, errorMessage: 'IATA-017 Wrong structure' });
        const reject = /NilCustomsValueIndicator/.test(xml);
        return j({ success: true, correlationId: 'c-1', idDocument: '001-12345675-GLA100001', xmlPayload: Buffer.from(reject ? xfnm('Rejected', 'Error', 'No value for Customs') : xfnm('Processed', 'Acknowledgement', 'OK')).toString('base64') });
      }
      if (req.url === '/asyws2iata/WSIATACargoXML') {
        const okCall = /<api:sendMessageXFZB>/.test(body) && /<airline>AA<\/airline>/.test(body) && /<xfzb><!\[CDATA\[<\?xml/.test(body);
        res.writeHead(okCall ? 200 : 500, { 'Content-Type': 'text/xml' });
        return res.end(okCall ? `<S:Envelope xmlns:S="http://schemas.xmlsoap.org/soap/envelope/"><S:Body><ns2:sendMessageXFZBResponse xmlns:ns2="http://www.asycuda.org/api2"><xfnm>${xfnm('Received', 'Acknowledgement', 'Waiting for XFFM').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</xfnm></ns2:sendMessageXFZBResponse></S:Body></S:Envelope>` : '<S:Envelope><S:Body><S:Fault><faultstring>Bad request</faultstring></S:Fault></S:Body></S:Envelope>');
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const rest = { GL_IATA_MODE: 'rest', GL_IATA_URL: `http://127.0.0.1:${port}/iata`, GL_IATA_USER: 'AA#001', GL_IATA_PASS: 'secret', GL_IATA_AIRLINE: 'AA' };
  const s1 = await IATA.send(b.xml, { env: rest });
  ok('REST: logs in, sends, reads Processed', s1.ok && s1.accepted && s1.document === '001-12345675-GLA100001', JSON.stringify(s1));
  ok('REST: message went Base64-encoded with structure 4 and the airline', last && last.structure === 4 && last.airline === 'AA' && Buffer.from(last.messageXML, 'base64').toString().includes('GLA100001'));
  await IATA.send(b.xml, { env: rest });
  ok('REST: reuses the token while it is valid', tokenCalls === 1, String(tokenCalls));
  const s2 = await IATA.send(nv.xml, { env: rest });
  ok('REST: a rejection comes back with its reason', s2.rejected && /No value/.test(s2.reason));
  IATA._tokens.clear();
  const bad = await IATA.send(b.xml, { env: { ...rest, GL_IATA_PASS: 'wrong' } });
  ok('REST: a wrong login is reported plainly', /refused the login/.test(bad.error || ''), JSON.stringify(bad));
  ok('REST: no airline code is refused before sending', /airline/.test((await IATA.send(b.xml, { env: { ...rest, GL_IATA_AIRLINE: '' } })).error || ''));
  const soap = await IATA.send(b.xml, { env: { GL_IATA_MODE: 'soap', GL_IATA_URL: `http://127.0.0.1:${port}/asyws2iata/WSIATACargoXML?wsdl`, GL_IATA_AIRLINE: 'AA' } });
  ok('SOAP: sends sendMessageXFZB and reads Received (waiting for the flight manifest)', soap.ok && soap.waiting, JSON.stringify(soap));
  const down = await IATA.send(b.xml, { env: { GL_IATA_MODE: 'rest', GL_IATA_URL: 'http://127.0.0.1:1/iata/', GL_IATA_AIRLINE: 'AA' } });
  ok('Customs unreachable: a plain error, no crash', /reach Customs|refused the login/.test(down.error || ''), JSON.stringify(down));
  srv.close();
  console.log(out.join('\n')); console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
