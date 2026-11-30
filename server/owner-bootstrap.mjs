import {randomUUID} from 'node:crypto';
import {hashPassword,passwordMatches} from './auth.mjs';
import {cleanUsername,strongPassword} from './administration-policy.mjs';
import {transaction} from './store.mjs';
export async function bootstrapOwner(db,{username,password,email,previousPassword}){
 username=cleanUsername(username);strongPassword(password);
 if(typeof email!=='string'||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw Error('A valid owner contact email is required');email=email.toLowerCase();
 const existing=db.prepare('SELECT * FROM users WHERE email=?').get(email);
 if(existing&&(existing.role!=='admin'||!previousPassword||!await passwordMatches(previousPassword,existing.password)))throw Error('Existing accounts require verified legacy admin credentials; creator accounts cannot be converted');
 const hash=await hashPassword(password);
 return transaction(db,()=>{
  if(db.prepare("SELECT 1 FROM admin_identities WHERE kind='owner'").get())throw Error('Owner already initialized');
  const fresh=db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if((fresh?.password)!==(existing?.password))throw Error('Account changed during bootstrap');
  const id=existing?.id||randomUUID();if(!existing)db.prepare("INSERT INTO users(id,email,password,role) VALUES(?,?,?,'admin')").run(id,email,hash);else db.prepare('UPDATE users SET password=? WHERE id=?').run(hash,id);
  db.prepare("INSERT INTO admin_identities(user_id,username,kind,name,status,created_at) VALUES(?,?,'owner','مالك المنصة','active',?)").run(id,username,Date.now());
  db.prepare('DELETE FROM sessions WHERE userId=?').run(id);db.prepare('DELETE FROM account_tokens WHERE userId=?').run(id);return {id,username};
 });
}
