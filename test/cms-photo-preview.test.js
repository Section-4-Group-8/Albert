const { test } = require('node:test');
const assert = require('node:assert/strict');
const { IncomingMessage, ServerResponse } = require('node:http');
const { Socket } = require('node:net');

const photoId = 'c35cb261-c559-4c43-866f-e27df5c7f1cc';
let photoError;
let contentError;
const db = require('../db');
db.getPool = () => ({
  async query(sql) {
    if (sql.includes('FROM public.site_photo_placement')) {
      if (photoError) throw Object.assign(new Error('Photo query failed'), { code: photoError });
      return { rows: [{ section_key: 'office-photo', photo_id: photoId, alt_text: 'Office team' }] };
    }
    if (contentError && sql.includes('v.*, s.email_display AS editor')) {
      throw Object.assign(new Error('Content query failed'), { code: contentError });
    }
    return { rows: [] };
  },
});
const auth = require('../project-auth');
auth.staffAccess = (req, _res, next) => {
  req.staff = { role: 'editor' };
  req.session = { csrf: 'test-token' };
  next();
};
const app = require('../server');

function get(url) {
  return new Promise(resolve => {
    const req = new IncomingMessage(new Socket());
    req.method = 'GET';
    req.url = url;
    const res = new ServerResponse(req);
    res.end = function end(body) {
      resolve({ status: this.statusCode, body: String(body ?? '') });
      return this;
    };
    app.handle(req, res);
  });
}

test('CMS can open About and edit its text before the site photo import', async () => {
  photoError = '42P01';
  const workspace = await get('/admin/content');
  assert.equal(workspace.status, 200);
  assert.match(workspace.body, /<option value="about" selected>About<\/option>/);

  for (const code of ['42P01', '42501']) {
    photoError = code;
    const preview = await get('/admin/content/page/about/preview');
    assert.equal(preview.status, 200);
    assert.match(preview.body, /data-cms-target="intro"/);
    assert.doesNotMatch(preview.body, /\/media\/site-photos\//);
  }

  photoError = undefined;
  const imported = await get('/admin/content/page/about/preview');
  assert.equal(imported.status, 200);
  assert.match(imported.body, new RegExp('/media/site-photos/' + photoId));

  photoError = 'ECONNRESET';
  assert.equal((await get('/admin/content/page/about/preview')).status, 503);
  photoError = undefined;

  contentError = '42P01';
  const failed = await get('/admin/content/page/about/preview');
  assert.equal(failed.status, 500);
});
