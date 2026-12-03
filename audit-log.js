async function recordAudit(client, actorId, action, resourceType, resourceKey, detail = null) {
  await client.query(`
    INSERT INTO public.audit_event (actor_id, action, resource_type, resource_key, change_detail)
    VALUES ($1, $2, $3, $4, $5::jsonb)
  `, [actorId, action, resourceType, String(resourceKey), detail]);
}

module.exports = { recordAudit };
