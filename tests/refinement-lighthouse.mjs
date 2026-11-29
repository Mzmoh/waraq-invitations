import {chromium} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import net from 'node:net';
const {default:lighthouse}=await import('../.local/qa-tools/node_modules/lighthouse/core/index.js');
const label=process.env.AUDIT_LABEL||'after',root=resolve(process.env.AUDIT_ROOT||'.'),dir='test-results/unslop/'+label;
const {createApp}=await import(pathToFileURL(resolve(root,'server/index.mjs')));
const {server,db}=await createApp({database:':memory:',controlCenter:true});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
const browser=await chromium.launch({channel:'chrome',args:['--remote-debugging-port='+port]}),context=await browser.newContext(),results=[];
await mkdir(dir,{recursive:true});
try{
 const r=await context.request.post(base+'/api/auth/register',{data:{email:'lighthouse@example.test',password:'synthetic-lighthouse-password'}});db.prepare("UPDATE users SET role='admin' WHERE id=?").run((await r.json()).user.id);
 const cookie=(await context.cookies()).map(c=>c.name+'='+c.value).join('; ');
 for(const width of [1440,390])for(let sample=0;sample<3;sample++)for(const warm of [false,true]){
  const {lhr}=await lighthouse(base+'/admin',{port,output:'json',logLevel:'error',onlyCategories:['performance'],disableStorageReset:warm,extraHeaders:{Cookie:cookie},formFactor:width===390?'mobile':'desktop',screenEmulation:{mobile:width===390,width,height:900,deviceScaleFactor:1,disabled:false},throttlingMethod:'devtools',throttling:{rttMs:150,throughputKbps:1638.4,downloadThroughputKbps:1638.4,uploadThroughputKbps:768,cpuSlowdownMultiplier:4}});
  if(lhr.runtimeError)throw Error(lhr.runtimeError.message);if(lhr.configSettings.extraHeaders)lhr.configSettings.extraHeaders={Cookie:'[REDACTED ephemeral synthetic session]'};
  const metrics=Object.fromEntries(['largest-contentful-paint','cumulative-layout-shift','total-blocking-time','first-contentful-paint','speed-index'].map(k=>[k,lhr.audits[k].numericValue]));
  results.push({width,sample,warm,metrics,warnings:lhr.runWarnings});await writeFile(`${dir}/lighthouse-${width}-${sample}-${warm?'warm':'cold'}.json`,JSON.stringify(lhr,null,2));console.log(label,width,sample,warm?'warm':'cold',JSON.stringify(metrics));
 }
}finally{await context.close();await browser.close();await new Promise(r=>{server.close(r);server.closeAllConnections();});await writeFile(dir+'/lighthouse-summary.json',JSON.stringify({version:'13.6.0',node:process.version,results},null,2));}
