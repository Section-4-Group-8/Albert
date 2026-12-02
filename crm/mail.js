const { transaction } = require('./rules');

function startMail(getPool, env) {
  if (!env.CRM_MAIL_FROM) return;
  let client;
  let SendEmailCommand;
  try {
    const sdk = require('@aws-sdk/client-sesv2');
    client = new sdk.SESv2Client({ region: env.AWS_REGION || 'ap-southeast-2', maxAttempts: 1 });
    SendEmailCommand = sdk.SendEmailCommand;
  } catch {
    console.error('CRM email paused. Install @aws-sdk/client-sesv2 to deliver queued messages.');
    return;
  }
  let busy = false;
  const origin = (env.SRCA_SITE_ORIGIN || env.CRM_ORIGIN)?.replace(/\/$/, '');
  async function takeNext() {
    return transaction(getPool(), async db => {
      const { rows } = await db.query(
        `SELECT o.*, u.role AS owner_role, (u.active AND r.owner_id=o.owner_id AND u.email_normalized=o.recipient) AS owner_is_current
         FROM public.crm_email_outbox o JOIN public.inquiry i USING(inquiry_id)
         JOIN public.crm_record r USING(crm_record_id) LEFT JOIN public.staff_user u ON u.staff_id=o.owner_id
         WHERE o.sent_at IS NULL AND o.cancelled_at IS NULL AND o.attempt_count < 8
           AND (i.crm_archived_at IS NULL OR o.receipt_text IS NOT NULL) AND o.next_attempt_at <= now()
         ORDER BY o.next_attempt_at,o.email_id LIMIT 1 FOR UPDATE OF o SKIP LOCKED`
      );
      const item = rows[0];
      if (!item) return false;
      if (item.kind === 'owner_notification' && !item.owner_is_current) {
        await db.query('UPDATE public.crm_email_outbox SET cancelled_at=now() WHERE email_id=$1', [item.email_id]);
        return true;
      }
      const acknowledgement = item.kind === 'acknowledgment';
      const subject = item.receipt_text ? 'Your SRCA university project inquiry'
        : acknowledgement ? 'SRCA received your inquiry' : 'An SRCA inquiry was assigned to you';
      const canOpenCrm = !acknowledgement && item.owner_role === 'admin';
      const body = acknowledgement
        ? item.receipt_text || 'Thank you for contacting Solomon Rise & Care Association. Our team received your inquiry and will follow up.'
        : 'An SRCA inquiry has been assigned to you. ' + (canOpenCrm
          ? 'Sign in to the staff portal to review it.'
          : 'Contact an SRCA administrator for the details.');
      try {
        await client.send(new SendEmailCommand({
          FromEmailAddress: env.CRM_MAIL_FROM,
          Destination: { ToAddresses: [item.recipient] },
          Content: { Simple: {
            Subject: { Data: subject, Charset: 'UTF-8' },
            Body: { Text: { Data: origin && canOpenCrm ? body + '\n\n' + origin + '/admin/crm' : body, Charset: 'UTF-8' } },
          } },
        }), { abortSignal: AbortSignal.timeout(5000) });
      } catch (error) {
        await db.query(
          `UPDATE public.crm_email_outbox SET attempt_count=attempt_count+1,
             next_attempt_at=now() + least(360, 5 * power(2, attempt_count)) * interval '1 minute'
           WHERE email_id=$1`, [item.email_id]
        );
        console.error('CRM email attempt failed:', error.name);
        return true;
      }
      await db.query('UPDATE public.crm_email_outbox SET sent_at=now() WHERE email_id=$1', [item.email_id]);
      if (acknowledgement) {
        await db.query(
          "INSERT INTO public.inquiry_response (inquiry_id,response_kind,sent_at) VALUES ($1,'acknowledgment',now())",
          [item.inquiry_id]
        );
      }
      return true;
    });
  }
  async function processQueue() {
    if (busy) return;
    busy = true;
    try {
      for (let count = 0; count < 6; count += 1) if (!(await takeNext())) break;
    } catch (error) {
      console.error('CRM email queue unavailable:', error.code || error.name);
    } finally {
      busy = false;
    }
  }
  setInterval(() => {
    Promise.resolve().then(() => getPool().query('DELETE FROM public.crm_request_limit WHERE expires_at < now()'))
      .catch(error => console.error('CRM rate limit cleanup failed:', error.code || error.name));
  }, 3600000).unref();
  setInterval(processQueue, 30000).unref();
  void processQueue();
}

module.exports = { startMail };

