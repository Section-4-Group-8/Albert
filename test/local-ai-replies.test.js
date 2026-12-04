const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
test('local PostgreSQL reply drafts: restricted grants, real review audit, shared limits, and no mail',{
  skip:process.env.SRCA_LOCAL_DB_TEST!=='1',
},async t=>{
  const {Client,Pool}=require('pg');
  const config={host:'/tmp',port:5431,user:process.env.USER,connectionTimeoutMillis:3000};
  const name='srca_reply_test_'+process.pid,role='srca_reply_role_'+process.pid;
  const admin=new Client({...config,database:'postgres'});await admin.connect();
  let setup,pool,madeDb=false,madeRole=false;
  try{
    await admin.query('CREATE DATABASE '+name);madeDb=true;
    await admin.query('CREATE ROLE '+role+' NOLOGIN');madeRole=true;
    setup=new Client({...config,database:name});await setup.connect();
    const sql=file=>fs.readFileSync(path.join(__dirname,'../database',file),'utf8');
    await setup.query(sql('schema.sql').split('-- Non-login group role.')[0]+'\nCOMMIT;');
    for(const file of ['site-integration.sql','admin-visits.sql','admin-crm.sql','ai-triage.sql','ai-replies.sql','seed.sql','ai-replies.sql']){
      await setup.query(sql(file).replaceAll('TO srca_app_role','TO '+role));
    }
    await setup.query('GRANT USAGE ON SCHEMA public TO '+role);
    await setup.query('GRANT SELECT ON public.inquiry,public.inquiry_pillar,public.crm_record TO '+role);
    // Existing base-schema contact read access, narrowed to the columns used here.
    await setup.query('GRANT SELECT(contact_id,email_display) ON public.contact TO '+role);
    await setup.query('GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO '+role);
    await setup.query('BEGIN');
    await setup.query("INSERT INTO staff_user(identity_provider_subject,email_normalized,email_display,role) VALUES('reply-admin','admin@example.test','admin@example.test','admin'),('reply-editor','editor@example.test','editor@example.test','editor')");
    await setup.query("INSERT INTO contact(name,email_normalized,email_display) VALUES('Fictional donor','donor@example.test','donor@example.test')");
    await setup.query("INSERT INTO crm_record(organization_name) VALUES('Fictional one'),('Fictional two')");
    await setup.query("INSERT INTO crm_contact(crm_record_id,contact_id) VALUES(1,1),(2,1)");
    await setup.query("INSERT INTO inquiry(contact_id,crm_record_id,inquiry_type,country_code,message,contact_consent_at,source_path) VALUES(1,1,'donor','US','Fictional offer to support school books.',now(),'/get-involved'),(1,2,'other','US','Another fictional request.',now(),'/get-involved')");
    await setup.query("INSERT INTO inquiry_pillar VALUES(1,'education'),(2,'basic_human_needs')");
    await setup.query("INSERT INTO inquiry_support VALUES(1,'funding'),(2,'expertise')");
    await setup.query('COMMIT');
    pool=new Pool({...config,database:name,max:5});
    const connect=async()=>{const c=await pool.connect();await c.query('SET ROLE '+role);return c;};
    const restricted={connect,async query(...args){const c=await connect();try{return await c.query(...args);}finally{c.release();}}};
    require.cache[require.resolve('../db')]={exports:{getPool:()=>restricted}};
    const replies=require('../ai-replies'),ai=require('../ai-triage');
    const brief={privacy:'yes',summary:'A fictional donor offers school books. Ask what age group they can support.'};
    const good={subject:'Thank you for offering books',body:'Hello,\nThank you for your offer of school books. Which age group would you like to support?\nSRCA team'};
    const env={SRCA_AI_ENABLED:'true',SRCA_AI_BUDGET_USD:'0.98',GEMINI_API_KEY:'fake-local-key'};
    const fake=async()=>({ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(good)}]}}]})});
    const approve={decision:'approve',subject:good.subject,reply:good.body};
    const count=async table=>Number((await setup.query('SELECT count(*) AS n FROM '+table)).rows[0].n);
    let first;
    await t.test('generation persists a pending draft, preserving the inquiry and preventing premature email handoff',async()=>{
      const before=ai.fingerprint(await replies.source('1'));
      first=await replies.generate('1',brief,'1',{env,fetch:fake});
      assert.equal((await replies.read('1')).runs.length,1);
      assert.equal(ai.fingerprint(await replies.source('1')),before);
      await assert.rejects(replies.emailDraft('1',first),{status:409});
      assert.equal(await count('crm_email_outbox'),0);assert.equal(await count('inquiry_response'),0);
    });
    await t.test('staff edits are audited with the original and accepted versions; handoff uses only the approved version',async()=>{
      const edited={...approve,subject:'A staff-reviewed subject',reply:good.body+'\nReviewed by staff.'};
      await replies.review('1',first,edited,'1');
      const row=(await setup.query('SELECT * FROM ai_draft_review WHERE draft_id=$1',[first])).rows[0];
      assert.equal(row.decision,'edited');assert.equal(row.reviewer_id,'1');
      assert.deepEqual(row.override_detail.suggested,good);assert.equal(row.approved_body,edited.reply);
      assert.deepEqual(await replies.emailDraft('1',first),{recipient:'donor@example.test',subject:edited.subject,body:edited.reply});
      assert.equal(await count('crm_email_outbox'),0);assert.equal(await count('inquiry_response'),0);
    });
    await t.test('duplicate review and cross-inquiry access cannot reuse a draft',async()=>{
      await assert.rejects(replies.review('1',first,approve,'1'),{status:409});
      await assert.rejects(replies.review('2',first,approve,'1'),{status:404});
      await assert.rejects(replies.emailDraft('2',first),{status:409});
    });
    await t.test('unchanged approval is recorded as approved and rejected drafts never become email drafts',async()=>{
      const approved=await replies.generate('1',brief,'1',{env,fetch:fake});
      await replies.review('1',approved,approve,'1');
      assert.equal((await setup.query('SELECT decision FROM ai_draft_review WHERE draft_id=$1',[approved])).rows[0].decision,'approved');
      const rejected=await replies.generate('1',brief,'1',{env,fetch:fake});
      await replies.review('1',rejected,{decision:'reject'},'1');
      await assert.rejects(replies.emailDraft('1',rejected),{status:409});
    });
    await t.test('a changed recipient blocks pending approval and invalidates already approved handoff',async()=>{
      const pending=await replies.generate('1',brief,'1',{env,fetch:fake});
      await setup.query("UPDATE contact SET email_display='changed@example.test' WHERE contact_id=1");
      try{
        await assert.rejects(replies.review('1',pending,approve,'1'),{status:409});
        await assert.rejects(replies.emailDraft('1',first),{status:409});
        assert((await replies.read('1')).runs.every(run=>run.stale));
        await replies.review('1',pending,{decision:'reject'},'1');
      }finally{await setup.query("UPDATE contact SET email_display='donor@example.test' WHERE contact_id=1");}
    });
    await t.test('source changes during generation consume a bounded attempt but create no draft',async()=>{
      const before=await count('ai_draft');
      await assert.rejects(replies.generate('1',brief,'1',{env,fetch:async()=>{
        await setup.query("UPDATE inquiry SET message='Changed fictional request.' WHERE inquiry_id=1");return fake();
      }}),{status:409});
      assert.equal(await count('ai_draft'),before);
      await setup.query("UPDATE inquiry SET message='Fictional offer to support school books.' WHERE inquiry_id=1");
    });
    await t.test('reply drafts continue past the former shared per-staff hourly allowance',async()=>{
      let calls=0;const attempts=await count('ai_triage_attempt');
      for(let i=0;i<6;i++)await replies.generate('1',brief,'1',{env,fetch:async()=>{calls++;return fake();}});
      assert.equal(calls,6);assert.equal(await count('ai_triage_attempt'),attempts+6);
    });
    await t.test('provider failures save no draft, send no mail, and keep the attempt reservation',async()=>{
      const before=await count('ai_draft'),attempts=await count('ai_triage_attempt');
      await assert.rejects(replies.generate('1',brief,'2',{env,fetch:async()=>{throw Error('private provider failure');}}),{status:503});
      assert.equal(await count('ai_draft'),before);assert.equal(await count('ai_triage_attempt'),attempts+1);
    });
    await t.test('legacy budget does not block replies; privacy and disabled AI still prevent calls',async()=>{
      let called=false;
      const attempts=await count('ai_triage_attempt');
      await replies.generate('1',brief,'2',{env:{...env,SRCA_AI_BUDGET_USD:'0'},fetch:async()=>{called=true;return fake();}});
      assert.equal(called,true);called=false;
      await assert.rejects(replies.generate('1',{summary:'Unreviewed text'},'2',{env,fetch:fake}),{status:400});
      await assert.rejects(replies.generate('1',brief,'2',{env:{...env,SRCA_AI_ENABLED:'false'},fetch:fake}),{status:503});
      assert.equal(await count('ai_triage_attempt'),attempts+1);assert.equal(called,false);
    });
    await t.test('concurrent reviewers cannot both decide the same draft',async()=>{
      const draft=await replies.generate('1',brief,'2',{env,fetch:fake});
      const decisions=await Promise.allSettled([replies.review('1',draft,approve,'1'),replies.review('1',draft,{decision:'reject'},'2')]);
      assert.equal(decisions.filter(x=>x.status==='fulfilled').length,1);
      assert.equal(decisions.find(x=>x.status==='rejected').reason.status,409);
    });
    await t.test('classification and reply review paths cannot review each other’s draft kinds',async()=>{
      const classification={type:'donor',pillars:['education'],value:'medium',spam:false,owner:'1',reason:'Relevant fictional offer.'};
      const draft=await ai.generate('1',brief,'2',{env,fetch:async()=>({ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(classification)}]}}]})})});
      await assert.rejects(replies.review('1',draft,approve,'1'),{status:404});
      await assert.rejects(ai.review('1',first,{decision:'reject'},'1'),{status:404});
    });
    await t.test('audits identify decisions without copying briefs or keys; nothing is sent or marked answered',async()=>{
      const audits=(await setup.query("SELECT * FROM audit_event WHERE action LIKE 'ai.reply.%'")).rows;
      assert(audits.some(a=>a.action==='ai.reply.generated'));assert(audits.some(a=>a.action==='ai.reply.edited'));
      assert(!JSON.stringify(audits).includes(brief.summary));assert(!JSON.stringify(audits).includes('fake-local-key'));
      assert.equal(await count('crm_email_outbox'),0);assert.equal(await count('inquiry_response'),0);
    });
  }finally{
    if(pool)await pool.end();if(setup)await setup.end();
    if(madeDb)await admin.query('DROP DATABASE '+name+' WITH (FORCE)');
    if(madeRole)await admin.query('DROP ROLE '+role);await admin.end();
  }
});

