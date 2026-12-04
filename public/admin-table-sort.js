(() => {
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

  // Prefer a machine-readable sort value or date so display formatting does not affect the order.
  function sortValue(row, index) {
    const cell = row.cells[index];
    return cell.dataset.sortValue ?? cell.querySelector('time[datetime]')?.dateTime ?? cell.textContent.trim();
  }

  function enhanceTables(container) {
    for (const table of container.querySelectorAll('table')) {
      const headers = Array.from(table.tHead?.rows[0]?.cells ?? []);
      const body = table.tBodies[0];
      if (!body || !headers.length || table.hasAttribute('data-sort-ready')) continue;
      table.setAttribute('data-sort-ready', '');

      for (const header of headers) {
        if (header.hasAttribute('data-no-sort')) continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'staff-sort-button';
        const arrow = document.createElement('span');
        arrow.className = 'staff-sort-arrow';
        arrow.setAttribute('aria-hidden', 'true');
        button.append(header.textContent.trim(), arrow);
        header.replaceChildren(button);
        button.addEventListener('click', () => {
          const descending = header.getAttribute('aria-sort') === 'ascending';
          table.tHead.querySelector('[aria-sort]')?.removeAttribute('aria-sort');
          header.setAttribute('aria-sort', descending ? 'descending' : 'ascending');

          const rows = Array.from(body.rows, row => ({ row, value: sortValue(row, header.cellIndex) }));
          rows.sort((a, b) => descending ? collator.compare(b.value, a.value) : collator.compare(a.value, b.value));
          body.append(...rows.map(({ row }) => row));
        });
      }
    }
  }

  enhanceTables(document);

  const crmResults = document.getElementById('crm-results');
  if (crmResults) {
    new MutationObserver(() => enhanceTables(crmResults)).observe(crmResults, { childList: true });
  }
})();
