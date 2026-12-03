const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Fixed local socket/port and a disposable database; this cannot reach AWS.
test('local PostgreSQL rolls back partial inquiry writes after a late constraint failure', {
  skip: process.env.SRCA_LOCAL_DB_TEST !== '1',
}, async () => {
  const { Client } = require('pg');
  const config = {host:'/tmp',port:5431,user:process.env.USER,connectionTimeoutMillis:3000};
  const name = 'srca_rollback_test_' + process.pid;
  const admin = new Client({...config,database:'postgres'});
  await admin.connect();
  let client, madeDatabase=false, released=false;
  try {
    await admin.query('CREATE DATABASE '+name);madeDatabase=true;
    client = new Client({...config,database:name});await client.connect();
    const sql = file => fs.readFileSync(path.join(__dirname,'../database',file),'utf8');
    await client.query(sql('schema.sql').split('-- Non-login group role.')[0]+'\nCOMMIT;');
    for (const file of ['site-integration.sql','admin-visits.sql','admin-crm.sql','inquiry-submission-protection.sql','seed.sql']) {
      await client.query(sql(file).replace(/GRANT[\s\S]*?;/g,''));
    }
    await client.query('ALTER TABLE public.inquiry_support ADD CONSTRAINT test_late_failure CHECK(false)');
    const wrapped = {query:(...args)=>client.query(...args),release(error){assert.equal(error,undefined);released=true;}};
    require.cache[require.resolve('../db')] = {exports:{getPool:()=>({connect:async()=>wrapped})}};
    const {saveInquiry} = require('../inquiries');
    const body = {name:'Fictional rollback test',email:'rollback@example.test',type:'donor',
      message:'Fictional local-only test',country:'SB',consent:'yes',
      submission:'12345678-1234-4234-8234-123456789abc',pillars:'education',support:'mentoring'};
    await assert.rejects(saveInquiry(body),{code:'23514'});assert.equal(released,true);
    const tables=['contact','crm_record','crm_contact','inquiry','inquiry_pillar','inquiry_support','inquiry_submission'];
    for (const table of [...tables,'crm_request_limit','crm_email_outbox']) {
      assert.equal((await client.query('SELECT count(*)::int AS n FROM public.'+table)).rows[0].n,0,table+' retained a partial write');
    }
    await client.query('ALTER TABLE public.inquiry_support DROP CONSTRAINT test_late_failure');
    await saveInquiry(body);await saveInquiry(body);
    for (const table of tables) {
      assert.equal((await client.query('SELECT count(*)::int AS n FROM public.'+table)).rows[0].n,1,table+' did not commit exactly once');
    }
  } finally {
    if(client)await client.end();
    if(madeDatabase)await admin.query('DROP DATABASE '+name+' WITH (FORCE)');
    await admin.end();
  }
});
