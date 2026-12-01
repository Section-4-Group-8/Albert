(() => {
  const reviewer = Boolean(document.querySelector('[data-project-review]'));
  const records = document.querySelector('#project-records');
  const status = document.querySelector('.project-status');
  const application = document.querySelector('#apply');
  const storageKey = 'srca-university-project-demo-v1';
  const milestones = [
    { title: 'Pilot plan', amount: 1000 },
    { title: 'Prototype and field test', amount: 1500 },
    { title: 'Final results', amount: 2500 },
  ];
  const criteria = ['Community impact', 'Fit with local conditions', 'Sustainability and jobs', 'Feasibility of SRCA support'];
  const currency = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });

  function element(tag, content) {
    const node = document.createElement(tag);
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function readApplications() {
    return JSON.parse(localStorage.getItem(storageKey) || '[]');
  }

  function update(change, message) {
    try {
      const applications = readApplications();
      if (!change(applications)) {
        status.textContent = 'This record changed in another tab. Review its latest status below.';
        render();
        return false;
      }
      localStorage.setItem(storageKey, JSON.stringify(applications));
    } catch {
      status.textContent = 'Browser storage is unavailable. Your changes could not be saved.';
      return false;
    }
    render();
    status.textContent = message;
    return true;
  }

  function updateRecord(id, change, message) {
    return update(applications => {
      const record = applications.find(item => item.id === id);
      return record && change(record);
    }, message);
  }

  function form(buttonText, submit) {
    const node = element('form');
    node.className = 'project-form';
    const button = element('button', buttonText);
    button.className = 'button';
    button.type = 'submit';
    node.append(button);
    node.addEventListener('submit', event => {
      event.preventDefault();
      submit(new FormData(node));
    });
    return node;
  }

  function field(node, text, control) {
    const label = element('label', text);
    control.required = true;
    label.append(control);
    node.insertBefore(label, node.lastElementChild);
  }

  function reviewForm(record) {
    const node = form('Save review', values => {
      const scores = criteria.map((_, index) => Number(values.get('score-' + index)));
      const decision = values.get('decision');
      if (scores.some(score => !Number.isInteger(score) || score < 1 || score > 5)) return;
      updateRecord(record.id, item => {
        if (item.decision !== 'Submitted') return false;
        item.scores = scores;
        item.decision = decision;
        return true;
      }, 'Review saved.');
    });
    criteria.forEach((criterion, index) => {
      const input = element('input');
      input.name = 'score-' + index;
      input.type = 'number';
      input.min = 1;
      input.max = 5;
      field(node, criterion + ' (1 = low, 5 = high)', input);
    });
    const choice = element('select');
    choice.name = 'decision';
    for (const [value, label] of [['', 'Choose a decision'], ['Approved', 'Approve'], ['Declined', 'Decline']]) {
      const option = element('option', label);
      option.value = value;
      choice.append(option);
    }
    field(node, 'Decision', choice);
    return node;
  }

  function milestoneList(record) {
    const list = element('ol');
    list.className = 'project-milestones';
    const current = record.milestones.findIndex(entry => !entry.released);
    milestones.forEach(({ title, amount }, index) => {
      const entry = record.milestones[index];
      const item = element('li');
      item.append(element('h4', title + ' · SBD ' + currency.format(amount)));
      item.append(element('p', entry.released ? 'Demo funding released' : entry.report ? 'Report awaiting review' : index === current ? 'Ready for progress report' : 'Pending earlier milestones'));
      if (entry.report) {
        const details = element('details');
        details.append(element('summary', 'Read progress report'), element('p', entry.report));
        item.append(details);
      }
      if (index === current && reviewer && entry.report) {
        item.append(form('Accept report and record demo release', () => {
          updateRecord(record.id, latest => {
            const target = latest.milestones[index];
            if (!target.report || target.released) return false;
            target.released = true;
            return true;
          }, 'Report accepted and simulated funding release recorded.');
        }));
      }
      if (index === current && !reviewer && !entry.report) {
        const node = form('Save progress report', values => {
          const report = String(values.get('report')).trim();
          if (!report) {
            status.textContent = 'Enter progress report details first.';
            return;
          }
          updateRecord(record.id, latest => {
            if (latest.milestones[index].report) return false;
            latest.milestones[index].report = report;
            return true;
          }, 'Progress report saved for review.');
        });
        const report = element('textarea');
        report.name = 'report';
        report.rows = 4;
        report.maxLength = 3000;
        field(node, 'Progress, results, and next steps', report);
        item.append(node);
      }
      list.append(item);
    });
    return list;
  }

  function render() {
    let applications;
    try {
      applications = readApplications();
    } catch {
      status.textContent = 'Demo applications could not be loaded from browser storage.';
      return;
    }
    records.replaceChildren();
    if (!applications.length) {
      records.append(element('p', 'No demo applications yet. Submit a team application on the project board to begin.'));
    }
    for (const record of applications) {
      const card = element('article');
      card.className = 'project-record';
      card.append(element('h3', record.team), element('p', record.university + ' · ' + record.project), element('p', record.decision));
      const proposal = element('details');
      proposal.append(element('summary', 'Read proposal'), element('p', record.proposal));
      card.append(proposal);
      if (record.scores) {
        const total = record.scores.reduce((sum, score) => sum + score, 0);
        const scores = element('details');
        const breakdown = element('ul');
        criteria.forEach((criterion, index) => breakdown.append(element('li', criterion + ' · ' + record.scores[index] + '/5')));
        scores.append(element('summary', 'Rubric score ' + total + '/20'), breakdown);
        card.append(scores);
      }
      if (reviewer && record.decision === 'Submitted') card.append(reviewForm(record));
      if (record.decision === 'Approved') card.append(milestoneList(record));
      records.append(card);
    }
  }

  if (application) {
    const project = application.elements.namedItem('project');
    document.querySelectorAll('[data-project]').forEach(link => {
      link.addEventListener('click', () => {
        project.value = link.dataset.project;
        project.focus({ preventScroll: true });
      });
    });
    application.addEventListener('submit', event => {
      event.preventDefault();
      const values = new FormData(application);
      const team = String(values.get('team')).trim();
      const university = String(values.get('university')).trim();
      const proposal = String(values.get('proposal')).trim();
      if (!team || !university || !proposal) {
        status.textContent = 'Enter a team name, university, and proposal before submitting.';
        return;
      }
      const saved = update(applications => {
        applications.unshift({
          id: crypto.randomUUID(),
          team,
          university,
          proposal,
          project: project.selectedOptions[0].textContent,
          decision: 'Submitted',
          milestones: milestones.map(() => ({ report: '', released: false })),
        });
        return true;
      }, 'Demo application saved for rubric review.');
      if (saved) application.reset();
    });
  }
  window.addEventListener('storage', event => {
    if (event.key === storageKey) render();
  });
  render();
})();
