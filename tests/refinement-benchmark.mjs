import {chromium} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const label=process.env.AUDIT_LABEL||'after',root=resolve(process.env.AUDIT_ROOT||'.');
const {createApp}=await import(pathToFileURL(resolve(root,'server/index.mjs')));
const {server,db}=await createApp({database:':memory:',controlCenter:true});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port,dir='test-results/unslop/'+label;
await mkdir(dir,{recursive:true});
const motion=process.env.AUDIT_MOTION==='normal'?'no-preference':'reduce',routes=process.env.AUDIT_SMOKE==='1'?['/admin']:process.env.AUDIT_HOME_ONLY==='1'?['/']:process.env.AUDIT_CONTROL_ONLY==='1'?['/admin','/dashboard']:['/admin','/dashboard','/','/occasions'],widths=process.env.AUDIT_SMOKE==='1'?[390]:[1440,390],caches=process.env.AUDIT_SMOKE==='1'?[false]:[false,true];const browser=await chromium.launch({channel:'chrome',...(motion==='no-preference'?{args:['--enable-unsafe-swiftshader']}:{})}),results=[];
try{
 const auth=await browser.newContext();const registered=await auth.request.post(base+'/api/auth/register',{data:{email:'benchmark@example.test',password:'synthetic-benchmark-password'}});const user=(await registered.json()).user;db.prepare("UPDATE users SET role='admin' WHERE id=?").run(user.id);const storageState=await auth.storageState();await auth.close();
 for(const width of widths)for(const route of routes)for(const warm of caches)for(let sample=0;sample<3;sample++){
  const context=await browser.newContext({viewport:{width,height:900},reducedMotion:motion,storageState});
  const p=await context.newPage(),cdp=await context.newCDPSession(p);
  await cdp.send('Network.enable');await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,downloadThroughput:1.6*1024*1024/8,uploadThroughput:.75*1024*1024/8});
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});await cdp.send('Network.setCacheDisabled',{cacheDisabled:!warm});
  await p.addInitScript(()=>{window.audit={lcp:null,cls:0,longTasks:[]};new PerformanceObserver(l=>{for(const e of l.getEntries())window.audit.lcp=e.startTime;}).observe({type:'largest-contentful-paint',buffered:true});new PerformanceObserver(l=>{for(const e of l.getEntries())if(!e.hadRecentInput)window.audit.cls+=e.value;}).observe({type:'layout-shift',buffered:true});new PerformanceObserver(l=>{for(const e of l.getEntries())window.audit.longTasks.push({start:e.startTime,duration:e.duration});}).observe({type:'longtask',buffered:true});});
  if(warm){await p.goto(base+route);await p.waitForTimeout(2200);}
  await p.goto(base+route);if(route==='/admin'||route==='/dashboard')await p.locator('.cc-stats').waitFor();
  await p.waitForTimeout(3500);
  const metrics=await p.evaluate(()=>({...window.audit,renderer:document.querySelector('.glass-stage')?.dataset.renderer,resources:performance.getEntriesByType('resource').map(r=>({name:new URL(r.name).pathname,initiator:r.initiatorType,bytes:r.encodedBodySize,transfer:r.transferSize,duration:r.duration})),navigation:performance.getEntriesByType('navigation')[0].toJSON()}));
  results.push({route,width,warm,sample,...metrics});console.log(label,route,width,warm?'warm':'cold',sample,metrics.lcp,metrics.cls);
  await context.close();
 }
}finally{await browser.close();await new Promise(r=>{server.close(r);server.closeAllConnections();});await writeFile(dir+'/benchmark.json',JSON.stringify({label,motion,chrome:browser.version(),node:process.version,network:'Slow 4G: 150ms, 1.6Mbps down/.75Mbps up',cpu:4,samples:3,results},null,2));}
