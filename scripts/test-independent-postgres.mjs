// Optional local QA tools only; no hosted connection or production credentials.
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {mkdir,mkdtemp,cp,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import net from 'node:net';
import postgres from 'pg';
// PostgreSQL's Windows restricted-token launcher requires an ASCII binary path.
const temporary=await mkdtemp(resolve(tmpdir(),'waraq-pg-'));
await cp(resolve('.local/qa-tools/node_modules/@embedded-postgres/windows-x64/native'),resolve(temporary,'native'),{recursive:true});
const bin=resolve(temporary,'native/bin'),data=resolve(temporary,'data');
const clientBin=resolve(temporary,'client');
if(process.argv.includes('--rehearsal')){await mkdir(clientBin);for(const file of await readdir(resolve('.local/postgres-client')))if(/\.(exe|dll)$/i.test(file))await cp(resolve('.local/postgres-client',file),resolve(clientBin,file));}
await mkdir(data,{recursive:true});
const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p));});});
const run=(file,args,env=process.env)=>new Promise((resolve,reject)=>{const p=spawn(file,args,{env,stdio:'inherit',windowsHide:true});p.on('error',reject);p.on('exit',code=>code===0?resolve():reject(Error(file+' exited '+code)));});
let started=false;
try{
 await run(resolve(bin,'initdb.exe'),['-D',data,'-A','trust','-U','postgres','--no-locale','--encoding=UTF8']);
 await run(resolve(bin,'pg_ctl.exe'),['-D',data,'-l',resolve(data,'server.log'),'-w','start','-o',`-h 127.0.0.1 -p ${port}`]);started=true;
 const database='waraq_refinement_'+Date.now();
 const client=new postgres.Client({host:'127.0.0.1',port,user:'postgres',database:'postgres'});await client.connect();
 try{await client.query('CREATE DATABASE '+database);}finally{await client.end();}
 await run(process.execPath,process.argv.includes('--rehearsal')?['tests/postgres-rehearsal.mjs']:['--test','tests/trial/control-center.test.mjs'],{...process.env,WARAQ_PG_BIN:clientBin,WARAQ_TEST_POSTGRES:`postgres://postgres@127.0.0.1:${port}/${database}`});
}finally{if(started)await run(resolve(bin,'pg_ctl.exe'),['-D',data,'-w','stop','-m','fast']);}
