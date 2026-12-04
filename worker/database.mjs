export function remoteDatabase(db) {
  const bind=(sql,args)=>db.prepare(sql).bind(...args.map(value=>value instanceof Uint8Array?[...value]:value));
  return {
    // This legacy adapter has no atomic owner/RBAC/MFA commands. Never treat
    // an enrolled administrative account as a password-only legacy owner.
    administrativeUser:async(user)=>{
      const table=await bind("SELECT name FROM sqlite_master WHERE type='table' AND name='admin_identities'",[]).first();
      if(table&&await bind('SELECT 1 AS enrolled FROM admin_identities WHERE user_id=?',[user.id]).first())return null;
      const hasOwner=table&&await bind("SELECT 1 AS present FROM admin_identities WHERE kind='owner'",[]).first();
      return {...user,principal:user.role==='admin'&&!hasOwner?'legacy-owner':'customer',permissions:[]};
    },
    adminEnrolled:async id=>{
      const table=await bind("SELECT name FROM sqlite_master WHERE type='table' AND name='admin_identities'",[]).first();
      return !!(table&&await bind('SELECT 1 AS enrolled FROM admin_identities WHERE user_id=?',[id]).first());
    },
    readMany:async statements=>(await db.batch(statements.map(([sql,...args])=>bind(sql,args)))).map(r=>r.results||[]),
    one:(sql,...args)=>bind(sql,args).first(),
    all:async(sql,...args)=>(await bind(sql,args).all()).results,
    run:async(sql,...args)=>{const result=await bind(sql,args).run();return {...result,changes:result.meta.changes}},
    batch:async statements=>(await db.batch(statements.map(([sql,...args])=>bind(sql,args)))).map(result=>({...result,changes:result.meta.changes}))
  };
}

