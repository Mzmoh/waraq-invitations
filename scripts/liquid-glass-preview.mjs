// Explicit disposable loopback preview; dev assets never enter production build.
import http from'node:http';import{readFile}from'node:fs/promises';import{resolve,sep,extname}from'node:path';
import{createApp}from'../server/index.mjs';import{bootstrapOwner}from'../server/owner-bootstrap.mjs';
if(!process.argv.includes('--demo')||process.env.NODE_ENV==='production')throw Error('Local --demo only');
delete process.env.ADMIN_EMAIL;delete process.env.ADMIN_PASSWORD;
const{server:app,db}=await createApp({database:':memory:',controlCenter:true,mail:{},shareOrigin:'https://invite.waraq.example.test'});
await bootstrapOwner(db,{username:'glass.review',email:'glass-owner@example.test',password:'Synthetic-Glass!Review-2026'});await new Promise(r=>app.listen(0,'127.0.0.1',r));
const root=resolve('dev/liquid-glass'),types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.txt':'text/plain'},server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost');if(url.pathname.startsWith('/dev/liquid-glass')){
  const relative=url.pathname==='/dev/liquid-glass-lab'?'index.html':url.pathname.replace(/^\/dev\/liquid-glass\//,''),file=resolve(root,relative);if(!file.startsWith(root+sep)){res.writeHead(404);return res.end();}
  try{const bytes=await readFile(file);res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream','Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'"});res.end(bytes);}catch{res.writeHead(404);res.end();}return;
 }
 const upstream=http.request({hostname:'127.0.0.1',port:app.address().port,path:req.url,method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});upstream.on('error',()=>{res.writeHead(502);res.end();});req.pipe(upstream);
});
const port=Number(process.env.GLASS_PREVIEW_PORT||4344);await new Promise(r=>server.listen(port,'127.0.0.1',r));console.log('WARAQ Liquid Glass local preview http://127.0.0.1:'+port);
const call=async(path,body,cookie='')=>{const r=await fetch('http://127.0.0.1:'+port+'/api'+path,{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw Error('Synthetic fixture failed: '+r.status);return{body:await r.json(),cookie:r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')};};
const customer=await call('/auth/register',{email:'glass-customer@example.test',password:'Synthetic-Glass!Customer-2026'}),owner=await call('/administration/login',{username:'glass.review',password:'Synthetic-Glass!Review-2026'});
for(const[index,title]of['ليلى وعمر — زفاف','تخرج مريم','أمسية رمضانية','دعوة عائلية','أهلًا نور','احتفال التخرج'].entries()){const inv=(await call('/invitations',{templateId:'royal-navy-wax-seal',data:{title,startAt:'2035-10-21T15:34:37Z',place:'مكان صناعي للاختبار'}},customer.cookie)).body.invitation;const request=(await call('/control/requests',{invitationId:inv.id,days:7,note:'طلب صناعي لمراجعة شكل واجهة العمل',termsAccepted:true},customer.cookie)).body;if(index===0)await call('/control/admin/requests/'+request.id+'/approve',{version:1,reviewed:true},owner.cookie);}
for(const signal of['SIGTERM','SIGINT'])process.on(signal,()=>{server.close();app.close();});
