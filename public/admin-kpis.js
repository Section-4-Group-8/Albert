for (const card of document.querySelectorAll('.staff-kpi')) {
  const controls = card.querySelector('[data-kpi-controls]');
  const select = controls.querySelector('select');
  const charts = card.querySelectorAll('[data-kpi-chart]');
  function showChart() {
    for (const chart of charts) chart.hidden = chart.dataset.kpiChart !== select.value;
  }

  select.addEventListener('change', showChart);
  showChart();
  controls.hidden = false;

  card.addEventListener('click', event => {
    const bar = event.target.closest('[data-kpi-detail]');
    if (!bar) return;
    const chart = bar.closest('[data-kpi-chart]');
    const selected = chart.querySelector('[aria-pressed="true"]');
    selected?.setAttribute('aria-pressed', 'false');
    const open = selected !== bar;
    bar.setAttribute('aria-pressed', String(open));
    chart.querySelector('output').textContent = open ? bar.dataset.kpiDetail : '';
  });
}
