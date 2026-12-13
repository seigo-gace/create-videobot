// Test-only SQL adapter for the existing HTTP/source integration fixtures.
export function createCleanupFixture(){
 const rows=new Map();
 const key=(owner,id)=>owner+':'+id;
 const result=xs=>({rowCount:xs.length,rows:xs});
 return {rows,query(sql,args=[]){
  const [owner,id,third,fourth]=args;
  if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)||sql.startsWith('SELECT pg_advisory_xact_lock'))return result([]);
  if(sql.startsWith('SELECT to_regclass')||!sql.includes('videobot_creator_dm_cleanup'))return null;
  const row=rows.get(key(owner,id));
  if(sql.startsWith('SELECT status FROM videobot_creator_dm_cleanup'))return result(row?[{status:row.status}]:[]);
  if(sql.startsWith('INSERT')&&sql.includes("'command','pending'")){
   if(row&&row.kind!=='command')return result([]);
   if(!row)rows.set(key(owner,id),{owner_user_id:owner,message_id:id,kind:'command',status:'pending',attempts:0});
   return result([{status:rows.get(key(owner,id)).status}]);
  }
  if(sql.startsWith('INSERT')&&sql.includes("$3,'pending'")){
   if(row&&(row.kind!==third||row.status==='current'))return result([]);
   if(!row)rows.set(key(owner,id),{owner_user_id:owner,message_id:id,kind:third,status:'pending',attempts:0});
   return result([{status:rows.get(key(owner,id)).status}]);
  }
  if(sql.startsWith('INSERT')&&sql.includes("'screen','pending'")){
   if(!row)rows.set(key(owner,id),{owner_user_id:owner,message_id:id,kind:'screen',status:'pending',attempts:0});
   return result([]);
  }
  if(sql.startsWith('UPDATE')&&sql.includes("status='pending'")&&sql.includes("kind='screen'")&&sql.includes('message_id<>')){
   for(const r of rows.values())if(r.owner_user_id===owner&&r.kind==='screen'&&r.status==='current'&&r.message_id!==id)r.status='pending';
   return result([]);
  }
  if(sql.startsWith('UPDATE')&&sql.includes("kind='aux'")&&sql.includes("status='current'")){
   for(const r of rows.values())if(r.owner_user_id===owner&&r.kind==='aux'&&r.status==='current'&&r.message_id!==id&&(!third||r.anchor_id!==third))r.status='pending';
   return result([]);
  }
  if(sql.startsWith('INSERT')&&sql.includes("'screen','current'")){
   if(row&&(!['screen','aux'].includes(row.kind)||!['current','pending'].includes(row.status)))return result([]);
   rows.set(key(owner,id),{owner_user_id:owner,message_id:id,kind:'screen',status:'current',attempts:0});
   return result([{message_id:id}]);
  }
  if(sql.startsWith('SELECT owner_user_id,message_id,kind,attempts')){
   return result([...rows.values()].filter(r=>r.status==='pending'&&(!owner||r.owner_user_id===owner)).slice(0,id));
  }
  if(sql.startsWith('UPDATE')&&sql.includes('SET status=$3')){
   if(row&&row.kind===fourth&&row.status==='pending'){row.status=third;row.attempts++;}
   return result([]);
  }
  throw Error('Unexpected cleanup fixture query: '+sql);
 }};
}
