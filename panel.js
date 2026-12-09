(() => {
  const num = raw => {
    const s = String(raw ?? '').trim();
    return /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s)
      ? Number(s.replaceAll(',', '')) : NaN;
  };
  const quantitySelector = '[data-testid="quantity-input"]';
  let panel, form, unit, locationKey, mode, risk, note, outputs, fee, stop;
  const reduceSelector = 'input[type="checkbox"][aria-label="Reduce only"]';
  const isReduceOnly = () => Boolean(form?.querySelector(reduceSelector)?.checked);
  let mask;
  let previousFill = null, generation = 0, busy = false, navigated = false;
  function element(tag, parent, text) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    parent.append(el);
    return el;
  }
  function select(title, values, initial) {
    element('h3', panel, title);
    const group = element('div', panel);
    group.className = 'kpm-segments';
    group.setAttribute('role','group');
    group.setAttribute('aria-label',title);
    const state = {value: initial};
    for (const value of values) {
      const button = element('button', group, value);
      button.type = 'button';
      button.setAttribute('aria-pressed',String(value === initial));
      button.onclick = () => {
        state.value = value;
        for (const option of group.children) option.setAttribute('aria-pressed',String(option === button));
        generation++;
        if (state === mode) stop = null;
        render();
      };
    }
    return state;
  }
  function mount(container) {
    panel = element('section', container);
    panel.className = 'kpm';
    panel.setAttribute('aria-label','Position manager');
    panel.style.position = 'relative';
    mask = element('div',panel,'Reduce-only order. Position sizing is paused.');
    mask.setAttribute('role','status');
    mask.style.cssText = 'position:absolute;inset:0;z-index:1;align-items:center;justify-content:center;text-align:center;padding:16px;background:rgba(255,255,255,.95);color:#181c24;font-weight:600;display:none';
    risk = select('Risk Per Trade', ['0.25%','0.5%','1%','2%'], '0.5%');
    mode = select('Stop Loss from Clipboard', ['Off','Auto','Long','Short'], navigated ? 'Off' : 'Auto');
    note = element('small', panel);
    element('h3',panel,'Order Details');
    outputs = {};
    function field(parent, name, tag = 'output') {
      outputs[name] = element(tag, parent, '—');
      return outputs[name];
    }
    const position = element('div',panel,'Position ');
    field(position,'quantity');
    const cards = element('div',panel);
    cards.className = 'kpm-cards';
    for (const [title, key, detail] of [['Stop Loss','loss','distance'],['Margin Required','margin','usage']]) {
      const card = element('div',cards);
      element('span',card,title);
      const value = field(card,key);
      if (key === 'loss') value.style.color = '#be123c';
      field(card,detail,'small');
    }
    const feeCard = element('div',cards);
    feeCard.style.gridColumn = '1 / -1';
    element('span',feeCard,'Estimated Fee · USD (M / T)');
    field(feeCard,'fees').style.color = '#be123c';
    fee = element('small',feeCard,'Kraken estimate · —');
  }
  function displayDetails(d, quantity, distance, required, stopPrice) {
    const size = Number(quantity);
    const notional = size * d.entry;
    const usd = n => n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
    const details = {
      quantity: quantity+' '+d.asset,
      loss: '−'+usd(size*distance)+' USD',
      distance: (100*distance/d.entry).toFixed(2)+'% · '+Number(distance.toPrecision(10))+' USD · Stop '+stopPrice,
      margin: usd(required)+' USD',
      usage: (100*required/d.margin).toFixed(2)+'% · '+(notional/d.margin).toFixed(2)+'x',
      fees: '−'+usd(notional*0.0002)+' / −'+usd(notional*0.0005),
    };
    for (const [key,value] of Object.entries(details)) outputs[key].textContent = value;
  }
  function nativeFee(form) {
    for (const label of form.querySelectorAll('span, div, dt, th, label')) {
      if (label.children.length || !/^Est\.? trading fee$/i.test(label.textContent.trim())) continue;
      for (let row = label.parentElement; row && row !== form; row = row.parentElement) {
        const value = row.textContent.trim().slice(label.textContent.trim().length).trim();
        if (/^[\d,.]+\s*[A-Z][A-Z0-9]{1,9}$/.test(value)) return value;
        if (value) break;
      }
    }
    return '—';
  }
  function write(input, value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.dispatchEvent(new Event('change',{bubbles:true}));
  }
  function readForm() {
    const candidates = [...document.querySelectorAll(quantitySelector)].filter(x => x.getClientRects().length);
    if (candidates.length !== 1) return {};
    const qty = candidates[0], container = qty.closest('form > div');
    if (!container) return {};
    const f = qty.form, find = selector => f.querySelector(selector);
    const trigger = find('input[name="price"]');
    const currency = trigger?.labels?.[0]?.textContent.trim();
    const asset = find('[data-testid="quantity-label"]')?.textContent.trim().match(/^Quantity ([A-Z0-9]+)$/)?.[1];
    const stopEntry = [...f.querySelectorAll('button,[role="tab"],[role="combobox"],[aria-selected="true"]')].some(control =>
      control.getClientRects().length && control.textContent.trim().toLowerCase() === 'stop loss' &&
      control.getAttribute('aria-selected') !== 'false' && control.getAttribute('aria-pressed') !== 'false'
    );
    if (!stopEntry || currency !== 'Trigger USD' || !asset || ['USD','USDT','USDC'].includes(asset)) return {};
    const balance = find('[aria-label="Order related balance"]')?.textContent.trim().match(/^([\d.,]+)\s*USD$/);
    const lev = find('[aria-label="Custom leverage"]')?.textContent.trim().match(/^([\d.]+)x$/i);
    const side = find('[data-testid="buy-tab"][aria-selected="true"]') ? 'Long' :
      find('[data-testid="sell-tab"][aria-selected="true"]') ? 'Short' : null;
    return {f,qty,container,asset,trigger,entry:num(trigger.value),margin:num(balance?.[1]),lev:num(lev?.[1]),side};
  }
  function sync() {
    const d = readForm();
    if (locationKey !== location.href || form !== d.f || unit !== d.asset || panel && !panel.isConnected) {
      if (locationKey && locationKey !== location.href || unit && unit !== d.asset) navigated = true;
      generation++; stop = null; previousFill = null;
      panel?.remove(); panel = null;
      locationKey = location.href; form = d.f; unit = d.asset;
    }
    if (!panel && d.container) mount(d.container);
    return d;
  }
  function updateMask() {
    const paused = isReduceOnly();
    if (paused !== (mask.style.display === 'flex')) {
      generation++;
      mask.style.display = paused ? 'flex' : 'none';
      for (const child of panel.children) {
        if (child !== mask) child.inert = paused;
      }
      previousFill = null;
      stop = null;
    }
    return paused;
  }
  function clear(d,message) {
    if (previousFill && d.qty.value === previousFill) write(d.qty,'');
    previousFill = null;
    Object.values(outputs).forEach(el => el.textContent = '—');
    note.textContent = message;
  }
  function render() {
    const d = sync();
    if (!panel || updateMask()) return;
    fee.textContent = 'Kraken estimate · '+nativeFee(form);
    if (mode.value === 'Off') return clear(d,'Clipboard monitoring is off.');
    if (!(d.entry > 0) || d.trigger.getAttribute('aria-invalid') === 'true') return clear(d,'Enter a valid trigger price.');
    if (!(stop > 0) || Math.abs(stop-d.entry)/d.entry > 0.050000000001) return clear(d,'Copy a protective stop within 5% of the trigger.');
    const side = stop < d.entry ? 'Long' : 'Short';
    if (stop === d.entry || side !== d.side || !['Auto',side].includes(mode.value)) return clear(d,'Check the protective stop and selected side.');
    const step = num(d.qty.step), min = num(d.qty.min), distance = Math.abs(stop-d.entry);
    if (![step,min,d.margin,d.lev].every(n => Number.isFinite(n) && n > 0)) return clear(d,'Check available margin, leverage and quantity limits.');
    const budget = d.margin * parseFloat(risk.value)/100;
    const digits = (d.qty.step.split('.')[1] || '').length;
    const lots = Math.floor(budget / distance / step);
    if (!Number.isSafeInteger(lots) || digits > 15) return clear(d,'Unsupported quantity precision.');
    const value = (lots * step).toFixed(digits), required = Number(value)*d.entry/d.lev;
    if (Number(value) < min) return clear(d,'Quantity is below the minimum.');
    if (required > d.margin) return clear(d,'Required margin exceeds available margin.');
    if (d.qty.value !== value && num(d.qty.value) !== Number(value)) write(d.qty,value);
    previousFill = d.qty.value;
    displayDetails(d,value,distance,required,stop);
    note.textContent = side+' · '+value+' '+unit+' · Protective stop used for sizing only.';
  }
  async function poll() {
    render();
    if (busy || !panel || isReduceOnly() || mode.value === 'Off' || !document.hasFocus() || document.hidden) return;
    const d = readForm(), token = generation;
    if (!(d.entry > 0) || d.trigger.getAttribute('aria-invalid') === 'true') return;
    busy = true;
    try {
      const price = num(await navigator.clipboard.readText());
      const current = sync();
      if (isReduceOnly() || token !== generation || current.entry !== d.entry || !document.hasFocus()) return;
      if (price > 0 && Math.abs(price-d.entry)/d.entry <= 0.050000000001) {
        stop = price;
        render();
      }
    } catch {
      if (panel && !isReduceOnly() && token === generation) {stop = null; clear(d,'Clipboard unavailable. Check Firefox permissions.');}
    } finally {busy = false;}
  }
  document.addEventListener('change', event => {
    if (event.target.matches?.(reduceSelector)) render();
  }, true);
  document.addEventListener('input',event => {
    if (event.isTrusted && event.target.matches('input[name="price"]')) render();
  });
  setInterval(poll,500);
  render();
})();
