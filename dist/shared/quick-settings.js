// Keep the tool's own controls as the source of truth for validation, export
// and invalidating old results. Bind only to the current (cacheable) view.
export function bindQuickSettings(root) {
  const en = document.documentElement.lang === 'en';
  const levels = en
    ? ['Smaller file', 'Balanced', 'Higher quality']
    : ['Меньше файл', 'Баланс', 'Выше качество'];

  for (const control of root.querySelectorAll('[data-choices], [data-levels]')) {
    const isLevel = control.hasAttribute('data-levels');
    const panel = control.closest('details');
    const target = control.dataset.levelTarget && root.querySelector('#' + control.dataset.levelTarget);
    const label = control.labels[0];
    const title = control.dataset.levels || label.querySelector('span')?.textContent || label.textContent;
    const group = document.createElement('div');
    group.className = 'quick-setting';
    group.dataset.setting = control.id;
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', title.trim());
    const heading = document.createElement('span');
    heading.className = 'quick-title';
    heading.textContent = title.trim();
    const row = document.createElement('div');
    row.className = 'quick-options';
    group.append(heading, row);

    const fields = [control];
    if (control.dataset.paired) fields.push(root.querySelector('#' + control.dataset.paired));
    const values = fields.map(field => field.dataset.values?.split(' ') ||
      Array.from(field.options, option => option.value));
    const buttons = values[0].map((value, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.value = value;
      button.textContent = isLevel ? levels[index] : control.options[index].textContent;
      if (isLevel) {
        const bars = document.createElement('span');
        bars.className = 'quality-bars';
        bars.setAttribute('aria-hidden', 'true');
        for (let i = 0; i < 3; i++) {
          const bar = document.createElement('i');
          if (i <= index) bar.className = 'filled';
          bars.append(bar);
        }
        button.prepend(bars);
      }
      button.addEventListener('click', () => {
        if (fields.some(field => field.disabled) || button.getAttribute('aria-pressed') === 'true') return;
        fields.forEach((field, i) => { field.value = values[i][index]; });
        control.dispatchEvent(new Event(control.matches('select') ? 'change' : 'input', { bubbles: true }));
      });
      row.append(button);
      return button;
    });

    function sync() {
      buttons.forEach((button, index) => {
        const selected = fields.every((field, i) => field.value === values[i][index]);
        button.setAttribute('aria-pressed', String(selected));
        button.disabled = fields.some(field => field.disabled);
      });
      if (target) {
        label.querySelector('output').value = control.value;
      } else if (isLevel) {
        const summary = panel.querySelector('.advanced__value');
        summary.textContent = row.querySelector('[aria-pressed="true"]') ? '' : fields.map(field =>
          field.selectedOptions ? field.selectedOptions[0].textContent : field.value
        ).join(' · ');
      }
    }
    const observer = new MutationObserver(sync);
    for (const field of fields) {
      field.addEventListener(field.matches('select') ? 'change' : 'input', sync);
      observer.observe(field, { attributes: true, attributeFilter: ['disabled'] });
    }
    sync();
    if (target) {
      target.prepend(group);
    } else if (isLevel) {
      panel.before(group);
    } else {
      label.before(group);
      label.hidden = control.hidden = true;
    }
  }
}
