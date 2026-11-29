import {chromium} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const label=process.env.AUDIT_LABEL||'after',root=resolve(process.env.AUDIT_ROOT||'.'),dir='test-results/unslop/'+label;
const {createApp}=await import(pathToFileURL(resolve(root,'server/index.mjs'))),{server}=await createApp({database:':memory:',controlCenter:true});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port,browser=await chromium.launch({channel:'chrome',args:['--enable-unsafe-swiftshader']}),results=[];let contextLoss;await mkdir(dir,{recursive:true});
try{
 if(process.env.AUDIT_CONTEXT_ONLY!=='1')for(const width of [1440,390]){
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
 // Video capture is separate from FPS sampling so its encoder cannot skew FPS.
 const proof=await browser.newContext({viewport:{width:390,height:900},recordVideo:{dir:dir+'/context-loss-video',size:{width:390,height:900}}}),p=await proof.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));
 try{
  await p.goto(base+'/motion.html');const stage=p.locator('.glass-stage');await p.waitForFunction(()=>document.querySelector('.glass-stage')?.glassController?.inspect().renderer==='webgl');await stage.evaluate(h=>h.glassController.seek(3));
  const actual=await stage.evaluate(h=>{const gl=h.querySelector('canvas').getContext('webgl2'),extension=gl.getExtension('WEBGL_lose_context');if(!extension)return false;extension.loseContext();return true;});assert.equal(actual,true,'actual WebGL loss extension required');
  await p.locator('.glass-stage[data-renderer=light]').waitFor();await p.locator('[data-glass-replay]').click();await p.locator('.glass-config summary').click();await p.locator('[name=title]').fill('دعوة تبقى واضحة بعد فقدان الزجاج');assert.equal(await p.locator('[data-glass-title]').textContent(),'دعوة تبقى واضحة بعد فقدان الزجاج');await stage.screenshot({path:dir+'/context-loss.png'});
  await p.goto(base+'/occasions');await p.locator('.occasion-tile').first().waitFor();assert.deepEqual(errors,[]);contextLoss={actualExtension:true,fallback:'light',titleEditable:true,replayUsable:true,catalogUsable:true,errors};console.log(label,'PASS real WEBGL_lose_context, readable CSS fallback and working navigation');
 }finally{const video=p.video();await proof.close();await video.saveAs(dir+'/context-loss.webm');}
}finally{await browser.close();await new Promise(r=>{server.close(r);server.closeAllConnections();});await writeFile(dir+(process.env.AUDIT_CONTEXT_ONLY==='1'?'/context-loss.json':'/motion.json'),JSON.stringify({label,chrome:browser.version(),cpu:4,network:'150ms,1.6/.75Mbps',results,contextLoss},null,2));}
