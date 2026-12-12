/* User interface. All file content is inserted with textContent, never as HTML. */
(function () {
  'use strict';

  var csv = window.CsvAnonymizerCsv;
  var tf = window.CsvAnonymizerTransform;

  var MAX_BYTES = 50 * 1024 * 1024;
  var PREVIEW_ROWS = 50;
  var CHUNK = 5000;
  var METHODS = { fake: 'Consistent fake', mask: 'Mask', fixed: 'Fixed value', random: 'Random' };
  var METHOD_HELP = {
    fake: 'The same original always gets the same replacement, in every column using this preset.',
    mask: 'Part of the original stays readable. Values too short to mask safely are hidden completely.',
    fixed: 'Leave this blank to clear the column.',
    random: 'Each row gets its own value, so repeated originals no longer match.'
  };
  var SAMPLE = 'customer_id,full_name,email,phone,address,plan,notes\n' +
    'AC-1041,Maria Lopez,maria.lopez@acme.test,(212) 555-7788,"14 Elm Road, Boston 02118",Pro,"Prefers email, not phone"\n' +
    'AC-1042,James O\'Neill,j.oneill@northwind.test,+44 20 7946 0958,"Flat 3, 22 Baker Row, London",Basic,"Said ""call after 5pm"""\n' +
    'AC-1043,Zoë Müller,zoe.mueller@globex.test,+49 30 901820,"Lindenstraße 8\n10969 Berlin",Pro,Renewal due in May\n' +
    'AC-1044,Maria Lopez,maria.lopez@acme.test,(212) 555-7788,"14 Elm Road, Boston 02118",Basic,Second account\n' +
    'AC-1045,佐藤 花子,hanako@initech.test,+81 3 5550 1234,"1-2-3 Chiyoda, Tokyo",Enterprise,\n' +
    'AC-1046,Amina Yusuf,amina.yusuf@umbrella.test,,"90 Harbour View, Mombasa",Pro,No phone on file\n';

  var state = null;    // { doc, engine, columns } for the loaded file
  var busy = false;    // loading or exporting

  function $(id) { return document.getElementById(id); }

  /** Create an element: el('p', { className: 'x' }, 'text', child, ...) */
  function el(tag, props) {
    var node = Object.assign(document.createElement(tag), props);
    for (var i = 2; i < arguments.length; i++) if (arguments[i] != null) node.append(arguments[i]);
    return node;
  }
  function plural(n, word) { return n.toLocaleString() + ' ' + word + (n === 1 ? '' : 's'); }
  function pause() { return new Promise(function (r) { setTimeout(r, 0); }); }
  function listNames(cols) {
    var names = cols.slice(0, 6).map(function (c) { return c.label; }).join(', ');
    return cols.length > 6 ? names + ' and ' + (cols.length - 6) + ' more' : names;
  }

  /* ---------- views and messages ---------- */

  function show(view) {
    ['empty', 'loading', 'work'].forEach(function (v) { $('view-' + v).hidden = v !== view; });
  }
  function showAlert(kind, title, text) {
    $('alert').className = 'alert alert-' + kind;
    $('alert-title').textContent = title;
    $('alert-text').textContent = text;
    $('alert').hidden = false;
    $('alert').scrollIntoView({ block: 'nearest' });
  }
  function hideAlert() { $('alert').hidden = true; }

  /* ---------- loading ---------- */

  async function loadFile(file) {
    if (busy) return;
    hideAlert();
    if (!/\.csv$/i.test(file.name)) {
      showAlert('error', 'This file type is not supported',
        '“' + file.name + '” is not a .csv file. If it is a spreadsheet, save it as “CSV UTF-8” first.');
      return;
    }
    if (file.size > MAX_BYTES) {
      showAlert('error', 'This file is too large',
        'It is ' + formatSize(file.size) + ' and the limit is 50 MB. Split it into smaller files and try again.');
      return;
    }
    busy = true;
    $('loading-name').textContent = file.name;
    show('loading');
    try {
      await new Promise(function (r) { setTimeout(r, 30); }); // let the loading state paint
      var buffer;
      try {
        buffer = await file.arrayBuffer();
      } catch (e) {
        throw new csv.CsvError('This file could not be read', 'It may have been moved, deleted or locked by another program. Choose it again.');
      }
      openDocument(csv.parse(csv.decode(buffer)), file.name, file.size);
    } catch (e) {
      state = null;
      show('empty');
      if (e instanceof csv.CsvError) showAlert('error', e.title, e.message);
      else {
        console.error(e);
        showAlert('error', 'This file could not be opened', 'Your browser may have run out of memory. Close other tabs or try a smaller file.');
      }
    } finally {
      busy = false;
      $('file').value = ''; // so the same file can be chosen again
    }
  }

  function formatSize(bytes) {
    if (bytes < 1024) return plural(bytes, 'byte');
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  function openDocument(doc, name, size) {
    var sampleRows = doc.rows.slice(0, 100);
    state = {
      doc: doc,
      engine: tf.createEngine(),
      columns: doc.headers.map(function (header, i) {
        var type = tf.suggest(header, sampleRows.map(function (r) { return csv.value(r[i]); }));
        return {
          index: i,
          label: header.trim() || 'Column ' + (i + 1),
          suggested: type,
          selected: false,
          cfg: tf.defaultConfig(type || 'generic'),
          result: [] // new values, filled from the first row down as needed
        };
      })
    };

    $('file-name').textContent = name;
    $('file-meta').textContent = [plural(doc.rows.length, 'row'), plural(doc.headers.length, 'column'),
      doc.delimiterName + '-separated', formatSize(size)].join(' · ');
    $('filename').value = name.replace(/\.csv$/i, '') + '-anonymized.csv';
    $('keep-empty').checked = true;
    document.querySelector('input[name=view][value=result]').checked = true;
    document.querySelector('input[name=formulas][value=protect]').checked = true;
    clearExportMessages();

    renderColumns();
    refresh();
    show('work');
    $('table-scroll').scrollTo(0, 0);
    $('column-list').scrollTo(0, 0);
    $('file-name').focus();

    // The header row is not anonymized, so real data there would leak.
    if (doc.headers.some(function (h) { return /\S+@\S+\.\S+/.test(h) || /^[+(]?\d[\d\s().-]{5,}$/.test(h.trim()); })) {
      showAlert('info', 'The first row looks like data, not column names',
        'The first row is treated as a header and is not anonymized. If your file has no header, add one before anonymizing it.');
    }
  }

  function reset() {
    if (busy) return;
    state = null;
    $('column-list').textContent = '';
    $('preview').textContent = '';
    $('file-name').textContent = '';
    $('filename').value = '';
    $('file').value = '';
    hideAlert();
    show('empty');
    $('choose').focus();
  }

  /* ---------- transforming ---------- */

  /** True when the export should neutralize spreadsheet formulas. */
  function protecting() { return document.querySelector('input[name=formulas]:checked').value === 'protect'; }

  function selectedColumns() { return state.columns.filter(function (c) { return c.selected; }); }

  /**
   * Make sure rows [0, end) of a column are transformed. Results are kept, so
   * the exported file contains exactly the values shown in the preview.
   */
  function fill(col, end) {
    var keepEmpty = $('keep-empty').checked;
    for (var r = col.result.length; r < end; r++) {
      col.result.push(state.engine.apply(csv.value(state.doc.rows[r][col.index]), col.cfg, keepEmpty));
    }
  }

  /* ---------- column list ---------- */

  function renderColumns() {
    $('column-list').replaceChildren.apply($('column-list'), state.columns.map(renderColumn));
  }

  function renderColumn(col) {
    var box = el('input', { type: 'checkbox', checked: col.selected });
    var item = el('li', { className: col.selected ? 'is-selected' : '' },
      el('label', { className: 'check col-toggle' }, box,
        el('span', { className: 'col-name' }, col.label),
        col.suggested && !col.selected
          ? el('span', { className: 'col-hint' }, 'Looks like ' + tf.PRESETS[col.suggested].label.toLowerCase()) : null));

    box.addEventListener('change', function () {
      col.selected = box.checked;
      col.result = [];
      var next = rerenderColumn(col, item);
      next.querySelector('input').focus({ preventScroll: true });
      refresh();
    });
    if (col.selected) item.append(renderSettings(col, item));
    return item;
  }

  function rerenderColumn(col, item) {
    var next = renderColumn(col);
    item.replaceWith(next);
    return next;
  }

  function renderSettings(col, item) {
    var cfg = col.cfg, id = 'col-' + col.index + '-';
    var box = el('div', { className: 'settings' });
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Settings for ' + col.label);

    function changed() { col.result = []; refresh(); }
    function field(key, label, control, full) {
      control.id = id + key;
      box.append(el('div', { className: 'field' + (full ? ' full' : '') }, el('label', { htmlFor: control.id }, label), control));
    }
    function select(key, label, options, onChange, full) {
      var s = el('select');
      Object.keys(options).forEach(function (k) { s.append(el('option', { value: k, selected: cfg[key] === k }, options[k])); });
      s.addEventListener('change', function () { onChange(s.value); });
      field(key, label, s, full);
    }
    function redraw(key) {
      changed();
      rerenderColumn(col, item);
      $(id + key).focus({ preventScroll: true });
    }
    function number(key, label) {
      var n = el('input', { type: 'number', min: 0, max: 99, step: 1, value: cfg[key], inputMode: 'numeric' });
      n.addEventListener('input', function () {
        cfg[key] = Math.min(99, Math.max(0, Math.floor(Number(n.value)) || 0));
        changed();
      });
      n.addEventListener('change', function () { n.value = cfg[key]; });
      field(key, label, n);
    }

    var presets = {};
    Object.keys(tf.PRESETS).forEach(function (k) { presets[k] = tf.PRESETS[k].label; });
    select('type', 'Preset', presets, function (v) {
      cfg.type = v;
      Object.assign(cfg, tf.PRESETS[v].mask);
      redraw('type');
    });
    select('method', 'Method', METHODS, function (v) { cfg.method = v; redraw('method'); });

    if (cfg.method === 'mask') {
      var unit = cfg.type === 'name' || cfg.type === 'address' ? ' of each word' : '';
      number('keepFirst', 'Keep first' + unit);
      number('keepLast', 'Keep last' + unit);
      select('maskChar', 'Mask with', { '*': '*  asterisk', '•': '•  bullet', '#': '#  hash', 'X': 'X  letter' },
        function (v) { cfg.maskChar = v; changed(); }, cfg.type !== 'email');
      if (cfg.type === 'email') {
        var domain = el('input', { type: 'checkbox', checked: cfg.keepDomain });
        domain.addEventListener('change', function () { cfg.keepDomain = domain.checked; changed(); });
        box.append(el('label', { className: 'check full small' }, domain, 'Keep the part after @'));
      }
    }
    if (cfg.method === 'fixed') {
      var text = el('input', { type: 'text', value: cfg.fixed, autocomplete: 'off' });
      text.addEventListener('input', function () { cfg.fixed = text.value; changed(); });
      field('fixed', 'Replace every value with', text, true);
    }

    var help = METHOD_HELP[cfg.method];
    if (cfg.type === 'generic' && (cfg.method === 'fake' || cfg.method === 'random')) {
      help += ' Length, punctuation and capitals are kept.';
    }
    box.append(el('p', { className: 'full muted small' }, help));
    return box;
  }

  /* ---------- preview and summary ---------- */

  function refresh() {
    clearExportMessages();
    renderPreview();
    renderSummary();
    var pending = state.columns.filter(function (c) { return c.suggested && !c.selected; });
    $('select-suggested').hidden = pending.length === 0;
    $('select-suggested').textContent = 'Select ' + pending.length + ' suggested';
  }

  function renderPreview() {
    var doc = state.doc, count = Math.min(PREVIEW_ROWS, doc.rows.length);
    var showResult = document.querySelector('input[name=view]:checked').value === 'result';
    var guard = showResult && protecting(), guarded = 0;
    function exported(v) { // the value as it will appear in the download
      var out = guard ? csv.protect(v) : v;
      if (out !== v) guarded++;
      return out;
    }
    var head = el('tr', null, el('th', { className: 'num', scope: 'col' }, el('span', { className: 'sr-only' }, 'Row')));
    state.columns.forEach(function (col) {
      if (col.selected) fill(col, count);
      head.append(el('th', { scope: 'col', className: col.selected && showResult ? 'changed' : '', title: col.label },
        doc.headers[col.index].trim() ? exported(doc.headers[col.index]) : col.label,
        el('small', null, col.selected ? METHODS[col.cfg.method] : 'Not anonymized')));
    });

    var body = el('tbody');
    for (var r = 0; r < count; r++) {
      var tr = el('tr', null, el('td', { className: 'num' }, (r + 1).toLocaleString()));
      for (var c = 0; c < state.columns.length; c++) {
        var col = state.columns[c], original = csv.value(doc.rows[r][c]);
        var v = exported(col.selected && showResult ? col.result[r] : original);
        var td = el('td', { className: v !== original ? 'changed' : '' });
        if (v === '') td.append(el('span', { className: 'blank' }, 'empty'));
        else {
          td.textContent = v.slice(0, 200).replace(/\r\n|\r|\n/g, ' ↵ ') + (v.length > 200 ? '…' : '');
          if (v.length > 30 || /[\r\n]/.test(v)) td.title = v.slice(0, 1000);
        }
        tr.append(td);
      }
      body.append(tr);
    }
    $('preview').replaceChildren(el('thead', null, head), body);
    $('preview-note').textContent = (count < doc.rows.length
      ? 'First ' + count + ' of ' + doc.rows.length.toLocaleString() + ' rows'
      : 'All ' + plural(count, 'row')) +
      (guarded ? ' · apostrophe added to ' + plural(guarded, 'formula-like cell') : '');
  }

  function renderSummary() {
    var chosen = selectedColumns();
    var rest = state.columns.filter(function (c) { return !c.selected; });
    $('export-summary').textContent = !chosen.length
      ? 'Select at least one column to anonymize.'
      : 'Anonymizing ' + plural(chosen.length, 'column') + '. ' +
        (rest.length ? 'Not anonymized: ' + listNames(rest) + '.' : 'Every column is anonymized.');

    var risky = rest.filter(function (c) { return c.suggested; });
    var warn = chosen.length > 0 && risky.length > 0;
    $('export-warning').hidden = !warn;
    $('export-warning').textContent = warn ? 'These columns are not anonymized and may contain personal data: ' + listNames(risky) + '.' : '';
  }

  /* ---------- export ---------- */

  function clearExportMessages() {
    $('filename-error').textContent = '';
    $('export-status').textContent = '';
    $('filename').removeAttribute('aria-invalid');
  }

  /** Returns { name } or { error }. Never alters a name silently except to add .csv. */
  function checkFilename(input) {
    var name = input.trim();
    if (!name || /^\.csv$/i.test(name)) return { error: 'Enter a file name.' };
    if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) return { error: 'File names cannot contain \\ / : * ? " < > or |.' };
    if (!/\.csv$/i.test(name)) name += '.csv';
    if (/^\./.test(name)) return { error: 'File names cannot start with a dot.' };
    if (/^(con|prn|aux|nul|com\d|lpt\d)\./i.test(name)) return { error: 'Windows reserves that name. Choose another.' };
    if (name.length > 200) return { error: 'Use a file name shorter than 200 characters.' };
    return { name: name };
  }

  async function exportCsv(event) {
    event.preventDefault();
    if (busy || !state) return;
    clearExportMessages();

    var chosen = selectedColumns();
    if (!chosen.length) {
      $('filename-error').textContent = 'Select at least one column to anonymize before downloading.';
      return;
    }
    var file = checkFilename($('filename').value);
    if (file.error) {
      $('filename-error').textContent = file.error;
      $('filename').setAttribute('aria-invalid', 'true');
      $('filename').focus();
      return;
    }

    busy = true;
    var button = $('export'), work = $('view-work'), total = state.doc.rows.length;
    button.disabled = work.inert = true; // settings must not change mid-export
    try {
      var guard = protecting() ? { count: 0 } : null;
      var replaced = {}, same = 0, parts = [csv.formatHeader(state.doc, guard)];
      chosen.forEach(function (c) { replaced[c.index] = c.result; });
      for (var from = 0; from < total; from += CHUNK) {
        var to = Math.min(total, from + CHUNK);
        button.textContent = 'Preparing ' + Math.floor(from / total * 100) + '%';
        await pause();
        chosen.forEach(function (c) {
          fill(c, to);
          for (var r = from; r < to; r++) {
            var original = csv.value(state.doc.rows[r][c.index]);
            if (original.trim() !== '' && original === c.result[r]) same++;
          }
        });
        parts.push(csv.formatRows(state.doc, replaced, from, to, guard));
      }
      download(new Blob(parts, { type: 'text/csv;charset=utf-8' }), file.name);
      $('filename').value = file.name;
      $('export-status').textContent = 'Sent ' + file.name + ' to your downloads: ' + plural(total, 'row') + ', ' +
        plural(chosen.length, 'column') + ' anonymized.' +
        (guard && guard.count ? ' An apostrophe was added to ' + plural(guard.count, 'formula-like cell') + '.' : '') +
        (same ? ' ' + plural(same, 'value') + ' in those columns came out the same as the original.' : '');
    } catch (e) {
      console.error(e);
      showAlert('error', 'The export did not finish',
        'Nothing was downloaded. Your browser may have run out of memory. Close other tabs or try a smaller file.');
    } finally {
      busy = false;
      button.disabled = work.inert = false;
      button.textContent = 'Download CSV';
    }
  }

  function download(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = el('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  /* ---------- events ---------- */

  $('choose').addEventListener('click', function () { $('file').click(); });
  $('file').addEventListener('change', function () { if (this.files[0]) loadFile(this.files[0]); });
  $('sample').addEventListener('click', function () { loadFile(new File([SAMPLE], 'sample-customers.csv', { type: 'text/csv' })); });
  $('alert-close').addEventListener('click', hideAlert);
  $('reset').addEventListener('click', reset);
  $('export-form').addEventListener('submit', exportCsv);
  $('filename').addEventListener('input', clearExportMessages);
  $('keep-empty').addEventListener('change', function () {
    state.columns.forEach(function (c) { c.result = []; });
    refresh();
  });
  $('select-suggested').addEventListener('click', function () {
    state.columns.forEach(function (c) { if (c.suggested && !c.selected) { c.selected = true; c.result = []; } });
    renderColumns();
    refresh();
    $('column-list').querySelector('input').focus({ preventScroll: true });
  });
  document.querySelectorAll('input[name=formulas]').forEach(function (radio) {
    radio.addEventListener('change', function () { clearExportMessages(); renderPreview(); });
  });
  document.querySelectorAll('input[name=view]').forEach(function (radio) { radio.addEventListener('change', renderPreview); });

  // Dropping works anywhere on the page, and never makes the browser open the file.
  var dragDepth = 0;
  function setDragging(on) {
    if (!on) dragDepth = 0;
    document.body.classList.toggle('dragging', on);
  }
  function hasFiles(e) { return e.dataTransfer && Array.from(e.dataTransfer.types).indexOf('Files') !== -1; }
  window.addEventListener('dragenter', function (e) { if (hasFiles(e)) { dragDepth++; setDragging(true); } });
  window.addEventListener('dragleave', function (e) { if (hasFiles(e) && --dragDepth <= 0) setDragging(false); });
  window.addEventListener('dragover', function (e) { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', function (e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragging(false);
    var files = e.dataTransfer.files;
    if (busy || !files.length) return;
    if (state) showAlert('info', 'A file is already open', 'Press Reset first, then drop the new file.');
    else if (files.length > 1) showAlert('error', 'Drop one file at a time', 'You dropped ' + files.length + ' files. Choose one CSV file.');
    else loadFile(files[0]);
  });
})();
