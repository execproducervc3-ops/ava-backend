// Run: node tests/fuzz-manifest.js [cases] [seed]   (JUNK=0.02 for gentler input; needs xmllint)
// Fuzz for the degroupage builder + manifest importer: random houses/masters -> builder; invariant: result.ok => XML is schema-valid
// and re-parses to the same waybills; result.error => no XML. Random truncations/corruptions of real manifests -> never throws, never imports short.
const fs=require('fs'),cp=require('child_process'),os=require('os'),path=require('path');
const R=path.join(__dirname,'..')+'/';const MB=require(R+'public/greenlane/manifest-build.js'),MX=require(R+'public/greenlane/manifest-xml.js');
let seed=+process.argv[3]||1;const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296};const pick=a=>a[Math.floor(rnd()*a.length)];
const N=+process.argv[2]||300;
const junk=['','  ','A','Ünï','a&b<c>"d\'','\u0000x','\u0007','\uD800','🙂','ABC123','x'.repeat(17),'x'.repeat(18),'x'.repeat(70),'x'.repeat(5000),'\n','\t',null,undefined,0,-1,1.5,'1e3','NaN',Infinity];
const str=()=>rnd()<(+process.env.JUNK||0.2)?pick(junk):'OK', numv=()=>rnd()<(+process.env.JUNK*1.5||0.3)?pick([0,-1,1,2,40,1200,12.3456,'7','abc',null,undefined,NaN,Infinity,1e21]):3;
const xsd=R+'tests/fixtures/Awbolds-SVG.xsd';let fails=[],okN=0,errN=0,cnt={};
function valid(x){const f=path.join(os.tmpdir(),'fz'+process.pid+'.xml');fs.writeFileSync(f,x);try{cp.execSync(`xmllint --noout --schema ${xsd} ${f}`,{stdio:'pipe'});return true}catch(e){return String(e.stderr).split('\n').slice(0,2).join(' ').slice(0,260)}}
for(let i=0;i<N;i++){
  const m={office:pick(['VCKTN','vcktn','',str(),'VCKTNXX']),voyage:pick(['FX877',str()]),date:pick(['2026-12-05','2026-12-32','',str(),'2026-02-30']),reference:pick(['M1',str()]),loading:pick(['USMIA',str()]),unloading:pick(['VCKTN',str()])};
  const nh=Math.floor(rnd()*6);const hs=[];
  for(let k=0;k<nh;k++){const h={bol_reference:pick(['H'+k,'H'+k,'H'+k,str()]),line_number:pick([k+1,k+1,undefined,numv()]),consignee:pick(['A'+k,str()]),consignee_code:pick(['',str()]),exporter:pick(['EXP',str()]),departure:pick(['USMIA',str()]),package_code:pick(['BX','CT',str()]),packages:pick([1,4,numv()]),gross_kg:pick([5,90,numv()]),marks:str(),description:pick(['GOODS',str()]),freight:numv(),freight_currency:pick(['USD','XCD',str()]),freight_terms:pick(['PP','CC',str()]),location_code:pick(['KTNCPA',str()])};
    if(rnd()<0.2)h.vehicle={chassis:pick(['JF1',str()]),engine:pick(['E1',str()]),cc:numv(),odometer:numv(),make:pick(['HONDA',str()]),model:str(),year:numv(),color:str(),condition:str()};hs.push(h)}
  let r;try{r=MB.buildDegroupage(m,hs)}catch(e){fails.push(['builder threw',String(e).slice(0,100)]);continue}
  if(r.error){errN++;if(r.xml)fails.push(['error but xml returned',i]);if(!Array.isArray(r.error)||!r.error.length)fails.push(['empty error',i]);continue}
  okN++;const v=valid(r.xml);if(v!==true){fails.push(['ok but schema-INVALID',v,JSON.stringify(m).slice(0,80)]);continue}
  const p=MX.parse(r.xml);if(!p.ok||p.houses.length!==hs.length)fails.push(['built file does not re-import',p.error||p.houses.length+' vs '+hs.length])}
// importer: truncations/corruptions never throw and never import short
for(const f of ['manifest-degroupage','manifest-full-cargo']){const x=fs.readFileSync(R+'tests/fixtures/'+f+'.xml','utf8');const full=MX.parse(x).houses.length;
  for(let i=0;i<N;i++){let y=x;const t=rnd();
    if(t<0.5)y=x.slice(0,Math.floor(rnd()*(x.length-1)));
    else if(t<0.75){const a=Math.floor(rnd()*x.length);y=x.slice(0,a)+pick(['','<','>','&','\u0000','</Bol_segment>','<Bol_segment>'])+x.slice(a+Math.floor(rnd()*30))}
    else y=x+pick(['','\n','<!-- x -->','garbage']);
    let p;try{p=MX.parse(y)}catch(e){fails.push([f+' importer threw',String(e).slice(0,80)]);continue}
    cnt[f]=cnt[f]||{refused:0,accepted:0};
    if(p&&p.ok){cnt[f].accepted++;if(t<0.5&&y!==x&&p.houses.length<full)fails.push([f+': cut file imported SHORT',p.houses.length+'/'+full,y.length])}else cnt[f].refused++}}
console.log(`builder: ${N} random cases, ${okN} built (all schema-valid and re-importable), ${errN} refused with a reason`);console.log('importer:',JSON.stringify(cnt));
console.log(fails.length?'FAILURES: '+fails.length+'\n'+fails.slice(0,10).map(x=>' '+JSON.stringify(x)).join('\n'):'ALL INVARIANTS HELD');process.exit(fails.length?1:0)
