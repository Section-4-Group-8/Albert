(() => {
  const choices = {
    types: { donor: 'Donor', funder: 'Funder', university: 'University', business: 'Business',
      volunteer_mentor: 'Volunteer or mentor', other: 'Other' },
    status: { new: 'New', contacted: 'Contacted', in_conversation: 'In conversation',
      partner_donor: 'Partner/Donor', closed: 'Closed' },
    review: { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' },
    pillars: { education: 'Education', basic_human_needs: 'Basic Human Needs', job_creation: 'Job Creation' },
    supports: { funding: 'Funding', student_projects: 'Student projects', mentoring: 'Mentoring',
      expertise: 'Expertise', in_kind: 'In-kind' },
    giving: { 'under-100': 'Under 100', '100-499': '100–499', '500-999': '500–999',
      '1000-plus': '1,000 or more', 'prefer-not-to-say': 'Prefer not to say' },
    countries: { SB: 'Solomon Islands', AU: 'Australia', CA: 'Canada', CN: 'China', FJ: 'Fiji',
      FR: 'France', DE: 'Germany', ID: 'Indonesia', JP: 'Japan', KI: 'Kiribati', NZ: 'New Zealand',
      PG: 'Papua New Guinea', PH: 'Philippines', WS: 'Samoa', SG: 'Singapore', TO: 'Tonga',
      GB: 'United Kingdom', US: 'United States', VU: 'Vanuatu', OTHER: 'Other country' },
  };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  function options(values, selected, placeholder) {
    return (placeholder === undefined ? '' : `<option value="">${esc(placeholder)}</option>`) +
      Object.entries(values).map(([key, label]) =>
        `<option value="${esc(key)}"${key === String(selected) ? ' selected' : ''}>${esc(label)}</option>`).join('');
  }
  function checks(values, name, selected = []) {
    return Object.entries(values).map(([key, label]) =>
      `<label class="field-check"><input type="checkbox" name="${name}" value="${esc(key)}"${selected.includes(key) ? ' checked' : ''}>${esc(label)}</label>`).join('');
  }
  function attach(container, values = {}, editing = false) {
    const country = values.country_code || '';
    const knownCountry = Object.hasOwn(choices.countries, country);
    container.innerHTML = `
      <div class="fields-grid">
        <label>Inquiry type<select name="type" required>${options(choices.types, values.inquiry_type, 'Choose a type')}</select></label>
        <label>Full name<input name="name" autocomplete="name" maxlength="120" required value="${esc(values.name)}"></label>
        <label>Email address<input name="email" type="email" autocomplete="email" maxlength="254" required ${editing ? 'readonly' : ''} value="${esc(values.email)}"></label>
        <label>Phone <span>(optional)</span><input name="phone" type="tel" autocomplete="tel" maxlength="40" value="${esc(values.phone)}"></label>
        <label>Organization <span>(if applicable)</span><input name="organization" autocomplete="organization" maxlength="160" value="${esc(values.organization_name)}"></label>
        <label>Role in the organization<input name="organizationRole" autocomplete="organization-title" maxlength="100" value="${esc(values.organization_role)}"></label>
        <label>Country<select name="country" required>${options(choices.countries, country && !knownCountry ? 'OTHER' : country, 'Choose a country')}</select></label>
        <label data-country-extra hidden>Two-letter country code<input name="countryOther" pattern="[A-Za-z]{2}" maxlength="2" value="${esc(knownCountry ? '' : country)}"></label>
        <label>State or province <span>(if applicable)</span><input name="region" autocomplete="address-level1" list="province-choices" maxlength="80" value="${esc(values.subdivision_code)}"></label>
        <datalist id="province-choices"></datalist>
      </div>
      <div class="fields-grid" data-university hidden>
        <label>University<input name="university" maxlength="160" value="${esc(values.university_name)}"></label>
        <label>Program<input name="program" maxlength="160" value="${esc(values.program_name)}"></label>
      </div>
      <label data-giving hidden>Approximate giving range (USD)
        <select name="giving">${options(choices.giving, values.giving_range, 'Choose a range')}</select>
      </label>
      <fieldset class="inline-choice"><legend>Pillars of interest</legend>${checks(choices.pillars, 'pillars', values.pillars)}</fieldset>
      <fieldset class="inline-choice"><legend>Type of support</legend>${checks(choices.supports, 'supports', values.supports)}</fieldset>
      <label>Message<textarea name="message" required rows="5" maxlength="4000">${esc(values.message)}</textarea></label>
      ${editing ? '' : `<label class="field-check"><input type="checkbox" name="newsletter">Send me SRCA updates.</label>
        <label class="field-check"><input type="checkbox" name="consent" required>I agree that SRCA may contact me about this inquiry.</label>`}`;

    const input = name => container.querySelector('[name="' + name + '"]');
    const provinces = container.querySelector('datalist');
    function toggle() {
      const type = input('type').value;
      const country = input('country').value;
      const university = type === 'university';
      const donor = type === 'donor' || type === 'funder';
      container.querySelector('[data-university]').hidden = !university;
      container.querySelector('[data-giving]').hidden = !donor;
      container.querySelector('[data-country-extra]').hidden = country !== 'OTHER';
      input('university').required = university;
      input('program').required = university;
      input('giving').required = donor;
      input('countryOther').required = country === 'OTHER';
      input('organizationRole').required = Boolean(input('organization').value.trim());
      provinces.innerHTML = country === 'SB' ? [
        'Central', 'Choiseul', 'Guadalcanal', 'Honiara', 'Isabel', 'Makira-Ulawa', 'Malaita',
        'Rennell and Bellona', 'Temotu', 'Western',
      ].map(name => `<option value="${name}"></option>`).join('') : '';
    }
    container.addEventListener('input', toggle);
    toggle();
  }

  function read(form, editing = false) {
    const fields = new FormData(form);
    const values = Object.fromEntries(fields);
    if (values.country === 'OTHER') values.country = values.countryOther;
    values.pillars = fields.getAll('pillars');
    values.supports = fields.getAll('supports');
    values.consent = editing || fields.has('consent');
    values.newsletter = fields.has('newsletter');
    if (!values.pillars.length || !values.supports.length) {
      throw new Error('Choose at least one pillar of interest and one type of support.');
    }
    return values;
  }
  window.srcaFields = { choices, esc, options, checks, attach, read };
})();

