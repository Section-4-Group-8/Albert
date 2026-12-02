function parseContact(content) {
  let info;
  try { info = JSON.parse(content); } catch { return null; }
  const strings = list => Array.isArray(list) && list.length > 0 && list.length <= 12
    && list.every(item => typeof item === 'string' && item.trim() && item.length <= 200);
  if (!info || typeof info.email !== 'string' || info.email.length > 254
      || !/^[^\s@?&#]+@[^\s@?&#]+\.[^\s@?&#]+$/.test(info.email)
      || !strings(info.phones) || !info.phones.every(phone => /^\+?[\d .()\-]+$/.test(phone) && /\d/.test(phone))
      || !strings(info.officeAddress) || !strings(info.postalAddress)) return null;
  return info;
}
module.exports = { parseContact };
