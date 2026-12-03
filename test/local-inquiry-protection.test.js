const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
test('local PostgreSQL intake protection: real transactions, concurrent retries, limits and contact matching',{
  skip:process.env.SRCA_LOCAL_DB_TEST!=='1',
},async t=>{
  const {Client,Pool}=require('pg');
  const config={host:'/tmp',port:5431,user:process.env.USER,connectionTimeoutMillis:3000};
  const name='srca_intake_test_'+process.pid,role='srca_intake_role_'+process.pid;
  const admin=new Client({...config,database:'postgres'});await admin.connect();
  let setup,pool,madeDb=false,madeRole=false;
  const oldFrom=process.env.CRM_MAIL_FROM;delete process.env.CRM_MAIL_FROM;
  try{
    await admin.query('CREATE DATABASE '+name);madeDb=true;
    await admin.query('CREATE ROLE '+role+' NOLOGIN');madeRole=true;
    setup=new Client({...config,database:name});await setup.connect();
    const sql=file=>fs.readFileSync(path.join(__dirname,'../database',file),'utf8');
    await setup.query(sql('schema.sql').split('-- Non-login group role.')[0]+'\nCOMMIT;');
    for(const file of ['site-integration.sql','admin-visits.sql','admin-crm.sql','university-inquiries.sql','seed.sql','inquiry-submission-protection.sql','inquiry-submission-protection.sql']){
      await setup.query(sql(file).replaceAll('TO srca_app_role','TO '+role));
    }
    // Match the existing base-schema app grants, absent from the isolated schema prefix.
    await setup.query('GRANT USAGE ON SCHEMA public TO '+role);
    await setup.query('GRANT SELECT,INSERT ON public.contact,public.crm_record,public.crm_contact,public.inquiry,public.inquiry_pillar,public.inquiry_support TO '+role);
    await setup.query('GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO '+role);
    pool=new Pool({...config,database:name,max:8});
    const connect=async()=>{const c=await pool.connect();await c.query('SET ROLE '+role);return c;};
    const restricted={connect,async query(...args){const c=await connect();try{return await c.query(...args);}finally{c.release();}}};
    require.cache[require.resolve('../db')]={exports:{getPool:()=>restricted}};
    const {saveInquiry,submitPublicInquiry}=require('../inquiries');
    const first={name:'Fictional donor',email:'donor@example.test',type:'donor',message:'Fictional offer of school books.\nPlease advise on next steps.',
      organization:'Fictional organization',country:'SB',consent:'yes',submission:randomUUID(),pillars:['education','basic_human_needs'],support:['funding','expertise']};
    const ip='192.0.2.10';
    const fresh=changes=>({...first,submission:randomUUID(),...changes});
    const count=async table=>Number((await setup.query('SELECT count(*) AS n FROM public.'+table)).rows[0].n);
    const totals=async()=>{const result={};for(const table of ['contact','crm_record','inquiry','inquiry_submission','crm_email_outbox','crm_request_limit'])result[table]=await count(table);return result;};
    const hash=(namespace,value)=>createHash('sha256').update(namespace+'\0'+value).digest('hex');
    const bucket=async(namespace,value)=>(await setup.query('SELECT request_count FROM crm_request_limit WHERE key=$1',[hash(namespace,value)])).rows[0]?.request_count;
    await t.test('bot traps and unrelated origins do not create any data',async()=>{
      await saveInquiry({website:'filled-by-bot'},ip);
      await submitPublicInquiry({body:{website:'filled-by-bot'},ip,protocol:'https',get:key=>({Host:'srca.example.test'})[key]});
      await assert.rejects(submitPublicInquiry({body:first,ip,protocol:'https',get:key=>({Host:'srca.example.test',Origin:'https://other.example.test'})[key]}),{status:403});
      assert.equal(await count('contact'),0);assert.equal(await count('crm_request_limit'),0);
    });
    await t.test('valid intake is rate limited and saved even with notification email disabled',async()=>{
      await saveInquiry(first,ip);
      assert.equal(await count('inquiry'),1);assert.equal(await count('contact'),1);
      assert.equal(await count('crm_record'),1);assert.equal(await count('inquiry_submission'),1);
      assert.equal(await count('crm_email_outbox'),0);
      assert.equal(await bucket('intake-ip',ip),1);assert.equal(await bucket('intake-email',first.email),1);
    });
    await t.test('concurrent retries, UUID case variants and reordered selections resolve to one saved inquiry',async()=>{
      await Promise.all(Array.from({length:12},(_,i)=>saveInquiry({...first,
        submission:i%2?first.submission.toUpperCase():first.submission,email:' DONOR@EXAMPLE.TEST ',
        pillars:[...first.pillars].reverse(),support:[...first.support].reverse(),message:first.message.replace(/\n/g,'\r\n')},ip)));
      assert.equal(await count('inquiry'),1);assert.equal(await count('contact'),1);
      assert.equal(await count('inquiry_submission'),1);assert.equal(await bucket('intake-email',first.email),1);
    });
    await t.test('a reused form key with edited details is a clear conflict, not silent data loss',async()=>{
      const before=await totals();
      await assert.rejects(saveInquiry({...first,message:'A different follow-up message.'},ip),e=>e.status===409&&!e.message.includes(first.email));
      assert.deepEqual(await totals(),before);
    });
    let aliases;
    await t.test('identical new-form submissions within ten minutes share one inquiry, including concurrent requests',async()=>{
      aliases=Array.from({length:3},()=>fresh());
      await Promise.all(aliases.map(body=>saveInquiry(body,ip)));
      assert.equal(await count('inquiry'),1);assert.equal(await count('inquiry_submission'),4);
      assert.equal(await count('crm_record'),1);assert.equal(await bucket('intake-email',first.email),4);
    });
    await t.test('a distinct follow-up is saved while case-insensitive email matching keeps one contact and CRM record',async()=>{
      await saveInquiry(fresh({email:'DONOR@EXAMPLE.TEST',message:'A new fictional follow-up about mentoring.'}),ip);
      assert.equal(await count('inquiry'),2);assert.equal(await count('contact'),1);assert.equal(await count('crm_record'),1);
    });
    await t.test('email limits reject a sixth accepted attempt; exact retries still succeed without consuming quota',async()=>{
      const before=await totals();
      await assert.rejects(saveInquiry(fresh({message:'Sixth distinct request.'}),ip),e=>e.status===429&&e.retryAfter>=1&&e.retryAfter<=3600);
      await saveInquiry(aliases[0],ip);
      assert.deepEqual(await totals(),before);assert.equal(await bucket('intake-email',first.email),5);
    });
    await t.test('expired email windows reset and aliases retain durable retry protection after the duplicate window',async()=>{
      await setup.query("UPDATE crm_request_limit SET expires_at=now()-interval '1 second' WHERE key=$1",[hash('intake-email',first.email)]);
      await saveInquiry(fresh({message:'A legitimate request in the next email window.'}),ip);
      assert.equal(await bucket('intake-email',first.email),1);
      await setup.query("UPDATE inquiry SET submitted_at=now()-interval '11 minutes' WHERE submission_key=$1",[first.submission]);
      const before=await count('inquiry');
      await saveInquiry(fresh(),ip);assert.equal(await count('inquiry'),before+1);
      await saveInquiry(aliases[1],ip);assert.equal(await count('inquiry'),before+1);
    });
    await t.test('the shared-IP limit works independently across different email addresses',async()=>{
      const sharedIp='198.51.100.44';
      await Promise.all(Array.from({length:20},(_,i)=>saveInquiry(fresh({email:'ip-test-'+i+'@example.test'}),sharedIp)));
      const before=await totals();
      await assert.rejects(saveInquiry(fresh({email:'ip-test-overflow@example.test'}),sharedIp),{status:429});
      assert.deepEqual(await totals(),before);assert.equal(await bucket('intake-ip',sharedIp),20);
    });
    await t.test('duplicates never queue a second acknowledgment or owner notification',async()=>{
      process.env.CRM_MAIL_FROM='noreply@example.test'; // No mail worker is started.
      await setup.query("INSERT INTO staff_user(identity_provider_subject,email_normalized,email_display,role) VALUES('intake-owner','owner@example.test','owner@example.test','admin')");
      await setup.query("UPDATE crm_record SET owner_id=1 WHERE crm_record_id=(SELECT crm_record_id FROM inquiry WHERE submission_key=$1)",[first.submission]);
      const body=fresh({message:'A fictional request with notification delivery enabled.'});
      const before=await count('crm_email_outbox');
      await saveInquiry(body,ip);await saveInquiry(body,ip);await saveInquiry({...body,submission:randomUUID()},ip);
      assert.equal(await count('crm_email_outbox'),before+2);
    });
    await t.test('late failures roll back the inquiry, contact, receipt, limit counts and email queue together',async()=>{
      await setup.query("CREATE FUNCTION intake_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.recipient='fail@example.test' THEN RAISE EXCEPTION 'Fictional test failure'; END IF; RETURN NEW; END $$");
      await setup.query('CREATE TRIGGER intake_test_failure BEFORE INSERT ON crm_email_outbox FOR EACH ROW EXECUTE FUNCTION intake_test_fail()');
      const before=await totals();
      try{await assert.rejects(saveInquiry(fresh({email:'fail@example.test'}),'203.0.113.4'),{code:'P0001'});assert.deepEqual(await totals(),before);}
      finally{await setup.query('DROP TRIGGER intake_test_failure ON crm_email_outbox');await setup.query('DROP FUNCTION intake_test_fail()');}
      delete process.env.CRM_MAIL_FROM;
    });
    await t.test('university inquiries share protections while preserving their separate source and receipt',async()=>{
      const body=fresh({email:'university@example.test',type:'university',organization:'Fictional University',program:'Engineering'});
      const before=await count('crm_email_outbox');
      await saveInquiry(body,'203.0.113.5',{universityProject:true});
      await saveInquiry({...body,submission:randomUUID()},'203.0.113.5',{universityProject:true});
      assert.equal(await count('crm_email_outbox'),before+1);
      await assert.rejects(saveInquiry(body,'203.0.113.5'),{status:409});
      const row=(await setup.query("SELECT i.source_path,count(s.submission_key)::int AS receipts FROM inquiry i JOIN inquiry_submission s USING(inquiry_id) JOIN contact c USING(contact_id) WHERE c.email_normalized='university@example.test' GROUP BY i.inquiry_id")).rows[0];
      assert.equal(row.source_path,'/university-projects/apply');assert.equal(row.receipts,2);
    });
    await t.test('legacy form keys remain safe to retry but cannot be replayed for another email',async()=>{
      const body=fresh({email:'legacy@example.test'});
      await saveInquiry(body,'203.0.113.6');
      await setup.query('DELETE FROM inquiry_submission WHERE submission_key=$1',[body.submission]);
      const before=await count('inquiry');
      await saveInquiry(body,'203.0.113.6');assert.equal(await count('inquiry'),before);
      await assert.rejects(saveInquiry({...body,email:'someone-else@example.test'},'203.0.113.6'),{status:409});
      await assert.rejects(saveInquiry({...body,message:'Edited legacy request.'},'203.0.113.6'),{status:409});
    });
    await t.test('different concurrent follow-ups use one contact and one CRM record',async()=>{
      await Promise.all(Array.from({length:3},(_,i)=>saveInquiry(fresh({
        email:i%2?'FOLLOWUP@example.test':'followup@example.test',message:'Distinct follow-up '+i,
      }),'203.0.113.'+(20+i))));
      const result=(await setup.query("SELECT count(DISTINCT c.contact_id)::int AS contacts,count(DISTINCT i.crm_record_id)::int AS records,count(*)::int AS inquiries FROM contact c JOIN inquiry i USING(contact_id) WHERE c.email_normalized='followup@example.test'")).rows[0];
      assert.deepEqual(result,{contacts:1,records:1,inquiries:3});
    });
    await t.test('a new form does not revive or silently reuse an archived inquiry',async()=>{
      const body=fresh({email:'archived@example.test'});
      await saveInquiry(body,'203.0.113.31');
      await setup.query('UPDATE inquiry SET crm_archived_at=now() WHERE submission_key=$1',[body.submission]);
      await saveInquiry({...body,submission:randomUUID()},'203.0.113.31');
      const rows=(await setup.query("SELECT crm_archived_at FROM inquiry i JOIN contact c USING(contact_id) WHERE c.email_normalized='archived@example.test'")).rows;
      assert.equal(rows.length,2);assert.equal(rows.filter(r=>r.crm_archived_at===null).length,1);
    });
    await t.test('stored guard keys are hashes, and rejected input never reaches persistence',async()=>{
      const stored=(await setup.query('SELECT key FROM crm_request_limit')).rows;
      assert(stored.every(x=>/^[a-f0-9]{64}$/.test(x.key)));
      const receipts=(await setup.query('SELECT request_hash FROM inquiry_submission')).rows;
      assert(receipts.every(x=>/^[a-f0-9]{64}$/.test(x.request_hash)));
      const before=await totals();
      await assert.rejects(saveInquiry(fresh({consent:'no'}),ip),{status:400});
      await assert.rejects(saveInquiry(fresh({pillars:['made-up-pillar']}),ip),{status:400});
      assert.deepEqual(await totals(),before);
    });
    await t.test('real HTTP form submissions use the restricted database role and return retry-safe responses',async()=>{
      const {once}=require('node:events');
      const app=require('../server'),server=app.listen(0,'127.0.0.1');
      await once(server,'listening');
      const origin='http://127.0.0.1:'+server.address().port;
      const previous=process.env.SRCA_SITE_ORIGIN;process.env.SRCA_SITE_ORIGIN=origin;
      const formKey=async()=>{
        const response=await fetch(origin+'/get-involved');assert.equal(response.status,200);
        const html=await response.text();return html.match(/name="submission" value="([^"]+)"/)[1];
      };
      const post=body=>{
        const fields=new URLSearchParams();
        for(const [key,value] of Object.entries(body))for(const item of [value].flat())fields.append(key,item);
        return fetch(origin+'/get-involved',{method:'POST',redirect:'manual',
          headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded'},body:fields});
      };
      try{
        const body=fresh({email:'http-intake@example.test',submission:await formKey()});
        const responses=await Promise.all(Array.from({length:4},()=>post(body)));
        assert(responses.every(r=>r.status===303&&r.headers.get('location')==='/get-involved/received'));
        assert.equal((await post({...body,submission:await formKey()})).status,303);
        assert.equal((await setup.query("SELECT count(*)::int AS n FROM inquiry i JOIN contact c USING(contact_id) WHERE c.email_normalized='http-intake@example.test'")).rows[0].n,1);
        const conflict=await post({...body,message:'Changed details on a used form'});
        assert.equal(conflict.status,409);assert.match(conflict.headers.get('cache-control'),/no-store/);
        for(let i=0;i<3;i++)assert.equal((await post(fresh({email:body.email,message:'HTTP follow-up '+i}))).status,303);
        const limited=await post(fresh({email:body.email,message:'One request over the email limit'}));
        assert.equal(limited.status,429);assert(Number(limited.headers.get('retry-after'))>=1);
        const before=await totals();assert.equal((await post({website:'bot'})).status,303);assert.deepEqual(await totals(),before);
      }finally{
        if(previous===undefined)delete process.env.SRCA_SITE_ORIGIN;else process.env.SRCA_SITE_ORIGIN=previous;
        await new Promise(resolve=>server.close(resolve));
      }
    });
  }finally{
    if(oldFrom===undefined)delete process.env.CRM_MAIL_FROM;else process.env.CRM_MAIL_FROM=oldFrom;
    if(pool)await pool.end();if(setup)await setup.end();
    if(madeDb)await admin.query('DROP DATABASE '+name+' WITH (FORCE)');
    if(madeRole)await admin.query('DROP ROLE '+role);await admin.end();
  }
});
