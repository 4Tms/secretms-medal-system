import {readFile, writeFile, rename} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const target=path.resolve(process.argv[2] || 'rankings-data.js');
const source='https://secretms.com/rankings/medal';
let payload;
for(let attempt=0;attempt<3;attempt++){
  try{
    if(process.platform==='win32'){
      // Windows builds the upstream certificate chain through its system trust
      // store (including intermediate retrieval), without disabling TLS checks.
      const command="$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$r=Invoke-WebRequest -UseBasicParsing -Uri 'https://secretms.com/rankings/medal' -MaximumRedirection 0 -TimeoutSec 30 -Headers @{Accept='application/json'};[Console]::Write($r.Content)";
      const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{timeout:35000,maxBuffer:8_000_000,encoding:'utf8',windowsHide:true});
      payload=JSON.parse(stdout);break;
    }
    const response=await fetch(source,{
      headers:{'User-Agent':'MedalSys/1.1.1 (public medal rankings refresh)','Accept':'application/json'},
      signal:AbortSignal.timeout(30000),redirect:'error'
    });
    if(!response.ok)throw new Error(`Upstream HTTP ${response.status}`);
    const text=await response.text();
    if(Buffer.byteLength(text)>8_000_000)throw new Error('Ranking response exceeds limit');
    payload=JSON.parse(text);break;
  }catch(error){if(attempt===2)throw error;await new Promise(resolve=>setTimeout(resolve,2000*(attempt+1)));}
}
if(!Array.isArray(payload.data)||!payload.data.length)throw new Error('Empty or invalid ranking data; retaining existing file');
const seen=new Set();
const rows=payload.data.map(row=>{
  if(!Array.isArray(row)||row.length!==4||typeof row[0]!=='string'||!row[0].trim()||typeof row[1]!=='string'||
     !/^\d+$/.test(String(row[2]))||!/^\d+$/.test(String(row[3])))throw new Error('Unexpected ranking row; retaining existing file');
  if(seen.has(row[0]))throw new Error('Duplicate character; retaining existing file');
  seen.add(row[0]);
  return [row[0],row[1],Number(row[2]),String(Number(row[3]))];
});
// Upstream order is immaterial: keep tied rankings stable between refreshes.
rows.sort((a,b)=>Number(b[3])-Number(a[3])||(a[0]<b[0]?-1:a[0]>b[0]?1:0));
const original=await readFile(target,'utf8');
const match=original.match(/^window\.MEDAL_RANKINGS\s*=\s*([\s\S]*);\s*$/);
if(!match)throw new Error('Unrecognized snapshot format');
const previous=JSON.parse(match[1]);
const normalized=previous.rows.map(r=>[r[0],r[1],Number(r[2]),String(Number(r[3]))]);
normalized.sort((a,b)=>Number(b[3])-Number(a[3])||(a[0]<b[0]?-1:a[0]>b[0]?1:0));
const changed=JSON.stringify(rows)!==JSON.stringify(normalized);
if(changed){
  const content='window.MEDAL_RANKINGS='+JSON.stringify({source:'https://secretms.com/medal-rankings',updatedAt:new Date().toISOString(),rows}).replaceAll('<','\\u003c')+';\n';
  await writeFile(target+'.tmp',content);await rename(target+'.tmp',target);
  const htmlPath=path.join(path.dirname(target),'rankings.html');
  const html=await readFile(htmlPath,'utf8');
  const version=createHash('sha256').update(content).digest('hex').slice(0,12);
  await writeFile(htmlPath,html.replace(/src="rankings-data\.js(?:\?[^"\s]*)?"/,`src="rankings-data.js?v=${version}"`));
}
if(process.env.GITHUB_OUTPUT)await writeFile(process.env.GITHUB_OUTPUT,`changed=${changed}\n`,{flag:'a'});
console.log(changed?`Updated ${rows.length} ranking records`:`No change: ${rows.length} ranking records`);
