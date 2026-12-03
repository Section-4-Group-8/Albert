const { getPool } = require('./db');

// A response is due after five complete Solomon Islands business days. Count
// weekdays starting the day after receipt; weekends do not count as workdays.
async function listOverdue(ownerId) {
  const { rows } = await getPool().query(`
    SELECT i.inquiry_id, i.inquiry_type, i.submitted_at,
           to_char(receipt.received_on, 'YYYY-MM-DD') AS received_on,
           to_char(due.due_on, 'YYYY-MM-DD') AS due_on,
           c.name, c.email_display AS email,
           r.organization_name, r.status, owner.email_display AS owner_email
    FROM public.inquiry i
    JOIN public.contact c USING (contact_id)
    JOIN public.crm_record r USING (crm_record_id)
    LEFT JOIN public.staff_user owner ON owner.staff_id = r.owner_id
    CROSS JOIN LATERAL (
      SELECT (i.submitted_at AT TIME ZONE 'Pacific/Guadalcanal')::date AS received_on
    ) receipt
    CROSS JOIN LATERAL (
      SELECT max(receipt.received_on + d.n) AS due_on
      FROM generate_series(1, 7) AS d(n)
      WHERE extract(isodow FROM receipt.received_on + d.n) < 6
    ) due
    WHERE r.status <> 'closed' AND i.crm_archived_at IS NULL
      AND ($1::bigint IS NULL OR r.owner_id = $1)
      AND (now() AT TIME ZONE 'Pacific/Guadalcanal')::date > due.due_on
      AND extract(isodow FROM (now() AT TIME ZONE 'Pacific/Guadalcanal')::date) < 6
      AND NOT EXISTS (
        SELECT 1 FROM public.inquiry_response response
        WHERE response.response_kind = 'staff_reply'
          AND ((response.inquiry_id=i.inquiry_id AND response.sent_at >= i.submitted_at) OR EXISTS (
            SELECT FROM public.inquiry duplicate
            WHERE duplicate.inquiry_id=response.inquiry_id AND duplicate.merged_into=i.inquiry_id
          ))
      )
    ORDER BY i.submitted_at, i.inquiry_id
    LIMIT 100
  `, [ownerId]);
  return rows;
}

module.exports = { listOverdue };
