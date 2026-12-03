const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

test('local PostgreSQL CMS lifecycle, consent, concurrency, and restricted-role grants', {
  skip: process.env.SRCA_LOCAL_DB_TEST !== '1',
}, async t => {
  const { Client, Pool } = require('pg');
  const config = { host: '/tmp', port: 5431, user: process.env.USER, connectionTimeoutMillis: 3000 };
  const database = 'srca_cms_test_' + process.pid;
  const role = 'srca_cms_test_role_' + process.pid;
  const admin = new Client({ ...config, database: 'postgres' });
  await admin.connect();
  let pool;
  let setup;
  let madeDb = false;
  let madeRole = false;
  try {
    await admin.query('CREATE DATABASE ' + database); madeDb = true;
    await admin.query('CREATE ROLE ' + role + ' NOLOGIN'); madeRole = true;
    setup = new Client({ ...config, database }); await setup.connect();
    const sql = file => readFileSync(path.join(__dirname, '../database', file), 'utf8');
    // Apply actual project objects, excluding cluster-wide application-role DDL.
    await setup.query(sql('schema.sql').split('-- Non-login group role.')[0] + '\nCOMMIT;');
    await setup.query(sql('site-integration.sql').split('GRANT SELECT ON public_business_profile')[0] + '\nCOMMIT;');
    await setup.query(sql('cms-grants.sql').replaceAll('TO srca_app_role', 'TO ' + role));
    for (const migration of ['admin-visits.sql', 'field-offline.sql', 'visit-photo-names.sql', 'crm-businesses.sql']) {
      await setup.query(sql(migration).replaceAll('TO srca_app_role', 'TO ' + role));
    }
    await setup.query('GRANT USAGE ON SCHEMA public TO ' + role);
    await setup.query('GRANT SELECT ON public_section_version, public_section_asset TO ' + role);
    await setup.query(`INSERT INTO staff_user (identity_provider_subject,email_normalized,email_display,role) VALUES
      ('test-admin','admin@example.test','admin@example.test','admin'),
      ('test-editor','editor@example.test','editor@example.test','editor'),
      ('test-viewer','viewer@example.test','viewer@example.test','viewer');
      INSERT INTO initiative (initiative_kind, name) VALUES ('business','Fictional test business');
      INSERT INTO business_profile (initiative_id, description, started_on) VALUES (1,'Original business description','2025-01-01');
      INSERT INTO publication_item (item_id,item_type,story_text,identifiable_people_present,consent_review_complete) VALUES
      ('11111111-1111-4111-8111-111111111111','story','Reviewed fictional story',false,true),
      ('22222222-2222-4222-8222-222222222222','story','Unreviewed fictional story',false,false);`);
    pool = new Pool({ ...config, database, max: 4 });
    const getClient = async () => { const c = await pool.connect(); await c.query('SET ROLE ' + role); return c; };
    const restricted = { connect: getClient, async query(...args) {
      const c = await getClient(); try { return await c.query(...args); } finally { c.release(); }
    } };
    require.cache[require.resolve('../db')] = { exports: { getPool: () => restricted } };
    const cms = require('../cms-data');
    const { publishedSections, applySections } = require('../site-data');
    const rows = async query => (await setup.query(query)).rows;
    const body = (latest, content, published = '0') => ({ latest, content, published });
    let first;
    let second;
    await t.test('catalog works before any CMS seed and drafts stay off public views', async () => {
      assert.ok((await cms.listPages()).some(p => p.slug === 'business-1'));
      first = await cms.saveDraft('home', 'mission', body('0', 'First fictional draft'), '2');
      assert.equal((await publishedSections('home')).size, 0);
      await cms.publish('home', 'mission', first, body(first, '', '0'), '2');
      assert.equal((await publishedSections('home')).get('mission').content, 'First fictional draft');
      second = await cms.saveDraft('home', 'mission', body(first, '<script>fictional</script>'), '2');
      const live = await publishedSections('home');
      assert.equal(live.get('mission').content, 'First fictional draft');
      await cms.publish('home', 'mission', second, body(second, '', first), '1');
      const markup = applySections('<!--cms:mission-->Original<!--/cms-->', await publishedSections('home'));
      assert.match(markup, /&lt;script&gt;/); assert.doesNotMatch(markup, /<script>/);
      assert.equal((await rows("SELECT count(*)::int AS n FROM section_version WHERE status='published'"))[0].n, 1);
    });
    await t.test('history is preserved, restoration creates a new draft, and unpublish restores fallback', async () => {
      const restored = await cms.saveDraft('home', 'mission', body(second, ''), '2', first);
      const detail = await cms.readSection('home', 'mission');
      assert.equal(detail.selected.content, 'First fictional draft');
      assert.equal(detail.history.length, 3); assert.equal(detail.publishedId, second);
      assert.equal(detail.history.find(v => v.version_id === first).status, 'archived');
      await cms.unpublish('home', 'mission', { latest: restored, published: second }, '1');
      assert.equal((await publishedSections('home')).size, 0);
      assert.equal(applySections('<!--cms:mission-->Original<!--/cms-->', await publishedSections('home')), 'Original');
      second = restored;
    });
    await t.test('stale/concurrent saves cannot overwrite one another', async () => {
      await assert.rejects(cms.saveDraft('home', 'mission', body(first, 'Stale edit'), '2'), { status: 409 });
      const results = await Promise.allSettled([
        cms.saveDraft('home', 'mission', body(second, 'Concurrent A'), '2'),
        cms.saveDraft('home', 'mission', body(second, 'Concurrent B'), '1'),
      ]);
      assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal(results.find(r => r.status === 'rejected').reason.status, 409);
      const current = await cms.readSection('home', 'mission'); second = current.latestId;
      await assert.rejects(cms.publish('home', 'mission', second, { latest: second, published: first }, '2'), { status: 409 });
    });
    await t.test('publishing unreviewed media is blocked atomically; reviewed media works', async () => {
      const id = await cms.saveDraft('home', 'mission', { latest: second, content: 'Fictional story', assets: '22222222-2222-4222-8222-222222222222' }, '2');
      await assert.rejects(cms.publish('home', 'mission', id, { latest: id, published: '0' }, '2'), { status: 409 });
      assert.equal((await publishedSections('home')).size, 0);
      const clear = await cms.saveDraft('home', 'mission', { latest: id, content: 'Reviewed story', assets: '11111111-1111-4111-8111-111111111111' }, '2');
      await cms.publish('home', 'mission', clear, { latest: clear, published: '0' }, '2');
      assert.equal((await publishedSections('home')).get('mission').assets.length, 1);
      await setup.query("UPDATE publication_item SET withdrawn_at=now() WHERE item_id='11111111-1111-4111-8111-111111111111'");
      assert.equal((await publishedSections('home')).get('mission').assets.length, 0);
      second = clear;
    });
    await t.test('role deactivation and read-only accounts cannot save through the data layer', async () => {
      await assert.rejects(cms.saveDraft('home', 'mission', body(second, 'Viewer write'), '3'), { status: 403 });
      await setup.query('UPDATE staff_user SET active=false WHERE staff_id=2');
      await assert.rejects(cms.saveDraft('home', 'mission', body(second, 'Inactive write'), '2'), { status: 403 });
      await setup.query('UPDATE staff_user SET active=true WHERE staff_id=2');
      await assert.rejects(restricted.query("UPDATE section_version SET content='tampered'"), { code: '42501' });
      await assert.rejects(restricted.query('DELETE FROM section_version'), { code: '42501' });
    });
    await t.test('failed publication rolls back archiving and retains the previous live version', async () => {
      const draft = await cms.saveDraft('home', 'mission', body(second, 'Fictional failed publication'), '2');
      await setup.query(`CREATE FUNCTION test_publish_failure() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.status='published' AND NEW.version_id=${draft} THEN RAISE EXCEPTION 'Fictional test failure'; END IF;
        RETURN NEW; END; $$;
        CREATE TRIGGER test_publish_failure BEFORE UPDATE ON section_version FOR EACH ROW EXECUTE FUNCTION test_publish_failure();`);
      try {
        await assert.rejects(cms.publish('home', 'mission', draft, { latest: draft, published: second }, '2'), { code: 'P0001' });
        const live = await rows("SELECT version_id FROM section_version WHERE status='published' AND section_id=(SELECT section_id FROM section_version WHERE version_id=" + draft + ')');
        assert.deepEqual(live.map(v => v.version_id), [second]);
      } finally { await setup.query('DROP TRIGGER test_publish_failure ON section_version; DROP FUNCTION test_publish_failure()'); }
    });
    await t.test('contact fields, unknown sections, and cross-section history are validated', async () => {
      await assert.rejects(cms.saveDraft('contact', 'public-contact', { latest: '0', email: 'invalid', phones: '12', officeAddress: 'Here', postalAddress: 'There' }, '2'), { status: 400 });
      const id = await cms.saveDraft('contact', 'public-contact', { latest: '0', email: 'hello@example.test', phones: '+677 1234567', officeAddress: 'Fictional office', postalAddress: 'Fictional mail' }, '2');
      await cms.publish('contact', 'public-contact', id, { latest: id, published: '0' }, '2');
      assert.match((await publishedSections('contact')).get('public-contact').content, /hello@example.test/);
      await assert.rejects(cms.readSection('home', 'mission', id), { status: 404 });
      await assert.rejects(cms.saveDraft('home', 'invented-section', body('0', 'No'), '2'), { status: 404 });
      assert.ok((await rows("SELECT count(*)::int AS n FROM audit_event WHERE action LIKE 'content_%'"))[0].n >= 10);
    });
    await t.test('page drafting and publishing are atomic across sections', async () => {
      const page = (await cms.listPages()).find(item => item.slug === 'about');
      const changes = [
        { key: 'intro', latest: '0', published: '0', content: 'Page introduction' },
        { key: 'history', latest: '0', published: '0', content: 'Page history' },
      ];
      await assert.rejects(cms.savePage(page, [changes[0], { ...changes[1], content: '' }], '2'), { status: 400 });
      assert.ok((await cms.readPage(page)).every(model => !model.selected));
      assert.equal(await cms.savePage(page, changes, '2'), 2);
      assert.equal((await publishedSections('about')).size, 0);
      const versions = (await cms.readPage(page)).filter(model => model.selected).map(model => ({
        key: model.section.key, latest: model.latestId, published: model.publishedId,
      }));
      await assert.rejects(cms.publishPage(page, [versions[0], { ...versions[1], published: '999999' }], '2'), { status: 409 });
      assert.equal((await publishedSections('about')).size, 0);
      assert.equal(await cms.publishPage(page, versions, '1'), 2);
      assert.equal((await publishedSections('about')).get('history').content, 'Page history');
    });
    await t.test('published business copy is used by both cards and the business page', async () => {
      const { cards, renderProfile } = require('../business-profiles');
      const id = await cms.saveDraft('business-1', 'profile', body('0', 'CMS business copy'), '2');
      assert.equal((await rows('SELECT * FROM public_business_profile')).length, 0);
      await cms.publish('business-1', 'profile', id, { latest: id, published: '0' }, '2');
      // Public business view is the same project view used in production.
      await setup.query('GRANT SELECT ON public_business_profile TO ' + role);
      assert.match(await cards(), /CMS business copy/);
      const [profile] = await rows('SELECT *, started_on::text FROM public_business_profile');
      assert.match(await renderProfile('{{description}} {{progress}} {{team}} {{gallery}}', profile), /CMS business copy/);
      await assert.rejects(cms.saveDraft('business-1', 'gallery', { latest: '0', assets: '22222222-2222-4222-8222-222222222222' }, '2'), { status: 400 });
    });
  } finally {
    if (pool) await pool.end();
    if (setup) await setup.end();
    if (madeDb) await admin.query('DROP DATABASE ' + database + ' WITH (FORCE)');
    if (madeRole) await admin.query('DROP ROLE ' + role);
    await admin.end();
  }
});
