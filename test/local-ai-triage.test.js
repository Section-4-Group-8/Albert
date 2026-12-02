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
  await setup.query('GRANT SELECT ON public.inquiry,public.inquiry_pillar,public.crm_record TO '+role);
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
   await assert.rejects(ai.review('1',first,approve,'1'),{status:409});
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
  await t.test('hourly quota blocks extra external calls and persists across pool reuse',async()=>{
   let called=false;await assert.rejects(ai.generate('1',input,'1',{env,fetch:async()=>{called=true;return fake();}}),{status:429});assert.equal(called,false);
  });
  await t.test('total reservation limit is enforced independently of staff hourly limit',async()=>{
   let called=false;await assert.rejects(ai.generate('1',input,'2',{env:{...env,SRCA_AI_BUDGET_USD:'0.05'},fetch:async()=>{called=true;return fake();}}),{status:429});assert.equal(called,false);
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
 }finally{
  if(pool)await pool.end();if(setup)await setup.end();
  if(madeDb)await admin.query('DROP DATABASE '+name+' WITH (FORCE)');if(madeRole)await admin.query('DROP ROLE '+role);await admin.end();
 }
});
