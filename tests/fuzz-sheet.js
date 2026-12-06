const XLSX=require('xlsx');const core=require('../netlify/functions/greenlane-core.js');
let seed=+process.argv[3]||7;const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296};const N=+process.argv[2]||2000;
const mk=(t)=>{const wb=XLSX.utils.book_new();const rows=[];for(let i=0;i<30;i++)rows.push(['item'+i,i,'__proto__','x'.repeat(i)]);XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),'S');return XLSX.write(wb,{type:'buffer',bookType:t})};
const seeds=[mk('xlsx'),mk('xls'),mk('csv'),Buffer.from('a,b\n1,2\n')];
const base=Object.getOwnPropertyNames(Object.prototype).length;let okN=0,ref=0,slow=0,max=0,bad=0;
for(let i=0;i<N;i++){let b=Buffer.from(seeds[i%seeds.length]);const k=1+Math.floor(rnd()*12);
 for(let j=0;j<k;j++){const m=rnd();const p=Math.floor(rnd()*b.length);if(m<.5)b[p]=Math.floor(rnd()*256);else if(m<.7)b=b.slice(0,Math.max(4,p));else if(m<.85)b=Buffer.concat([b.slice(0,p),b.slice(p,p+50),b.slice(p)]);else b.write(['__proto__','constructor','<!ENTITY'][Math.floor(rnd()*3)],Math.min(p,Math.max(0,b.length-12)))}
 const t=Date.now();try{const r=core.sheetChunks({data:b.toString('base64'),name:'f.xlsx'});if(!Array.isArray(r)){bad++;if(bad<4)console.log('NOTARRAY',typeof r)}okN++}catch(e){ref++;if(!e||typeof e.message!=='string'){bad++;if(bad<4)console.log('THROWN',typeof e,String(e).slice(0,120))}}
 const d=Date.now()-t;if(d>max)max=d;if(d>8000)slow++;
 if(Object.getOwnPropertyNames(Object.prototype).length!==base||({}).polluted!==undefined){bad++;console.log('POLLUTION at',i);break}}
console.log(`${N} mutated spreadsheets: ${okN} read, ${ref} refused cleanly, slowest ${max} ms, over 8 s: ${slow}, violations: ${bad}`,bad||slow?'FAILED':'ALL INVARIANTS HELD');
