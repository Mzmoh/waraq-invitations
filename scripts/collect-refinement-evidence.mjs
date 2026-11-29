import assert from 'node:assert/strict';
import {readdir,readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const source='test-results/unslop',dest='docs/refinement',raw='.local/refinement-evidence';
const sanitize=value=>{if(Array.isArray(value))return value.map(sanitize);if(!value||typeof value!=='object')return value;return Object.fromEntries(Object.entries(value).map(([key,value])=>[key,/^(cookie|authorization|password|api.?key|service.?role.?key|access.?token)$/i.test(key)?'[REDACTED]':sanitize(value)]));};
for(const label of ['before','after','before-normal','after-normal','after-font']){
 await mkdir(raw+'/'+label,{recursive:true});
 for(const name of await readdir(source+'/'+label))if(name.endsWith('.json')){const data=sanitize(JSON.parse(await readFile(source+'/'+label+'/'+name,'utf8')));await writeFile(raw+'/'+label+'/'+name,JSON.stringify(data,null,2));}
 if(!['before','after'].includes(label))continue;
 await mkdir(dest+'/'+label,{recursive:true});
 for(const name of await readdir(source+'/'+label))if(name.endsWith('.png')||['admin-flow.webm','customer-flow.webm','context-loss.webm'].includes(name))await copyFile(source+'/'+label+'/'+name,dest+'/'+label+'/'+name);
 const browser=JSON.parse(await readFile(source+'/'+label+'/browser-results.json','utf8'));assert.deepEqual(browser.errors,[]);assert.equal(browser.a11y.length,6);assert.ok(browser.a11y.every(a=>a.violations.length===0));await writeFile(dest+'/'+label+'/browser-results.json',JSON.stringify(browser,null,2));
}
await copyFile(source+'/interactions/mobile-controls.webm',dest+'/after/mobile-controls.webm');
for(const name of ['mobile-navigation.png','pending-confirmation.png'])await copyFile(source+'/interactions/'+name,dest+'/after/'+name);
await writeFile(dest+'/interaction-results.json',await readFile(source+'/interactions/results.json'));
await writeFile(dest+'/dialog-motion.json',await readFile(source+'/interactions/dialog-motion.json'));
await mkdir(raw+'/experiments',{recursive:true});
for(const name of ['experiment-route-css.json','experiment-css-preload-only.json','experiment-module-preload-before-font.json'])await copyFile(source+'/'+name,raw+'/experiments/'+name);
const log=await readFile(source+'/logs/verified-independent-postgres.log','utf8');
const proof=prefix=>{const line=log.split(/\r?\n/).find(l=>l.includes(prefix));assert.ok(line,'Missing live PostgreSQL proof');return JSON.parse(line.slice(line.indexOf(prefix)+prefix.length).trim());};
const connections=proof('WARAQ_CONNECTION_PROOF '),approval=proof('WARAQ_APPROVAL_PROOF ');assert.equal(connections.independentConnections,4);assert.deepEqual(approval.statuses,[200,409,409,409]);assert.equal(approval.leases,1);assert.equal(approval.audit,1);assert.equal(approval.notifications,1);
await writeFile(dest+'/independent-postgres.json',JSON.stringify({version:'18.3',...connections,...approval},null,2));
await copyFile(source+'/postgres-plans.json',dest+'/postgres-plans.json');
for(const label of ['before','after']){const data=JSON.parse(await readFile(source+'/dialog-'+label+'/result.json','utf8'));if(label==='after'){assert.equal(data.topShift,0);assert.deepEqual(data.axeViolations,[]);}await writeFile(dest+'/'+label+'/dialog-stability.json',JSON.stringify(data,null,2));await copyFile(source+'/dialog-'+label+'/preview.png',dest+'/'+label+'/dialog-stability.png');await copyFile(source+'/dialog-'+label+'/dialog.webm',dest+'/'+label+'/dialog-stability.webm');}
await copyFile(source+'/after-modal-check/benchmark.json',dest+'/modal-load-check.json');
await copyFile('test-results/cinematic-kit/desktop.webm',dest+'/after/public-motion.webm');await copyFile('test-results/cinematic-kit/mobile.webm',dest+'/after/public-mobile.webm');
const before=(await import(pathToFileURL(resolve('.local/unslop-baseline/public/templates/index.js')))).templates,after=(await import(pathToFileURL(resolve('public/templates/index.js')))).templates;
assert.equal(after.length,80);assert.deepEqual(JSON.parse(JSON.stringify(after)),JSON.parse(JSON.stringify(before)));
await writeFile(dest+'/templates-preserved.json',JSON.stringify({count:80,definitionsUnchanged:true,ids:after.map(t=>t.id)},null,2));
await writeFile(dest+'/test-results.json',await readFile(source+'/logs/summary.json'));
const pages=[['overview','نظرة عامة'],['accounts','الحسابات'],['invitations','الدعوات'],['requests','طلبات النشر'],['templates','التصاميم والإصدارات'],['settings','الإعدادات'],['audit','سجل النشاط'],['notifications','الإشعارات']];
const lines=['# أدلة المتصفح الفعلية','', 'صور Chrome ببيانات اختبار وقواعد معزولة. 1440×1000 و390×1000، RTL. الصور تنتظر اكتمال خطوط الويب وحركات CC القصيرة؛ الفيديوهات تحتفظ بالحركة الحقيقية. لا فيديوهات أو صور مرجعية من الحزمة ضمن هذه الأدلة.','', '| الصفحة | Desktop قبل | Desktop بعد | Mobile قبل | Mobile بعد |','|---|---|---|---|---|'];
for(const[key,name]of pages)lines.push(`| ${name} | [قبل](before/admin-${key}-1440.png) | [بعد](after/admin-${key}-1440.png) | [قبل](before/admin-${key}-390.png) | [بعد](after/admin-${key}-390.png) |`);
for(const[key,name]of [['customer','لوحة العميل'],['home','الرئيسية'],['catalog','الكتالوج'],['editor','المحرر']])lines.push(`| ${name} | [قبل](before/${key}-1440.png) | [بعد](after/${key}-1440.png) | [قبل](before/${key}-390.png) | [بعد](after/${key}-390.png) |`);
lines.push('','[المعاينة الخاصة قبل](before/customer-private.png) · [بعد](after/customer-private.png) · [مراجعة الطلب قبل](before/request-review.png) · [بعد](after/request-review.png) · [نسخة قالب قبل](before/template-preview.png) · [بعد](after/template-preview.png).','', '[قائمة الموبايل كاملة](after/mobile-navigation.png) · [انتظار تأكيد الموافقة](after/pending-confirmation.png).','', '## الفيديوهات','', '- [رحلة المدير قبل](before/admin-flow.webm) و[بعد](after/admin-flow.webm).','- [رحلة العميل والصفحات العامة قبل](before/customer-flow.webm) و[بعد](after/customer-flow.webm).','- [التفاعل على الموبايل](after/mobile-controls.webm): القائمة، خطأ 503 والرجوع، الموافقة بعد الخادم، Escape وReduced Motion.','- [فقدان WebGL الحقيقي قبل](before/context-loss.webm) و[بعد](after/context-loss.webm)، مع [صورة fallback](after/context-loss.png).','', '[نتائج axe والرحلة](after/browser-results.json) · [التزامن المستقل](independent-postgres.json) · [الحفاظ على القوالب](templates-preserved.json) · [القياسات](MEASUREMENTS_AR.md).','');
await writeFile(dest+'/EVIDENCE_AR.md',lines.join('\n'));
await writeFile(dest+'/EVIDENCE_AR.md','\n[ثبات الحوار قبل](before/dialog-stability.webm) و[بعد](after/dialog-stability.webm): تجربة تأخير رد حقيقي دون تعديل بياناته؛ انتقال أعلى الحوار من 311.719px إلى 0px. [القياس الهندسي](after/dialog-stability.json).\n\n[المشهد العام والدخولية والتمرير](after/public-motion.webm) · [انتقال القالب والرجوع على الموبايل](after/public-mobile.webm).\n',{flag:'a'});
const manifest=[];async function visit(dir){for(const entry of await readdir(dir,{withFileTypes:true})){const path=dir+'/'+entry.name;if(entry.isDirectory())await visit(path);else if(entry.name!=='manifest.json'){const bytes=await readFile(path);manifest.push({path:path.slice(dest.length+1),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}}}await visit(dest);await writeFile(dest+'/manifest.json',JSON.stringify(manifest,null,2));console.log('Collected actual media and sanitized measurements; template and PostgreSQL proofs verified');
