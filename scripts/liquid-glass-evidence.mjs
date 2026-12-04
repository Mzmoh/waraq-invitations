import{mkdir,readFile,writeFile,copyFile,stat}from'node:fs/promises';import{createHash}from'node:crypto';
const dir='docs/liquid-glass/evidence';await mkdir(dir,{recursive:true});
const files=[
 ...['home','editor','requests'].flatMap(name=>['before','after'].map(phase=>[`test-results/liquid-glass/${phase}/${name}-${name==='requests'?390:1440}-light-ar.png`,`${phase}-${name}.png`])),
 ['test-results/liquid-glass/after/editor-390-dark-ar.png','dark-editor-mobile.png'],
 ['test-results/liquid-glass/interaction/pressed-native-slider.png','pressed-native-slider.png'],
 ['test-results/liquid-glass/rollout/-admin-view-settings-390-light.png','settings-mobile.png'],
 ['test-results/liquid-glass/interaction/frame-2.2.png','webgl-readable-frame.png'],
 ['test-results/liquid-glass/interaction/native-motion.webm','native-motion.webm'],
 ...['mobile.webm','desktop.webm'].map(n=>['test-results/cinematic-kit/'+n,n]),
 ['test-results/liquid-glass/engines/engine-comparison.webm','engine-comparison.webm'],
 ['test-results/liquid-glass/engines/Chrome-comparison.png','engine-comparison.png'],
 ['test-results/unslop/liquid-v2-context/context-loss.webm','context-loss.webm'],
 ['test-results/unslop/liquid-v2-context/context-loss.json','context-loss.json'],
 ['test-results/liquid-glass/after/results.json','browser-results.json'],
 ['test-results/liquid-glass/rollout/results.json','rollout-results.json'],
 ['test-results/liquid-glass/engines/results.json','engine-results.json'],
 ['test-results/liquid-glass/interaction/results.json','interaction-results.json'],
 ['test-results/production-readiness/browser/results.json','business-results.json'],
];const manifest=[];
for(const[source,name]of files){const size=(await stat(source)).size;if(size>10*1024*1024)throw Error('Unexpected large evidence: '+source);await copyFile(source,dir+'/'+name);manifest.push({source,file:name,bytes:size,sha256:createHash('sha256').update(await readFile(source)).digest('hex')});}
await writeFile(dir+'/manifest.json',JSON.stringify({generated:new Date().toISOString(),fixture:'isolated synthetic data; no production access',files:manifest},null,2));console.log(`Saved ${manifest.length} actual evidence files`);
