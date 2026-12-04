const { escapeHtml: h } = require('./site-data');

const number = new Intl.NumberFormat('en-SB');
const share = new Intl.NumberFormat('en-SB', { style: 'percent', maximumFractionDigits: 1 });
const monthLabel = new Intl.DateTimeFormat('en-SB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const calendar = new Intl.DateTimeFormat('en-SB', {
  year: 'numeric', month: 'numeric', timeZone: 'Pacific/Guadalcanal',
});

// Fill missing month buckets so charts preserve the calendar timeline when there was no activity.
function recentMonths(buckets) {
  const now = Object.fromEntries(calendar.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  const counts = new Map(buckets.map(({ bucket, count }) => [bucket, count]));
  return Array.from({ length: 12 }, (_, index) => {
    const month = new Date(Date.UTC(Number(now.year), Number(now.month) - 12 + index, 1));
    return { label: monthLabel.format(month), count: counts.get(month.toISOString().slice(0, 7)) ?? '0' };
  });
}

function categories(buckets, labels) {
  const counts = new Map(buckets.map(({ bucket, count }) => [bucket, count]));
  return Object.entries(labels).map(([key, label]) => ({ label, count: counts.get(key) ?? '0' }));
}

function chart(id, title, rows, description = '') {
  const counts = rows.map(row => BigInt(row.count));
  const total = counts.reduce((sum, count) => sum + count, 0n);
  const max = counts.reduce((highest, count) => count > highest ? count : highest, 0n);
  return `<section class="staff-kpi-chart staff-stack" data-kpi-chart="${id}" aria-labelledby="${id}-title">
    <h2 id="${id}-title">${h(title)}</h2>
    ${description ? `<p>${h(description)}</p>` : ''}
    ${total === 0n ? '<p>No records in this view.</p>' : `<ul class="staff-kpi-bars">${rows.map(({ label }, index) => {
      const count = counts[index];
      const width = Number(count * 10000n / max) / 100;
      const detail = `${label} — ${number.format(count)} of ${number.format(total)} (${share.format(Number(count) / Number(total))})`;
      return `<li><button type="button" class="staff-kpi-bar" aria-pressed="false" data-kpi-detail="${h(detail)}" title="${h(detail)}">
        <span>${h(label)}</span><span class="staff-kpi-track" aria-hidden="true"><span style="width:${width}%"></span></span>
        <strong>${number.format(count)}</strong></button></li>`;
    }).join('')}</ul><output class="staff-kpi-detail" aria-live="polite"></output>`}
  </section>`;
}

function card(id, title, total, views) {
  return `<details class="staff-panel staff-kpi">
    <summary><span class="staff-kpi-title">${h(title)}</span><span class="staff-count">${number.format(total)}</span>
      <span class="staff-kpi-cue">View breakdown</span><span class="staff-kpi-cue staff-kpi-cue-open">Hide breakdown</span></summary>
    <div class="staff-kpi-body staff-stack">
      <div class="staff-field" data-kpi-controls hidden><label for="${id}-view">Chart view</label>
        <select id="${id}-view">${views.map(([key, label]) => `<option value="${id}-${key}">${h(label)}</option>`).join('')}</select>
      </div>
      ${views.map(([key, label, rows, description]) => chart(`${id}-${key}`, label, rows, description)).join('')}
    </div>
  </details>`;
}

function renderKpis({ inquiries, visits, breakdowns }) {
  const inquiryViews = breakdowns.inquiries;
  const visitViews = breakdowns.visits;
  return `<p>All-time totals</p><div class="staff-grid staff-kpi-grid">
    ${card('inquiries', 'Inquiry form submissions', inquiries, [
      ['type', 'Inquiries by type', categories(inquiryViews.type, {
        donor: 'Donor', funder: 'Funder', university: 'University', business: 'Business',
        volunteer_mentor: 'Volunteer or mentor', other: 'Other',
      })],
      ['month', 'Inquiries over time', recentMonths(inquiryViews.month), 'Submissions by month for the last 12 calendar months, including this month.'],
    ])}
    ${card('visits', 'Visits logged', visits, [
      ['type', 'Visits by entry type', categories(visitViews.type, {
        visit: 'Project visit', people_served: 'People served', business_metrics: 'Business metrics',
      })],
      ['month', 'Visits over time', recentMonths(visitViews.month), 'Entries by visit date for the last 12 calendar months, including this month.'],
      ['status', 'Visits by review status', categories(visitViews.status, {
        pending: 'Pending', approved: 'Approved', rejected: 'Rejected',
      })],
    ])}
  </div>`;
}

module.exports = { renderKpis };
