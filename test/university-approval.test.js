const { test } = require('node:test');
const assert = require('node:assert/strict');

test('a decision during approval audits the saved scores and creates one milestone', async t => {
  const siteData = require('../site-data');
  const queries = [];
  const client = {
    async query(text, params) {
      queries.push({ text, params });
      if (text.includes('status FROM application')) return { rows: [{ opportunity_id: '1', status: 'submitted' }] };
      if (text.includes('FROM application_review r')) {
        return { rows: [{ application_review_id: '7', criterion_count: 4 }] };
      }
      if (text.includes('INSERT INTO milestone')) return { rows: [{ milestone_id: '9' }] };
      return { rows: [] };
    },
  };
  t.mock.method(siteData, 'transaction', async callback => callback(client));
  const { recordReview } = require('../university-data');
  await recordReview('3', '5', {
    decision: 'approved', latestReview: '7', currency: 'SBD',
    milestoneDeliverable: 'Pilot', milestoneDue: '', milestoneAmount: '150.00',
  });

  const milestones = queries.filter(query => query.text.includes('INSERT INTO milestone'));
  assert.equal(milestones.length, 1);
  assert.deepEqual(milestones[0].params, ['3', 1, 'Pilot', null, '150.00', 'SBD']);
  const audit = queries.find(query => query.text.includes('INSERT INTO public.audit_event'));
  assert.equal(audit.params[1], 'university_application_reviewed');
  assert.deepEqual(audit.params[4], {
    decision: 'approved', approved_amount: '150.00', currency: 'SBD',
    rubric_criteria_count: 4, milestones_created: 1,
  });
});

