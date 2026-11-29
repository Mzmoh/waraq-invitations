import {chromium} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const label=process.env.AUDIT_LABEL||'after',root=resolve(process.env.AUDIT_ROOT||'.'),dir='test-results/unslop/'+label;
const {createApp}=await import(pathToFileURL(resolve(root,'server/index.mjs'))),{server}=await createApp({database:':memory:',controlCenter:true});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port,browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader']}),results=[];await mkdir(dir,{recursive:true});
try{
 for(const width of [1440,390]){
  const context=await browser.newContext({viewport:{width,height:900},deviceScaleFactor:1,reducedMotion:'no-preference'}),page=await context.newPage(),cdp=await context.newCDPSession(page);
  await cdp.send('Network.enable');await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,downloadThroughput:1.6*1024*1024/8,uploadThroughput:.75*1024*1024/8});await cdp.send('Emulation.setCPUThrottlingRate',{rate:4});
  await page.goto(base);await page.waitForFunction(()=>document.querySelector('.glass-stage')?.glassController);await page.locator('.brand-intro').waitFor({state:'detached'});await page.locator('.glass-stage').scrollIntoViewIfNeeded();
  for(let sample=0;sample<3;sample++){
   const result=await page.locator('.glass-stage').evaluate(async host=>{
    const controller=host.glassController;controller.replay();const initial=controller.inspect(),start=performance.now(),intervals=[];let last;
    await new Promise(resolve=>{function frame(time){if(last)intervals.push(time-last);last=time;if(performance.now()-start<3000)requestAnimationFrame(frame);else resolve();}requestAnimationFrame(frame);});
    const end=performance.now(),final=controller.inspect(),canvas=host.querySelector('canvas'),gl=canvas?.getContext('webgl2')||canvas?.getContext('webgl'),extension=gl?.getExtension('WEBGL_debug_renderer_info');
    return{elapsedMs:end-start,rafFps:1000/(intervals.reduce((a,b)=>a+b,0)/intervals.length),rafSamples:intervals.length,slowFrames:intervals.filter(x=>x>33.4).length,renderFps:final.renderer==='webgl'?(final.renders-initial.renders)*1000/(end-start):null,renderer:final.renderer,glRenderer:extension?gl.getParameter(extension.UNMASKED_RENDERER_WEBGL):null,scene:final};
   });results.push({width,sample,...result});console.log(label,width,sample,result.renderer,result.rafFps,result.renderFps);
  }await context.close();
 }
}finally{await browser.close();await new Promise(r=>{server.close(r);server.closeAllConnections();});await writeFile(dir+'/motion.json',JSON.stringify({label,chrome:browser.version(),cpu:4,network:'150ms,1.6/.75Mbps',results},null,2));}
