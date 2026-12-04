const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
test('local PostgreSQL AI triage: real migrations, restricted grants, approval and failure isolation',{
  skip:process.env.SRCA_LOCAL_DB_TEST!=='1',
},async t=>{
 const {Client,Pool}=require('pg');
 const config={host:'/tmp',port:5431,user:process.env.USER,connectionTimeoutMillis:3000};
 const name='srca_ai_test_'+process.pid;const role='srca_ai_role_'+process.pid;
 const admin=new Client({...config,database:'postgres'});await admin.connect();
 let pool,setup,madeDb=false,madeRole=false;
 try{
  await admin.query('CREATE DATABASE '+name);madeDb=true;
  await admin.query('CREATE ROLE '+role+' NOLOGIN');madeRole=true;
  setup=new Client({...config,database:name});await setup.connect();
  const sql=file=>fs.readFileSync(path.join(__dirname,'../database',file),'utf8');
  await setup.query(sql('schema.sql').split('-- Non-login group role.')[0]+'\nCOMMIT;');
  for(const file of ['site-integration.sql','admin-visits.sql','admin-crm.sql','ai-triage.sql','seed.sql']) await setup.query(sql(file).replaceAll('TO srca_app_role','TO '+role));
  await setup.query(sql('ai-triage.sql').replaceAll('TO srca_app_role','TO '+role));
  await setup.query('GRANT USAGE ON SCHEMA public TO '+role);
  // The normal base application grants include these reads/inserts; retain them
  // here because this fixture intentionally skips the base shared-role section.
  await setup.query('GRANT SELECT ON public.inquiry,public.inquiry_pillar,public.inquiry_support,public.crm_record TO '+role);
  await setup.query('GRANT INSERT ON public.inquiry_pillar TO '+role);
  await setup.query('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO '+role);
  await setup.query(`BEGIN;
   INSERT INTO staff_user(identity_provider_subject,email_normalized,email_display,role) VALUES
    ('ai-test','admin@example.test','admin@example.test','admin'),('ai-editor','editor@example.test','editor@example.test','editor');
   INSERT INTO contact(name,email_normalized,email_display) VALUES('Fictional donor','donor@example.test','donor@example.test');
   INSERT INTO crm_record(organization_name) VALUES('Fictional organization');
   INSERT INTO crm_contact(crm_record_id,contact_id) VALUES(1,1);
   INSERT INTO inquiry(contact_id,crm_record_id,inquiry_type,country_code,message,contact_consent_at,source_path)
    VALUES(1,1,'donor','US','A fictional offer to support school books.',now(),'/get-involved');
   INSERT INTO inquiry_pillar VALUES(1,'education');INSERT INTO inquiry_support VALUES(1,'funding');COMMIT;`);
  pool=new Pool({...config,database:name,max:4});
  const connect=async()=>{const c=await pool.connect();await c.query('SET ROLE '+role);return c;};
  const restricted={connect,async query(...args){const c=await connect();try{return await c.query(...args);}finally{c.release();}}};
  require.cache[require.resolve('../db')]={exports:{getPool:()=>restricted}};
  const ai=require('../ai-triage');
  const input={privacy:'yes',summary:'A fictional company offers school books.'};
  const result={type:'donor',pillars:['education'],value:'high',spam:false,owner:'1',reason:'School books support education.'};
  const env={SRCA_AI_ENABLED:'true',SRCA_AI_BUDGET_USD:'1',GEMINI_API_KEY:'fake-local-key'};
  const fake=async()=>({ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(result)}]}}]})});
  const count=async table=>Number((await setup.query('SELECT count(*) AS n FROM '+table)).rows[0].n);
  const approve={decision:'approve',type:result.type,pillars:result.pillars,value:result.value,owner:result.owner};
  let first;
  await t.test('generation is persisted, while original inquiry and ownership stay unchanged',async()=>{
   first=await ai.generate('1',input,'1',{env,fetch:fake});assert.equal(await count('ai_draft'),1);
   assert.equal((await setup.query('SELECT owner_id FROM crm_record')).rows[0].owner_id,null);
   assert.equal((await ai.read('1')).runs.length,1);
  });
  await t.test('unchanged approval is accurately recorded, and duplicate review is rejected',async()=>{
   await ai.review('1',first,approve,'1');assert.equal((await setup.query('SELECT decision FROM ai_draft_review')).rows[0].decision,'approved');
   assert.equal((await setup.query('SELECT owner_id FROM crm_record')).rows[0].owner_id,'1');
   assert.equal((await ai.read('1')).runs[0].application.after.owner,'1');
   assert.equal(await count('crm_email_outbox'),1);
   await assert.rejects(ai.review('1',first,approve,'1'),{status:409});
   assert.equal(await count('crm_email_outbox'),1);
  });
  await t.test('staff overrides retain original and accepted labels in review audit',async()=>{
   const id=await ai.generate('1',input,'1',{env,fetch:fake});await ai.review('1',id,{...approve,value:'medium'},'1');
   const r=(await setup.query('SELECT * FROM ai_draft_review WHERE draft_id=$1',[id])).rows[0];
   assert.equal(r.decision,'edited');assert.equal(r.override_detail.suggested.value,'high');assert.equal(r.override_detail.accepted.value,'medium');
  });
  await t.test('concurrent reviewers cannot both decide a classification',async()=>{
   const id=await ai.generate('1',input,'1',{env,fetch:fake});
   const r=await Promise.allSettled([ai.review('1',id,{decision:'reject'},'1'),ai.review('1',id,approve,'1')]);
   assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal(r.find(x=>x.status==='rejected').reason.status,409);
  });
  await t.test('changed inquiry invalidates pending classification',async()=>{
   const id=await ai.generate('1',input,'1',{env,fetch:fake});await setup.query("UPDATE inquiry SET message='Changed fictional request' WHERE inquiry_id=1");
   await assert.rejects(ai.review('1',id,approve,'1'),{status:409});await ai.review('1',id,{decision:'reject'},'1');
  });
  await t.test('changed source during external request leaves no persisted draft',async()=>{
   const before=await count('ai_draft');
   await assert.rejects(ai.generate('1',input,'1',{env,fetch:async(...a)=>{await setup.query("UPDATE inquiry SET message='Another fictional edit' WHERE inquiry_id=1");return fake(...a);}}),{status:409});
   assert.equal(await count('ai_draft'),before);
  });
  await t.test('classification continues past five attempts by the same staff member',async()=>{
   let calls=0; const before=await count('ai_triage_attempt');
   for(let i=0;i<6;i++) await ai.generate('1',input,'1',{env,fetch:async()=>{calls++;return fake();}});
   assert.equal(calls,6);assert.equal(await count('ai_triage_attempt'),before+6);
  });
  await t.test('historical attempts above a legacy budget do not block generation',async()=>{
   let called=false;await ai.generate('1',input,'2',{env:{...env,SRCA_AI_BUDGET_USD:'0.01'},fetch:async()=>{called=true;return fake();}});assert.equal(called,true);
  });
  await t.test('AI failures leave no draft or review and still consume a bounded attempt',async()=>{
   const n=await count('ai_draft'); const a=await count('ai_triage_attempt');
   await assert.rejects(ai.generate('1',input,'2',{env,fetch:async()=>{throw Error('Timeout')}}),{status:503});
   assert.equal(await count('ai_draft'),n);assert.equal(await count('ai_triage_attempt'),a+1);
  });
  await t.test('spam without a pillar persists and can be explicitly approved',async()=>{
   const spam={...result,type:'other',pillars:[],spam:true,owner:null};
   const fetch=async()=>({ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(spam)}]}}]})});
   const id=await ai.generate('1',input,'2',{env,fetch});
   assert.equal((await setup.query('SELECT suggested_pillar_code FROM ai_draft WHERE draft_id=$1',[id])).rows[0].suggested_pillar_code,null);
   await ai.review('1',id,{decision:'approve',type:'other',pillars:[],value:'high',spam:'yes',owner:''},'2');
  });
  await t.test('deactivated suggested owner can be replaced during staff review',async()=>{
   const id=await ai.generate('1',input,'2',{env,fetch:fake});await setup.query('UPDATE staff_user SET active=false WHERE staff_id=1');
   try { await ai.review('1',id,{...approve,owner:'2'},'2'); }
   finally { await setup.query('UPDATE staff_user SET active=true WHERE staff_id=1'); }
   assert.equal((await setup.query('SELECT decision FROM ai_draft_review WHERE draft_id=$1',[id])).rows[0].decision,'edited');
  });
  await t.test('database audit identifies human reviewer without recording summary or provider key',async()=>{
   const audit=(await setup.query('SELECT * FROM audit_event')).rows;assert(audit.some(x=>x.action==='ai.triage.edited'));
   assert(!JSON.stringify(audit).includes('fake-local-key'));assert(!JSON.stringify(audit).includes(input.summary));
  });
  // Persist fictional provider results directly for application edge cases, without
  // making unnecessary generation calls for the application edge cases below.
  const draftForCurrent=async()=>{
   const source=await ai.source('1');
   const draft=(await setup.query("INSERT INTO ai_draft(inquiry_id,draft_kind,model_identifier,body) VALUES(1,'triage','fictional fixture',$1) RETURNING draft_id",[result.reason])).rows[0].draft_id;
   await setup.query('INSERT INTO ai_triage_context VALUES($1,$2,$3)',[draft,ai.fingerprint(source),result]);
   return draft;
  };
  await t.test('approval updates CRM owner, type and pillars together while preserving all unrelated source fields',async()=>{
   await setup.query("UPDATE crm_record SET owner_id=NULL,status='contacted'");
   await setup.query("BEGIN; INSERT INTO inquiry(contact_id,crm_record_id,inquiry_type,country_code,message,contact_consent_at,source_path) VALUES(1,1,'donor','US','A linked fictional inquiry',now(),'/get-involved'); INSERT INTO inquiry_pillar VALUES(2,'education'); INSERT INTO inquiry_support VALUES(2,'funding'); COMMIT");
   const source=await ai.source('1'),id=await draftForCurrent();
   const original=(await setup.query('SELECT * FROM inquiry WHERE inquiry_id=1')).rows[0];
   const beforeMail=await count('crm_email_outbox');
   await ai.review('1',id,{...approve,type:'business',pillars:['job_creation'],owner:'2'},'1');
   const row=(await setup.query('SELECT * FROM inquiry WHERE inquiry_id=1')).rows[0];
   assert.deepEqual(row,{...original,inquiry_type:'business'});
   assert.equal((await ai.source('1')).owner_id,'2');assert.equal((await ai.source('2')).owner_id,'2');
   assert.equal((await ai.source('1')).status,source.status);assert.deepEqual((await ai.source('1')).pillars,['job_creation']);
   assert.deepEqual((await ai.source('2')).pillars,['education']);
   assert.equal(await count('crm_email_outbox'),beforeMail+1);assert.equal(await count('inquiry_response'),0);
   assert.equal((await setup.query("SELECT count(*)::int AS n FROM crm_email_outbox WHERE kind='owner_notification' AND sent_at IS NULL AND cancelled_at IS NULL")).rows[0].n,1);
   assert.equal((await setup.query('SELECT * FROM crm_email_outbox ORDER BY email_id DESC LIMIT 1')).rows[0].sent_at,null);
  });
  await t.test('legacy approved suggestions can be explicitly applied once without another AI request or overwriting review history',async()=>{
   const draft=await draftForCurrent(),attempts=await count('ai_triage_attempt');
   await setup.query("INSERT INTO ai_draft_review(draft_id,reviewer_id,decision,override_detail) VALUES($1,1,'approved',$2)",[draft,{suggested:result,accepted:result}]);
   const old=(await setup.query('SELECT * FROM ai_draft_review WHERE draft_id=$1',[draft])).rows[0];
   const outcomes=await Promise.allSettled([ai.applyReviewed('1',draft,{...approve,owner:'1'},'1'),ai.applyReviewed('1',draft,{...approve,owner:'1'},'1')]);
   assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);assert.equal(outcomes.find(x=>x.status==='rejected').reason.status,409);
   assert.equal((await ai.source('1')).owner_id,'1');assert.equal(await count('ai_triage_attempt'),attempts);
   assert.deepEqual((await setup.query('SELECT * FROM ai_draft_review WHERE draft_id=$1',[draft])).rows[0],old);
   assert.equal((await ai.read('1')).runs.find(r=>r.draft_id===draft).application.after.owner,'1');
  });
  await t.test('rejection never assigns ownership or updates fields',async()=>{
   const draft=await draftForCurrent(),before=await ai.source('1'),mails=await count('crm_email_outbox');
   await ai.review('1',draft,{decision:'reject'},'1');
   assert.deepEqual(await ai.source('1'),before);assert.equal(await count('crm_email_outbox'),mails);
   await assert.rejects(ai.applyReviewed('1',draft,approve,'1'),{status:409});
  });
  await t.test('a stale legacy approval cannot overwrite a new CRM owner',async()=>{
   const draft=await draftForCurrent();await setup.query("INSERT INTO ai_draft_review(draft_id,reviewer_id,decision,override_detail) VALUES($1,1,'approved',$2)",[draft,{accepted:result}]);
   await setup.query('UPDATE crm_record SET owner_id=2 WHERE crm_record_id=1');
   await assert.rejects(ai.applyReviewed('1',draft,approve,'1'),{status:409});
   assert.equal((await ai.source('1')).owner_id,'2');
  });
  await t.test('incompatible type changes protect saved university details and roll back review',async()=>{
   await setup.query("UPDATE inquiry SET inquiry_type='university',university_name='Fictional University',program_name='Engineering' WHERE inquiry_id=1");
   const draft=await draftForCurrent(),before=await ai.source('1'),reviews=await count('ai_draft_review');
   await assert.rejects(ai.review('1',draft,{...approve,type:'business'},'1'),{status:409});
   assert.deepEqual(await ai.source('1'),before);assert.equal(await count('ai_draft_review'),reviews);
   await setup.query('UPDATE inquiry SET university_name=NULL,program_name=NULL WHERE inquiry_id=1');
  });
  await t.test('an inactive owner is rejected before any review, ownership or notification is committed',async()=>{
   const draft=await draftForCurrent(),before=await ai.source('1'),reviews=await count('ai_draft_review'),mail=await count('crm_email_outbox');
   await setup.query('UPDATE staff_user SET active=false WHERE staff_id=2');
   try { await assert.rejects(ai.review('1',draft,{...approve,owner:'2'},'1'),{status:400}); }
   finally { await setup.query('UPDATE staff_user SET active=true WHERE staff_id=2'); }
   assert.deepEqual(await ai.source('1'),before);assert.equal(await count('ai_draft_review'),reviews);assert.equal(await count('crm_email_outbox'),mail);
  });
  await t.test('notification failure rolls back review, application receipt and all CRM edits',async()=>{
   const draft=await draftForCurrent(),before=await ai.source('1'),reviews=await count('ai_draft_review'),audit=await count('audit_event');
   await setup.query('REVOKE INSERT ON public.crm_email_outbox FROM '+role);
   try { await assert.rejects(ai.review('1',draft,{...approve,owner:'1',pillars:['basic_human_needs']},'1'),{code:'42501'}); }
   finally { await setup.query('GRANT INSERT ON public.crm_email_outbox TO '+role); }
   assert.deepEqual(await ai.source('1'),before);assert.equal(await count('ai_draft_review'),reviews);assert.equal(await count('audit_event'),audit);
  });
 }finally{
  if(pool)await pool.end();if(setup)await setup.end();
  if(madeDb)await admin.query('DROP DATABASE '+name+' WITH (FORCE)');if(madeRole)await admin.query('DROP ROLE '+role);await admin.end();
 }
});

