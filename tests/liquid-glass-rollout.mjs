import {chromium,firefox,webkit} from 'playwright';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createApp} from '../server/index.mjs';
import {bootstrapOwner} from '../server/owner-bootstrap.mjs';
import {ownerFixture} from './helpers/administration-scenario.mjs';
import {templates} from '../public/templates/index.js';
const {AxeBuilder}=createRequire(import.meta.url)('../.local/qa-tools/node_modules/@axe-core/playwright');
const dir='test-results/liquid-glass/rollout';await mkdir(dir,{recursive:true});
const {server,db}=await createApp({database:':memory:',controlCenter:true,shareOrigin:'https://isolated.example.test'});await bootstrapOwner(db,ownerFixture);await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port,results=[],audits=[],errors=[];
const browser=await chromium.launch({channel:'chrome'});
try {
 const owner=await browser.newContext({reducedMotion:'reduce'}),customer=await browser.newContext({reducedMotion:'reduce'});
 assert.equal((await owner.request.post(base+'/api/administration/login',{data:ownerFixture})).status(),200);
 assert.equal((await customer.request.post(base+'/api/auth/register',{data:{email:'rollout@example.test',password:'Synthetic-Rollout!Passphrase'}})).status(),200);
 const invitation=(await(await customer.request.post(base+'/api/invitations',{data:{templateId:'royal-navy-wax-seal',data:{title:'دعوة اختبار محلية',startAt:'2035-01-01T12:00:00Z'}}})).json()).invitation;
 assert.equal((await customer.request.post(base+'/api/control/requests',{data:{invitationId:invitation.id,days:7,termsAccepted:true}})).status(),200);
 const page=await owner.newPage(),cp=await customer.newPage();for(const p of[page,cp])p.on('pageerror',e=>errors.push(e.message));
 const ownerRoutes=['overview','accounts','invitations','requests','templates','notifications','settings','audit','leases','staff','security'].map(v=>'/admin?view='+v);
 const customerRoutes=['overview','invitations','requests','notifications'].map(v=>'/dashboard?view='+v).concat('/dashboard/invitations/'+invitation.id);
 async function inspect(p,route,width,theme,audit=false){await p.setViewportSize({width,height:950});await p.goto(base+'/');await p.evaluate(theme=>localStorage.setItem('waraq-appearance',theme),theme);await p.goto(base+route);await p.waitForFunction(()=>window.waraqGlass);await p.locator('[aria-busy=true]').waitFor({state:'hidden'});await p.evaluate(()=>document.fonts.ready);await p.waitForTimeout(120);assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`${route} ${width} ${theme}`);const label=route.replace(/[^a-z0-9]+/gi,'-');if(audit){const a=await new AxeBuilder({page:p}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();audits.push({route,width,theme,violations:a.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))}))});assert.deepEqual(a.violations.map(v=>v.id),[],route);await p.screenshot({path:`${dir}/${label}-${width}-${theme}.png`,fullPage:true});}results.push({route,width,theme,status:'PASS'});}
 for(const width of[1440,390])for(const theme of['light','dark']){for(const route of ownerRoutes)await inspect(page,route,width,theme,['settings','staff','security','templates'].some(v=>route.endsWith('='+v)));for(const route of customerRoutes)await inspect(cp,route,width,theme,route.includes('/invitations/'));}
 // Every actual template detail, including its original invitation artwork, not a synthetic component gallery.
 await page.setViewportSize({width:390,height:950});
 for(const [i,t] of templates.entries()){await page.goto(base+'/templates/'+t.id);await page.locator('.inv-art').first().waitFor();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),t.id);await page.locator('[data-open]').last().click();await page.locator('.inv-body').waitFor();await page.locator('.inv-body').scrollIntoViewIfNeeded();if(i%10===0)await page.locator('.preview-device').screenshot({path:`${dir}/opened-${t.category}.png`});results.push({template:t.id,status:'PASS',opened:true});}
 for(const route of['/occasions',...new Set(templates.map(t=>'/occasions/'+t.category)),'/auth','/auth?mode=register','/not-a-real-page'])await inspect(page,route,390,'light',route==='/occasions');
 await owner.close();await customer.close();
 for(const [name,type]of[['Firefox',firefox],['WebKit',webkit]]){const b=await type.launch();try{const c=await b.newContext({viewport:{width:390,height:950},reducedMotion:'reduce'}),p=await c.newPage();p.on('pageerror',e=>errors.push(e.message));for(const route of['/','/occasions','/create/royal-navy-wax-seal','/auth','/admin/login']){await p.goto(base+route);await p.waitForFunction(()=>window.waraqGlass);assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+route);await p.screenshot({path:`${dir}/${name}-${route.replace(/[^a-z]+/gi,'-')||'home'}.png`});results.push({browser:name,route,status:'PASS',inspect:await p.evaluate(()=>window.waraqGlass.inspect())});}await c.close();}finally{await b.close();}}
 assert.deepEqual(errors,[]);console.log(`PASS ${results.length} route/template/browser checks; ${audits.length} accessibility scans`);
}catch(e){results.push({status:'FAIL',message:e.message});console.error(e);process.exitCode=1;}
finally{await browser.close();await new Promise(r=>{server.close(r);server.closeAllConnections();});await writeFile(dir+'/results.json',JSON.stringify({results,audits,errors,physicalDevices:false},null,2));}
