const { httpError } = require('./site-data');

// Only database-loaded staff roles belong here. Never accept a role from a form,
// query string, Cognito self-registration, or a cached session role.
const permissions = Object.freeze({
  'portal.read': ['admin', 'editor', 'viewer'],
  'field.access': ['admin', 'field_staff'],
  'field.delete': ['admin'],
  'visits.read': ['admin', 'editor', 'viewer', 'field_staff'],
  'visits.create': ['admin', 'field_staff'],
  'visits.review': ['admin', 'editor'],
  'photos.withdraw': ['admin'],
  'office.read': ['admin', 'editor', 'viewer'],
  'inquiries.read': ['admin', 'editor'],
  'university.read': ['admin', 'editor', 'viewer'],
  'university.review': ['admin', 'editor'],
  // These actions approve budgets / record funding, so retain admin-only access.
  'university.manage': ['admin'],
  'crm.read': ['admin', 'editor', 'viewer'],
  'crm.manage': ['admin', 'editor'],
  'crm.delete': ['admin'],
  'crm.export': ['admin'],
  'crm.ai': ['admin'],
  'newsletter.manage': ['admin', 'editor'],
  'records.manage': ['admin', 'editor'],
  'records.read': ['admin', 'editor', 'viewer'],
  'content.read': ['admin', 'editor', 'viewer'],
  'content.edit': ['admin', 'editor'],
  'content.publish': ['admin', 'editor'],
  'content.unpublish': ['admin'],
  'staff.manage': ['admin'],
  'audit.read': ['admin'],
});

// Routes use named permissions so role rules can be shared by the admin portal, CRM, and field
// app.
function can(staff, permission) {
  return Object.hasOwn(permissions, permission)
    && permissions[permission].includes(staff?.role);
}

function requirePermission(permission) {
  if (!Object.hasOwn(permissions, permission)) throw new Error('Unknown staff permission: ' + permission);
  return (req, _res, next) => {
    if (!can(req.staff, permission)) throw httpError(403, 'Your staff role does not allow this action.');
    next();
  };
}

// A recorder ID scopes visit queries to the signed-in staff member. A null value allows the full
// list.
function visitRecorder(staff) {
  if (!can(staff, 'visits.read')) throw httpError(403, 'An authorized staff role is required.');
  // A missing field-staff id must never become an unrestricted SQL NULL filter.
  if (staff.role === 'field_staff') {
    if (!/^[1-9]\d*$/.test(String(staff.staff_id))) throw httpError(403, 'An active staff account is required.');
    return staff.staff_id;
  }
  return null;
}

module.exports = { can, requirePermission, visitRecorder };
