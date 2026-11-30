// Explicit, local, one-time setup. No public bootstrap endpoint or static password.
import {resolve,sep} from 'node:path';
import {openStore} from '../server/store.mjs';
import {bootstrapOwner} from '../server/owner-bootstrap.mjs';
import {templates} from '../public/templates/index.js';
const file=resolve(process.env.WARAQ_OWNER_DATABASE||''),local=resolve('.local');
if(!process.argv.includes('--local')||process.env.NODE_ENV==='production'||!file.startsWith(local+sep))throw Error('Explicit --local and a database file within .local are required');
const db=openStore(file,templates);
try{await bootstrapOwner(db,{username:process.env.WARAQ_OWNER_USERNAME,password:process.env.WARAQ_OWNER_PASSWORD,email:process.env.WARAQ_OWNER_EMAIL,previousPassword:process.env.WARAQ_OWNER_PREVIOUS_PASSWORD});console.log('Owner initialized once. Sign in through /admin/login.');}finally{db.close();}
