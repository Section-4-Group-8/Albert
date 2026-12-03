(() => {
  const select = document.querySelector('[data-audit-timezone]');
  const note = document.getElementById('audit-timezone-note');
  if (!select || !note) return;

  const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (deviceZone) {
    let deviceOption = [...select.options].find(option => option.value === deviceZone);
    if (!deviceOption) {
      deviceOption = new Option(`This device (${deviceZone})`, deviceZone);
      select.insertBefore(deviceOption, select.firstChild);
    } else {
      deviceOption.textContent = `This device (${deviceZone})`;
    }
    if (select.dataset.deviceDefault === 'true') select.value = deviceZone;
  }

  function updateTimes() {
    const zone = select.value;
    try {
      const formatter = new Intl.DateTimeFormat(undefined, {
        year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
        timeZoneName: 'short', timeZone: zone,
      });
      document.querySelectorAll('[data-audit-time]').forEach(element => {
        const date = new Date(element.dateTime);
        if (Number.isFinite(+date)) element.textContent = formatter.format(date);
      });
      note.textContent = `Times and date filters use ${zone}.`;
    } catch {
      note.textContent = 'Times are shown in Solomon Islands time. Choose a valid time zone to filter by date.';
    }
  }

  select.addEventListener('change', updateTimes);
  updateTimes();
})();
