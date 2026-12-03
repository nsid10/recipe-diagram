/*
 * Sheet editor UI. The recipe lives in `store`; every change runs through act(),
 * which edits a copy, keeps it only if the change succeeded, and records undo.
 *
 * Selection: { col, row, anchor }. col -1 is the ingredient column, row -1 is a
 * step's time header. A selection covers rows anchor..row in one column only,
 * because merging only happens down a column.
 */
(function () {
  var G = window.RecipeGrid;
  var STORE_KEY = 'actionDiagram.v2';
  var THEME_KEY = 'actionDiagram.theme'; // 'light' or 'dark'; absent means follow the system
  var OLD_KEY = 'actionDiagram.v1';

  var store = { currentId: null, order: [], recipes: {} };
  var sel = null;
  var editing = null;
  var undoStack = [];
  var redoStack = [];
  var dragging = false;
  var wantGridFocus = false;
  var viewMode = false; // read-only view: no selection, editing controls hidden
  var msgTimer = null;

  function $(id) { return document.getElementById(id); }
  var el = {};
  [
    'recipeSelect', 'newBtn', 'dupBtn', 'delBtn', 'undoBtn', 'redoBtn', 'importBtn', 'exportBtn',
    'printBtn', 'importFile', 'diagramTitle', 'diagramMeta', 'setupList', 'sheet', 'summary', 'msg', 'menu',
    'nameInput', 'servingsInput', 'themeBtn',
    'mergeBtn', 'splitBtn', 'sectionBtn', 'selStatus', 'sheetWrap', 'insRowBtn', 'insColBtn', 'insGuide',
    'editModeBtn', 'viewModeBtn'
  ].forEach(function (id) { el[id] = $(id); });

  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  // ---------- storage ----------
  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) { /* private mode: still works */ }
  }

  function addRecipe(recipe) {
    var id = 'r' + G.uid();
    store.recipes[id] = recipe;
    store.order.push(id);
    return id;
  }

  function readKey(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }

  // Returns true when saved recipes were found. Recipes saved by the older tree
  // version are converted once; the old data is left in place, untouched.
  function load() {
    var saved = readKey(STORE_KEY);
    if (saved && saved.order && saved.order.length && saved.recipes) {
      store = saved;
      store.order = store.order.filter(function (id) { return store.recipes[id]; });
      if (!store.recipes[store.currentId]) store.currentId = store.order[0];
      return store.order.length > 0;
    }
    var old = readKey(OLD_KEY);
    store = { currentId: null, order: [], recipes: {} };
    if (old && old.order && old.recipes) {
      old.order.forEach(function (oldId) {
        try {
          var id = addRecipe(G.normalizeRecipe(old.recipes[oldId]));
          if (oldId === old.currentId) store.currentId = id;
        } catch (e) { /* skip a recipe that cannot be read */ }
      });
      if (store.order.length) {
        if (!store.currentId) store.currentId = store.order[0];
        save();
        setTimeout(function () { say('Your saved recipes were converted to the new sheet layout.'); }, 0);
        return true;
      }
    }
    return false;
  }

  function fetchJson(url) {
    return fetch(url).then(function (res) {
      if (!res.ok) throw new Error(url + ' returned ' + res.status);
      return res.json();
    });
  }

  function loadSamples() {
    return fetchJson('samples/index.json').then(function (index) {
      // A listed file that is missing is skipped, so one bad entry does not block the rest.
      return Promise.all(index.samples.map(function (file) {
        return fetchJson('samples/' + file).catch(function () { return null; });
      }));
    }).then(function (raws) {
      raws = raws.filter(Boolean);
      if (!raws.length) throw new Error('No sample recipes could be loaded.');
      raws.forEach(function (raw) {
        var id = addRecipe(G.normalizeRecipe(raw));
        if (!store.currentId) store.currentId = id;
      });
    });
  }

  function boot() {
    if (load()) { render(); return; }
    loadSamples().then(function () {
      save();
      render();
    }).catch(function () {
      store.currentId = addRecipe(G.blank());
      render();
      say('Could not load the sample recipes. Browsers block that when a page is opened by double-click. ' +
        'Run serve.ps1 to open the app on localhost, or use Import JSON with a file from the samples folder.', { error: true });
    });
  }

  function recipe() { return store.recipes[store.currentId]; }

  // ---------- history ----------
  function snapshot() { return JSON.stringify(recipe()); }

  // Runs fn on a copy. If it returns { error }, nothing changes and the error is shown.
  // A change that leaves the recipe as it was adds no undo entry.
  function act(fn) {
    var before = snapshot();
    var copy = JSON.parse(before);
    var res = fn(copy) || { ok: true };
    if (res.error) { say(res.error, { error: true }); return null; }
    if (JSON.stringify(copy) === before) return res;
    undoStack.push(before);
    if (undoStack.length > 200) undoStack.shift();
    redoStack = [];
    store.recipes[store.currentId] = copy;
    save();
    return res;
  }

  function restore(fromStack, toStack) {
    if (!fromStack.length) return;
    if (editing) cancelEdit();
    toStack.push(snapshot());
    store.recipes[store.currentId] = JSON.parse(fromStack.pop());
    save();
    render();
  }
  function undo() { restore(undoStack, redoStack); }
  function redo() { restore(redoStack, undoStack); }

  function resetHistory() { undoStack = []; redoStack = []; sel = null; editing = null; }

  // ---------- messages (snackbar) ----------
  function say(text, opts) {
    opts = opts || {};
    clearTimeout(msgTimer);
    el.msg.innerHTML = '';
    if (!text) { el.msg.classList.remove('show'); return; }
    el.msg.appendChild(mk('span', 'snack-text', text));
    if (opts.undo) {
      var b = mk('button', 'text', 'Undo');
      b.type = 'button';
      b.addEventListener('click', function () { undo(); say(''); });
      el.msg.appendChild(b);
    }
    el.msg.className = 'snackbar show' + (opts.error ? ' error' : '');
    msgTimer = setTimeout(function () { el.msg.classList.remove('show'); }, opts.error ? 7000 : 5000);
  }

  // ---------- selection helpers ----------
  function cols() { return G.columns(recipe()); }

  function clampSel() {
    if (!sel) return;
    var m = recipe().rows.length;
    var n = cols().length;
    if (sel.col > n - 1) sel.col = n - 1;
    if (sel.col < 0) {
      sel.col = -1;
      if (!m) { sel = n ? { col: 0, row: -1, anchor: -1 } : null; return; }
      if (sel.row < 0) sel.row = 0;
    }
    if (!m) { sel.row = sel.anchor = -1; return; }
    sel.row = Math.min(sel.row, m - 1);
    sel.anchor = Math.min(sel.anchor, m - 1);
    if (sel.row < 0) sel.anchor = -1;
    else if (sel.anchor < 0) sel.anchor = sel.row;
  }

  function rawRange() { return { lo: Math.min(sel.anchor, sel.row), hi: Math.max(sel.anchor, sel.row) }; }

  // Rows covered by the cell at (col,row): a merged cell covers several.
  function spanAt(col, row) {
    if (col < 0 || row < 0) return { start: row, end: row };
    var c = G.column(recipe(), col);
    var seg = c && G.segmentAt(c.step, row);
    return seg ? { start: seg.start, end: seg.end } : { start: row, end: row };
  }

  // The selection grown to whole merged cells.
  function fullRange() {
    var rg = rawRange();
    return { lo: spanAt(sel.col, rg.lo).start, hi: spanAt(sel.col, rg.hi).end };
  }

  function isSelected(col, start, end) {
    if (!sel || sel.col !== col) return false;
    if (start < 0) return sel.row < 0;
    if (sel.row < 0) return false;
    var rg = rawRange();
    return end >= rg.lo && start <= rg.hi;
  }

  function isActive(col, start, end) { return !!sel && sel.col === col && sel.row >= start && sel.row <= end; }

  function selInfo() {
    var info = { status: '', canMerge: false, canSplit: false, canSection: false, hasRow: false, hasStep: false, segs: [] };
    if (!sel) return info;
    var c = sel.col >= 0 ? G.column(recipe(), sel.col) : null;
    info.hasRow = sel.row >= 0;
    info.hasStep = !!c;
    info.canSection = !!c && c.ki > 0;
    if (c && sel.row >= 0) {
      var rg = rawRange();
      info.segs = G.segments(c.step).filter(function (s) { return s.end >= rg.lo && s.start <= rg.hi; });
      // Empty cells stay unmerged, so there must be an action to merge into.
      info.canMerge = info.segs.length >= 2 && info.segs.some(function (s) { return !!s.cell.text; });
      info.canSplit = info.segs.some(function (s) { return s.cell.span > 1; });
    }
    if (!c) {
      var r = rawRange();
      info.status = 'Ingredient ' + (r.lo + 1) + (r.hi > r.lo ? '–' + (r.hi + 1) : '');
    } else {
      var parts = ['Step ' + (sel.col + 1)];
      if (c.section.name) parts.push(c.section.name);
      if (sel.row < 0) parts.push('time');
      else if (info.segs.length > 1) parts.push(info.segs.length + ' cells selected');
      else if (info.segs[0] && info.segs[0].cell.span > 1) parts.push('rows ' + (info.segs[0].start + 1) + '–' + (info.segs[0].end + 1));
      else parts.push('row ' + (sel.row + 1));
      info.status = parts.join(' · ');
    }
    return info;
  }

  function activeCellEl() {
    if (!sel) return null;
    var nodes = el.sheet.querySelectorAll('[data-col="' + sel.col + '"]');
    for (var i = 0; i < nodes.length; i++) {
      if (sel.row >= Number(nodes[i].dataset.row) && sel.row <= Number(nodes[i].dataset.end)) return nodes[i];
    }
    return null;
  }

  // ---------- rendering ----------
  function renderRecipeList() {
    el.recipeSelect.innerHTML = '';
    store.order.forEach(function (id) {
      var o = mk('option', '', store.recipes[id].name || 'Untitled recipe');
      o.value = id;
      if (id === store.currentId) o.selected = true;
      el.recipeSelect.appendChild(o);
    });
  }

  function place(node, col, start, end) {
    node.dataset.col = col;
    node.dataset.row = start;
    node.dataset.end = end;
    node.tabIndex = -1;
  }

  // A small × shown on hover. Its glyph comes from CSS so it never mixes into cell text.
  function delButton(label) {
    var b = mk('button', 'cell-del');
    b.type = 'button';
    b.tabIndex = -1;
    b.title = label;
    b.setAttribute('aria-label', label);
    return b;
  }

  // Drag grip on the left of an ingredient, shown on hover. Its dots come from CSS.
  function gripHandle() {
    var g = mk('span', 'row-grip');
    g.title = 'Drag to move';
    g.setAttribute('aria-hidden', 'true');
    return g;
  }

  // Drag grip in the corner of a filled cell, shown on hover. Drag it onto empty cells to move the cell.
  function cellGrip() {
    var g = mk('span', 'cell-grip');
    g.title = 'Drag to move this cell to an empty area';
    g.setAttribute('aria-hidden', 'true');
    return g;
  }

  // Colour of a lane at position f (0 at its start, 1 where it meets the next step).
  // From ingredients it fades in to the target's colour. From an action cell it shifts
  // from the source cell's colour to the target's, kept a little lighter than the cells.
  var SEC_BG = ['--tertiary-container', '--secondary-container', '--blue-container', '--rose-container'];
  var SEC_FG = ['--tertiary', '--primary', '--blue', '--rose'];
  // A thin lane needs more colour than the pale tiles, so it leans toward the section's accent.
  function laneTone(si) { return 'color-mix(in srgb, var(' + SEC_BG[si % 4] + ') 55%, var(' + SEC_FG[si % 4] + '))'; }
  function laneColor(ln, f) {
    var target = laneTone(ln.target);
    if (ln.source < 0) return 'color-mix(in srgb, ' + target + ' ' + Math.round(f * 85) + '%, transparent)';
    return 'color-mix(in srgb, color-mix(in srgb, ' + target + ' ' + Math.round(f * 100) + '%, ' + laneTone(ln.source) + ') 75%, transparent)';
  }

  function renderSheet() {
    hideHandles();
    var r = recipe();
    var list = G.columns(r);
    var m = r.rows.length;
    var n = list.length;
    var hdrRows = n ? 2 : 1;
    if (el.sheet.contains(document.activeElement)) wantGridFocus = true;
    el.sheet.innerHTML = '';
    el.sheet.setAttribute('aria-rowcount', String(m + hdrRows));
    el.sheet.setAttribute('aria-colcount', String(n + 1));
    var body = mk('tbody');

    // Header row 1: section bands.
    var tr1 = mk('tr', 'bands');
    var corner = mk('th', 'corner', 'Ingredients');
    corner.scope = 'col';
    corner.rowSpan = hdrRows;
    tr1.appendChild(corner);
    r.sections.forEach(function (s, si) {
      if (!s.steps.length) return;
      var th = mk('th', 'band sec-' + (si % 4) + (si > 0 ? ' boundary' : ''));
      th.scope = 'colgroup';
      th.colSpan = s.steps.length;
      th.dataset.section = si;
      th.title = 'Click to rename. Right-click to merge or remove.';
      var name = mk('span', 'band-name' + (s.name ? '' : ' placeholder'), s.name || 'Untitled section');
      th.appendChild(name);
      var mins = 0;
      s.steps.forEach(function (st) { mins += G.parseMinutes(st.time); });
      if (mins) th.appendChild(mk('span', 'band-time', G.formatMinutes(mins)));
      if (r.sections.length > 1) th.appendChild(delButton('Remove section'));
      tr1.appendChild(th);
    });
    var ghost = mk('th', 'ghost-col');
    ghost.rowSpan = hdrRows + m;
    var addStep = mk('button', 'add-step', '+');
    addStep.type = 'button';
    addStep.title = 'Add step';
    addStep.setAttribute('aria-label', 'Add step at the end');
    ghost.appendChild(addStep);
    tr1.appendChild(ghost);
    body.appendChild(tr1);

    // Header row 2: step times.
    if (n) {
      var tr2 = mk('tr', 'times');
      list.forEach(function (c) {
        var th = mk('th', 'time sec-' + (c.si % 4) + (c.ki === 0 && c.si > 0 ? ' boundary' : ''));
        th.scope = 'col';
        place(th, c.index, -1, -1);
        if (c.step.time) th.textContent = c.step.time;
        else th.appendChild(mk('span', 'placeholder', '+ time'));
        th.title = 'Step ' + (c.index + 1) + ' time. Click to edit.';
        th.setAttribute('aria-label', 'Step ' + (c.index + 1) + ' time: ' + (c.step.time || 'not set'));
        th.appendChild(delButton('Delete step ' + (c.index + 1)));
        tr2.appendChild(th);
      });
      body.appendChild(tr2);
    }

    // Body: one row per ingredient. A merged cell is a td with rowspan.
    var starts = list.map(function (c) {
      var byStart = {};
      G.segments(c.step).forEach(function (s) { byStart[s.start] = s; });
      return byStart;
    });
    // Entry groups, used by view mode: ingredients whose first action is the same merged
    // cell sit close together. Classes are always set; only view mode styles them.
    var groups = G.entryGroups(r);
    // Flow lanes, view mode only: a thin soft strip from each ingredient group or action cell
    // to the step that uses it next, across the empty cells in between. The strip is a fixed
    // thickness, centred on the rows it carries. Empty cells are always one row, so each
    // crossed cell paints its own slice at the same height and the slices line up into one
    // strip, with its slice of the colour gradient.
    var laneAt = {};
    var LANE_HALF_ROWS = 0.17; // about half the strip's thickness in rows: which cells it touches
    G.flowLanes(r, function (name) { return /^\s*prep/i.test(name); }).forEach(function (ln) {
      var n = ln.to - ln.from - 1;
      var mid = (ln.first + ln.last + 1) / 2; // vertical centre, in rows
      for (var k = ln.from + 1; k < ln.to; k++) {
        G.segments(list[k].step).forEach(function (seg) {
          if (seg.cell.text || seg.end + 1 <= mid - LANE_HALF_ROWS || seg.start >= mid + LANE_HALF_ROWS) return;
          var key = k + '|' + seg.start;
          if (laneAt[key]) return; // two lanes through one cell: the first keeps it
          var i0 = k - ln.from - 1;
          laneAt[key] = {
            mid: (mid - seg.start) / seg.cell.span * 100,
            left: laneColor(ln, i0 / n),
            right: laneColor(ln, (i0 + 1) / n),
            fromTile: k === ln.from + 1 && ln.from >= 0,
            end: k === ln.to - 1
          };
        });
      }
    });
    for (var i = 0; i < m; i++) {
      var g = groups[i];
      var startsGroup = i === 0 || groups[i - 1].group !== g.group;
      var endsGroup = i === m - 1 || groups[i + 1].group !== g.group;
      var tr = mk('tr', startsGroup && i > 0 ? 'group-start' : '');
      var ing = mk('th', 'ing');
      // Every ingredient with an action belongs to an entry group, even a group of one,
      // so single-step ingredients get the same tinted tile as combined ones.
      if (g.col >= 0) {
        ing.classList.add('grouped', 'sec-' + (g.section % 4));
        if (startsGroup) ing.classList.add('g-first');
        if (endsGroup) ing.classList.add('g-last');
      }
      ing.scope = 'row';
      place(ing, -1, i, i);
      if (r.rows[i].text) ing.textContent = r.rows[i].text;
      else ing.appendChild(mk('span', 'placeholder', 'Ingredient'));
      ing.appendChild(gripHandle());
      ing.appendChild(delButton('Delete ingredient ' + (i + 1)));
      tr.appendChild(ing);
      list.forEach(function (c, k) {
        var seg = starts[k][i];
        if (!seg) return;
        var td = mk('td', 'cell sec-' + (c.si % 4) + (seg.cell.text ? ' filled' : ' empty') +
          (seg.cell.span > 1 ? ' merged' : '') + (c.ki === 0 && c.si > 0 ? ' boundary' : ''));
        td.rowSpan = seg.cell.span;
        td.textContent = seg.cell.text;
        if (seg.cell.text) td.appendChild(cellGrip());
        var lane = laneAt[k + '|' + seg.start];
        if (lane) {
          td.classList.add('lane');
          if (lane.fromTile) td.classList.add('lane-from-tile');
          if (lane.end) td.classList.add('lane-end');
          td.style.setProperty('--lane-mid', lane.mid + '%');
          td.style.setProperty('--lane-l', lane.left);
          td.style.setProperty('--lane-r', lane.right);
        }
        place(td, c.index, seg.start, seg.end);
        tr.appendChild(td);
      });
      body.appendChild(tr);
    }

    var tra = mk('tr', 'add-row');
    var cellA = mk('td');
    cellA.colSpan = n + 2;
    var addRow = mk('button', 'text add-ingredient', '+ Add ingredient');
    addRow.type = 'button';
    cellA.appendChild(addRow);
    tra.appendChild(cellA);
    body.appendChild(tra);

    el.sheet.appendChild(body);
  }

  function refreshSelection() {
    if (viewMode) sel = null;
    clampSel();
    var nodes = el.sheet.querySelectorAll('[data-col]');
    var any = false;
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var col = Number(node.dataset.col);
      var start = Number(node.dataset.row);
      var end = Number(node.dataset.end);
      var s = isSelected(col, start, end);
      var a = isActive(col, start, end);
      node.classList.toggle('selected', s);
      node.classList.toggle('active', a);
      node.setAttribute('aria-selected', s ? 'true' : 'false');
      node.tabIndex = a ? 0 : -1;
      if (a) any = true;
    }
    if (!any && nodes.length && !viewMode) nodes[0].tabIndex = 0;
    renderToolbar();
    var focus = wantGridFocus;
    wantGridFocus = false;
    if (focus && !editing) {
      var target = activeCellEl() || nodes[0];
      if (target && document.activeElement !== target) target.focus();
    }
  }

  function renderToolbar() {
    var info = selInfo();
    el.mergeBtn.disabled = !info.canMerge;
    el.splitBtn.disabled = !info.canSplit;
    el.sectionBtn.disabled = !info.canSection;
    el.selStatus.textContent = info.status;
    el.undoBtn.disabled = undoStack.length === 0;
    el.redoBtn.disabled = redoStack.length === 0;
  }

  function render() {
    var r = recipe();
    applyMode();
    renderRecipeList();
    renderSheet();
    refreshSelection();

    // The name and servings are fields in edit mode and plain text in view mode.
    el.diagramTitle.textContent = r.name || 'Untitled recipe';
    var t = G.totals(r);
    var meta = [];
    if (viewMode && r.servings !== '' && r.servings !== undefined && r.servings !== null) meta.push('Serves ' + r.servings);
    var timed = t.sections.filter(function (s) { return s.minutes; });
    timed.forEach(function (s) { meta.push((s.name || 'Untitled') + ' ' + G.formatMinutes(s.minutes)); });
    if (timed.length > 1) meta.push('Total ' + G.formatMinutes(t.total));
    el.diagramMeta.textContent = meta.join(' · ');

    if (document.activeElement !== el.nameInput) el.nameInput.value = r.name;
    if (document.activeElement !== el.servingsInput) el.servingsInput.value = r.servings;
    fitInput(el.nameInput, 4);
    fitInput(el.servingsInput, 4);

    if (!el.setupList.contains(document.activeElement)) renderSetup();

    var n = cols().length;
    var m = r.rows.length;
    el.summary.textContent = !m && !n
      ? 'Empty sheet. Use "+ Add ingredient" below for each ingredient and the + column on the right for each step.'
      : [plural(m, 'ingredient'), plural(n, 'step'), plural(r.sections.filter(function (s) { return s.steps.length; }).length, 'section')].join(' · ');
    el.delBtn.disabled = store.order.length <= 1;
  }

  // ---------- recipe name, servings and setup notes, edited in place ----------
  // Sizes a text field to its content (or its placeholder), like a heading that can be edited.
  var measureEl = null;
  function fitInput(input, extra) {
    if (!measureEl) {
      measureEl = mk('span', 'measure');
      document.body.appendChild(measureEl);
    }
    var cs = window.getComputedStyle(input);
    measureEl.style.font = cs.font;
    measureEl.style.letterSpacing = cs.letterSpacing;
    measureEl.textContent = input.value || input.placeholder || '';
    var pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    var w = Math.ceil(measureEl.getBoundingClientRect().width + pad + (extra || 0) + 6);
    input.style.width = Math.max(w, parseFloat(cs.minWidth) || 0) + 'px';
    input.dataset.fitExtra = extra || 0;
  }

  // The web font can arrive after the first render, which changes text widths. Fit again then.
  function refitInputs() {
    var inputs = document.querySelectorAll('input[data-fit-extra]');
    for (var i = 0; i < inputs.length; i++) fitInput(inputs[i], Number(inputs[i].dataset.fitExtra));
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(refitInputs);

  // Wires a field so Enter saves, Escape puts back what was there, and it grows as you type.
  function wireInline(input, getOriginal, extra) {
    input.addEventListener('input', function () { fitInput(input, extra); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); input.value = getOriginal(); input.blur(); }
    });
  }

  var addingSetup = false; // an empty new note is open at the end of the list

  function setupDelButton(label) {
    var b = mk('button', 'setup-del');
    b.type = 'button';
    b.tabIndex = -1;
    b.title = label;
    b.setAttribute('aria-label', label);
    return b;
  }

  function setupField(value, placeholder, label) {
    var li = mk('li', 'setup-item');
    var input = mk('input');
    input.type = 'text';
    input.value = value;
    input.placeholder = placeholder || '';
    input.setAttribute('aria-label', label);
    input.autocomplete = 'off';
    li.appendChild(input);
    return { li: li, input: input };
  }

  function removeSetupAt(i) {
    var text = recipe().setup[i];
    if (!act(function (r) { r.setup.splice(i, 1); })) return;
    renderSetup(); renderToolbar();
    say('Deleted the setup note "' + text + '".', { undo: true });
  }

  // View mode shows plain notes. Edit mode shows each as a field with a × on hover,
  // then an empty dashed + box to add another.
  function renderSetup() {
    var r = recipe();
    el.setupList.innerHTML = '';
    if (viewMode) {
      addingSetup = false;
      r.setup.forEach(function (s) { el.setupList.appendChild(mk('li', '', s)); });
      el.setupList.hidden = !r.setup.length;
      return;
    }
    el.setupList.hidden = false;
    r.setup.forEach(function (s, i) {
      var f = setupField(s, '', 'Setup note ' + (i + 1));
      var del = setupDelButton('Delete this setup note');
      del.addEventListener('mousedown', function (e) { e.preventDefault(); if (e.button === 0) removeSetupAt(i); });
      f.li.appendChild(del);
      wireInline(f.input, function () { return recipe().setup[i] || ''; }, 40);
      f.input.addEventListener('change', function () {
        var v = f.input.value.trim();
        if (!v) { removeSetupAt(i); return; }
        act(function (rr) { rr.setup[i] = v; });
        renderSetup(); renderToolbar();
      });
      el.setupList.appendChild(f.li);
      fitInput(f.input, 40);
    });
    if (addingSetup) {
      var nf = setupField('', 'New setup note', 'New setup note');
      var cancel = setupDelButton('Discard');
      cancel.addEventListener('mousedown', function (e) { e.preventDefault(); addingSetup = false; renderSetup(); });
      nf.li.appendChild(cancel);
      wireInline(nf.input, function () { return ''; }, 40);
      nf.input.addEventListener('change', function () {
        var v = nf.input.value.trim();
        addingSetup = false;
        if (v) act(function (rr) { rr.setup.push(v); });
        renderSetup(); renderToolbar();
      });
      nf.input.addEventListener('blur', function () {
        if (!addingSetup) return;
        addingSetup = false;
        renderSetup();
      });
      el.setupList.appendChild(nf.li);
      fitInput(nf.input, 40);
      nf.input.focus();
    } else {
      var li = mk('li', 'setup-add');
      var add = mk('button', '', '+');
      add.type = 'button';
      add.title = 'Add a setup note';
      add.setAttribute('aria-label', 'Add a setup note');
      add.addEventListener('click', function () { addingSetup = true; renderSetup(); });
      li.appendChild(add);
      el.setupList.appendChild(li);
    }
  }

  // ---------- selection changes ----------
  function select(col, row, extend) {
    if (extend && sel && sel.col === col && row >= 0 && sel.row >= 0) sel.row = row;
    else sel = { col: col, row: row, anchor: row };
    wantGridFocus = true;
    refreshSelection();
  }

  // Returns false when the move would leave the sheet.
  function move(dc, dr, extend) {
    if (!sel) { initSel(); return true; }
    var m = recipe().rows.length;
    var n = cols().length;
    if (dr) {
      var span = spanAt(sel.col, sel.row);
      var nr;
      if (dr > 0) nr = sel.row < 0 ? 0 : span.end + 1;
      else nr = sel.row < 0 ? -1 : span.start - 1;
      if (nr >= m || nr < -1 || (nr === -1 && (sel.col < 0 || extend))) return false;
      if (nr >= 0) nr = spanAt(sel.col, nr).start;
      if (extend && sel.row >= 0) sel.row = nr;
      else sel = { col: sel.col, row: nr, anchor: nr };
    }
    if (dc) {
      var nc = sel.col + dc;
      if (nc < -1 || nc >= n) return false;
      if (nc === -1 && sel.row < 0) { if (!m) return false; sel.row = 0; }
      sel = { col: nc, row: sel.row, anchor: sel.row };
    }
    wantGridFocus = true;
    refreshSelection();
    return true;
  }

  function initSel() {
    var m = recipe().rows.length;
    if (m) sel = { col: -1, row: 0, anchor: 0 };
    else if (cols().length) sel = { col: 0, row: -1, anchor: -1 };
    wantGridFocus = true;
    refreshSelection();
  }

  // ---------- in-place editing ----------
  function openEditor(node, value, kind, extra, selectAll) {
    var input = mk('input', 'cell-editor');
    input.type = 'text';
    input.value = value;
    input.setAttribute('aria-label', kind === 'section' ? 'Section name' : kind === 'time' ? 'Step time' : 'Cell text');
    if (kind === 'time') input.placeholder = 'e.g. 5 min';
    node.textContent = '';
    node.appendChild(input);
    node.classList.add('editing');
    editing = extra;
    editing.kind = kind;
    editing.input = input;
    input.focus();
    if (selectAll) input.select();
    else input.setSelectionRange(input.value.length, input.value.length);
    input.addEventListener('keydown', editorKeys);
    input.addEventListener('blur', function () { if (editing && editing.input === input) commitEdit(false); });
  }

  function startEdit(initial) {
    if (!sel || editing) return;
    var node = activeCellEl();
    if (!node) return;
    var r = recipe();
    var isTime = sel.row < 0;
    var original = isTime ? G.column(r, sel.col).step.time : G.textAt(r, sel.col, sel.row);
    openEditor(node, initial !== undefined ? initial : original, isTime ? 'time' : 'cell',
      { col: sel.col, row: sel.row, original: original }, false);
  }

  function startSectionEdit(si) {
    if (editing) commitEdit(false);
    var node = el.sheet.querySelector('[data-section="' + si + '"]');
    if (!node) return;
    var name = recipe().sections[si].name;
    openEditor(node, name, 'section', { si: si, original: name }, true);
  }

  function commitEdit(refocus) {
    var ed = editing;
    if (!ed) return;
    editing = null;
    var value = ed.input.value;
    if (refocus) wantGridFocus = true;
    if (ed.kind === 'section') {
      act(function (r) { return G.renameSection(r, ed.si, value); });
    } else if (ed.kind === 'time') {
      act(function (r) { return G.setTime(r, ed.col, value); });
    } else {
      var res = act(function (r) { return G.setText(r, ed.col, ed.row, value); });
      if (res && res.split) say('Emptied, so the merged cell was split. Empty cells stay unmerged.', { undo: true });
    }
    render();
  }

  function cancelEdit() {
    editing = null;
    wantGridFocus = true;
    render();
  }

  function editorKeys(e) {
    e.stopPropagation();
    var kind = editing && editing.kind;
    if (e.key === 'Enter') {
      e.preventDefault();
      commitEdit(true);
      if (kind === 'cell' || kind === 'time') move(0, 1, false);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      commitEdit(true);
      if (kind !== 'section') move(e.shiftKey ? -1 : 1, 0, false);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelEdit();
    }
  }

  // ---------- commands ----------
  function needStep() {
    if (sel && sel.col >= 0) return true;
    say('Select a cell in a step column first.', { error: true });
    return false;
  }

  // Inserts an ingredient at row index `at` and opens it for typing.
  function insertRowAt(at) {
    act(function (r) { G.insertRow(r, at, ''); });
    sel = { col: -1, row: at, anchor: at };
    render();
    startEdit('');
  }

  function addRowCmd(where) {
    var at = recipe().rows.length;
    if (where !== 'end' && sel && sel.row >= 0) {
      var rg = fullRange();
      at = where === 'above' ? rg.lo : rg.hi + 1;
    }
    insertRowAt(at);
  }

  // Inserts a step beside column `base` (side -1 left, +1 right); it joins base's section.
  // With no base it goes at the end.
  function insertStepAt(base, side) {
    var idx = 0;
    act(function (r) { idx = G.insertStep(r, base, side); });
    var m = recipe().rows.length;
    sel = { col: idx, row: m ? 0 : -1, anchor: m ? 0 : -1 };
    wantGridFocus = true;
    render();
    say('Added step ' + (idx + 1) + '.');
  }

  function addStepCmd(where) {
    var base = where !== 'end' && sel && sel.col >= 0 ? sel.col : null;
    insertStepAt(base, where === 'left' ? -1 : 1);
  }

  // ---------- hover handles for inserting between rows and steps ----------
  var insertAt = null;

  function hideHandles() {
    insertAt = null;
    el.insRowBtn.hidden = true;
    el.insColBtn.hidden = true;
    el.insGuide.hidden = true;
  }

  function placeAt(node, left, top) {
    node.style.left = left + 'px';
    node.style.top = top + 'px';
  }

  // The nearer edge of the hovered ingredient or step header gets a + button.
  // Inserting left of a step joins that step's section, right of it likewise,
  // so at a section boundary the side you hover decides the section.
  function trackHandles(e) {
    if (e.target.closest && e.target.closest('.insert-handle')) return;
    var th = viewMode || editing || dragging || rowDrag || cellDrag ? null : e.target.closest('th.ing, th.time');
    if (!th) { hideHandles(); return; }
    var wrap = el.sheetWrap.getBoundingClientRect();
    var cell = th.getBoundingClientRect();
    var ox = el.sheetWrap.scrollLeft - wrap.left;
    var oy = el.sheetWrap.scrollTop - wrap.top;
    var guide = el.insGuide;
    var table = el.sheet.getBoundingClientRect();
    var last = el.sheet.querySelector('tr.add-row');
    var bodyBottom = last ? last.getBoundingClientRect().top : table.bottom;
    if (th.classList.contains('ing')) {
      var row = Number(th.dataset.row);
      var below = e.clientY > cell.top + cell.height / 2;
      var y = below ? cell.bottom : cell.top;
      insertAt = { kind: 'row', index: row + (below ? 1 : 0) };
      el.insColBtn.hidden = true;
      el.insRowBtn.hidden = false;
      el.insRowBtn.title = 'Insert ingredient ' + (below ? 'below' : 'above');
      placeAt(el.insRowBtn, cell.left + ox + 6, y + oy - 11);
      guide.className = 'insert-guide horizontal';
      placeAt(guide, table.left + ox, y + oy - 1);
      var ghostCol = el.sheet.querySelector('.ghost-col');
      guide.style.width = ((ghostCol ? ghostCol.getBoundingClientRect().left : table.right) - table.left) + 'px';
      guide.style.height = '';
    } else {
      var col = Number(th.dataset.col);
      var right = e.clientX > cell.left + cell.width / 2;
      var x = right ? cell.right : cell.left;
      insertAt = { kind: 'col', col: col, side: right ? 1 : -1 };
      el.insRowBtn.hidden = true;
      el.insColBtn.hidden = false;
      el.insColBtn.title = 'Insert step ' + (right ? 'right' : 'left');
      placeAt(el.insColBtn, x + ox - 11, cell.top + oy + cell.height / 2 - 11);
      guide.className = 'insert-guide vertical';
      placeAt(guide, x + ox - 1, table.top + oy);
      guide.style.height = (bodyBottom - table.top) + 'px';
      guide.style.width = '';
    }
  }

  el.sheetWrap.addEventListener('mousemove', trackHandles);
  el.sheetWrap.addEventListener('mouseleave', hideHandles);
  el.sheetWrap.addEventListener('scroll', hideHandles);
  [el.insRowBtn, el.insColBtn].forEach(function (b) {
    b.addEventListener('mouseenter', function () { el.insGuide.hidden = false; });
    b.addEventListener('mouseleave', function () { el.insGuide.hidden = true; });
    b.addEventListener('mousedown', function (e) {
      e.preventDefault();
      if (e.button !== 0 || !insertAt) return;
      var at = insertAt;
      if (editing) commitEdit(false);
      hideHandles();
      if (at.kind === 'row') insertRowAt(at.index);
      else insertStepAt(at.col, at.side);
    });
  });

  function mergeCmd() {
    if (!needStep() || sel.row < 0) return;
    var c = sel.col;
    var res = act(function (r) { return G.merge(r, c, sel.anchor, sel.row); });
    if (!res) return;
    sel = { col: c, row: res.start, anchor: res.start };
    wantGridFocus = true;
    render();
    say('Merged rows ' + (res.start + 1) + '–' + (res.end + 1) + (res.joined ? '. Their text was joined.' : '.'));
  }

  function splitCmd() {
    if (!needStep() || sel.row < 0) return;
    var rg = fullRange();
    var c = sel.col;
    var res = act(function (r) { return G.split(r, c, rg.lo, rg.hi); });
    if (!res) return;
    wantGridFocus = true;
    render();
    say('Split ' + plural(res.count, 'merged cell') + '.');
  }

  function toggleMergeCmd() {
    var info = selInfo();
    if (info.segs.length === 1 && info.segs[0].cell.span > 1) splitCmd();
    else mergeCmd();
  }

  function newSectionCmd() {
    if (!needStep()) return;
    var c = sel.col;
    var res = act(function (r) { return G.splitSection(r, c); });
    if (!res) return;
    render();
    startSectionEdit(res.section);
    say('New section starts at step ' + (c + 1) + '. Type its name.');
  }

  function secName(s) { return (s && s.name) || 'Untitled section'; }

  // Merges section si into the one before it, which keeps its title.
  function joinSectionCmd(si) {
    var secs = recipe().sections;
    var gone = secName(secs[si]);
    var keep = secName(secs[si - 1]);
    var res = act(function (r) { return G.joinSection(r, si); });
    if (!res) return;
    render();
    say('Merged "' + gone + '" into "' + keep + '".', { undo: true });
  }

  // Removes a section but keeps its steps, which go to the section on its left
  // (or on its right, for the first section).
  function removeSectionCmd(si) {
    var secs = recipe().sections;
    var gone = secName(secs[si]);
    var heir = secName(secs[si > 0 ? si - 1 : 1]);
    var res = act(function (r) { return G.removeSection(r, si); });
    if (!res) return;
    render();
    say('Removed "' + gone + '". ' + plural(res.steps, 'step') + ' moved to "' + heir + '".', { undo: true });
  }

  function deleteRowsCmd() {
    if (!sel || sel.row < 0) { say('Select an ingredient first.', { error: true }); return; }
    var rg = rawRange();
    act(function (r) { for (var i = rg.hi; i >= rg.lo; i--) G.deleteRow(r, i); });
    sel = { col: sel.col, row: rg.lo, anchor: rg.lo };
    wantGridFocus = true;
    render();
    say('Deleted ' + plural(rg.hi - rg.lo + 1, 'ingredient') + '.', { undo: true });
  }

  function deleteStepCmd() {
    if (!needStep()) return;
    var c = sel.col;
    if (!act(function (r) { return G.deleteStep(r, c); })) return;
    wantGridFocus = true;
    render();
    say('Deleted step ' + (c + 1) + '.', { undo: true });
  }

  // Moving past a merged cell takes small stages: first the ingredient leaves (or
  // joins) the merged cell in place, and the next press moves it. A short nudge
  // shows which way it went, and the message says what changed.
  // Says what a staged move did: left or joined a merged cell. Plain moves say nothing.
  function describeMove(res, name, dir, again) {
    if (res.kind === 'move') return;
    var cells = res.steps.map(function (s) { return '"' + (s.text || 'merged cell') + '" (step ' + s.step + ')'; }).join(', ');
    say(res.kind === 'exit'
      ? '"' + name + '" left ' + cells + '. ' + again + ' to move it ' + (dir < 0 ? 'up.' : 'down.')
      : '"' + name + '" joined ' + cells + '. ' + again + ' to move it within.');
  }

  // Keyboard fallback for dragging (Alt+Up/Down). Same stages as a drag.
  function moveRowCmd(dir) {
    if (!sel || sel.row < 0) return;
    var from = sel.row;
    var name = recipe().rows[from].text || 'Ingredient ' + (from + 1);
    var res = act(function (r) { return G.moveRow(r, from, dir); });
    if (!res) return;
    sel = { col: sel.col, row: res.row, anchor: res.row };
    wantGridFocus = true;
    render();
    var th = el.sheet.querySelector('th.ing[data-row="' + res.row + '"]');
    if (th) th.classList.add(res.kind === 'move' ? 'moved' : 'nudge-' + (dir < 0 ? 'up' : 'down'));
    if (res.kind === 'move') say('');
    else describeMove(res, name, dir, 'Press again');
  }

  // ---------- dragging ingredients ----------
  // The ingredient follows the pointer. Each step of the drag runs one model move:
  // leaving or joining a merged cell takes a small drag (STAGE_PX) and the row stays
  // put; changing places takes most of the neighbour's height. Changes are applied
  // live and recorded as one undo entry when the drag ends. Escape cancels.
  var STAGE_PX = 12;
  var rowDrag = null;

  function startRowDrag(row, e) {
    if (editing) commitEdit(false);
    closeMenu(false);
    hideHandles();
    sel = { col: -1, row: row, anchor: row };
    rowDrag = { row: row, anchorY: e.clientY, before: snapshot(), history: [], lastError: '' };
    document.body.classList.add('row-dragging');
    refreshSelection();
    dragVisual(e.clientY);
  }

  function nextDragStep(dir) {
    var res = G.moveRow(JSON.parse(snapshot()), rowDrag.row, dir);
    if (res.error) return { error: res.error };
    if (res.kind !== 'move') return { at: STAGE_PX, advance: STAGE_PX };
    var nb = el.sheet.querySelector('th.ing[data-row="' + (rowDrag.row + dir) + '"]');
    var h = nb ? nb.getBoundingClientRect().height : 40;
    // Trigger at 60% but advance a full row, so the move does not flip back at once.
    return { at: h * 0.6, advance: h };
  }

  function dragVisual(y) {
    var th = el.sheet.querySelector('th.ing[data-row="' + rowDrag.row + '"]');
    if (!th) return;
    th.classList.add('drag-lift');
    var off = y - rowDrag.anchorY;
    var lim = th.getBoundingClientRect().height;
    th.style.transform = 'translateY(' + Math.max(-lim, Math.min(lim, off)) + 'px)';
  }

  function onRowDragMove(e) {
    if (!rowDrag) return;
    // Scroll the page when dragging near the top or bottom of the window.
    var edge = 48;
    var dyScroll = e.clientY < edge ? -12 : e.clientY > window.innerHeight - edge ? 12 : 0;
    if (dyScroll) {
      var before = window.scrollY;
      window.scrollBy(0, dyScroll);
      rowDrag.anchorY -= window.scrollY - before;
    }
    for (var guard = 0; guard < 100; guard++) {
      var dy = e.clientY - rowDrag.anchorY;
      if (!dy) break;
      var dir = dy > 0 ? 1 : -1;
      // Dragging back retraces the last stage exactly, even where the rules alone could not
      // (a two-row merge that was left is a single cell, so it could not be rejoined).
      var last = rowDrag.history[rowDrag.history.length - 1];
      if (last && dir === -last.dir) {
        if (Math.abs(dy) < (last.kind === 'move' ? last.advance * 0.6 : STAGE_PX)) break;
        store.recipes[store.currentId] = JSON.parse(last.snap);
        rowDrag.row = last.row;
        rowDrag.anchorY -= last.dir * last.advance;
        rowDrag.history.pop();
        sel = { col: -1, row: last.row, anchor: last.row };
        render();
        say('');
        continue;
      }
      var step = nextDragStep(dir);
      if (step.error) {
        if (Math.abs(dy) > STAGE_PX && rowDrag.lastError !== step.error && !/^Already/.test(step.error)) {
          say(step.error, { error: true });
          rowDrag.lastError = step.error;
        }
        break;
      }
      if (Math.abs(dy) < step.at) break;
      var name = recipe().rows[rowDrag.row].text || 'Ingredient ' + (rowDrag.row + 1);
      var snap = snapshot();
      var res = G.moveRow(recipe(), rowDrag.row, dir);
      rowDrag.history.push({ snap: snap, row: rowDrag.row, dir: dir, kind: res.kind, advance: step.advance });
      rowDrag.row = res.row;
      rowDrag.anchorY += dir * step.advance;
      sel = { col: -1, row: res.row, anchor: res.row };
      render();
      describeMove(res, name, dir, 'Keep dragging');
    }
    dragVisual(e.clientY);
  }

  function endRowDrag(cancel) {
    var d = rowDrag;
    if (!d) return;
    rowDrag = null;
    document.body.classList.remove('row-dragging');
    var changed = snapshot() !== d.before;
    if (changed && cancel) {
      store.recipes[store.currentId] = JSON.parse(d.before);
      say('Move cancelled.');
    } else if (changed) {
      undoStack.push(d.before);
      if (undoStack.length > 200) undoStack.shift();
      redoStack = [];
      save();
    }
    wantGridFocus = true;
    render();
  }

  document.addEventListener('mousemove', onRowDragMove);
  document.addEventListener('mouseup', function () { if (rowDrag) endRowDrag(false); });
  document.addEventListener('keydown', function (e) {
    if (rowDrag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endRowDrag(true); }
  }, true);

  // ---------- dragging a cell to an empty area ----------
  // Drag the grip of a filled cell onto empty cells, in any step. The cell keeps its
  // merge height, so the area under the pointer must be that many empty rows. The
  // area is outlined green when the drop works and red when it does not. Nothing
  // changes until the mouse is released; Escape cancels. One drag is one undo entry.
  var cellDrag = null;
  var dragChip = null;

  function startCellDrag(td, e) {
    if (editing) commitEdit(false);
    closeMenu(false);
    hideHandles();
    var col = Number(td.dataset.col);
    var row = Number(td.dataset.row);
    select(col, row, false);
    td = el.sheet.querySelector('td[data-col="' + col + '"][data-row="' + row + '"]');
    if (!td) return;
    var seg = G.segmentAt(G.column(recipe(), col).step, row);
    cellDrag = { col: col, row: row, span: seg.cell.span, text: seg.cell.text, target: null, x: e.clientX, y: e.clientY };
    td.classList.add('cell-lifted');
    dragChip = mk('div', 'drag-chip', seg.cell.text);
    document.body.appendChild(dragChip);
    document.body.classList.add('cell-dragging');
    onCellDragMove(e);
  }

  function clearDropMarks() {
    var nodes = el.sheet.querySelectorAll('.drop-ok, .drop-bad');
    for (var i = 0; i < nodes.length; i++) nodes[i].classList.remove('drop-ok', 'drop-bad');
  }

  function onCellDragMove(e) {
    if (!cellDrag) return;
    cellDrag.x = e.clientX;
    cellDrag.y = e.clientY;
    dragChip.style.left = (e.clientX + 12) + 'px';
    dragChip.style.top = (e.clientY + 12) + 'px';
    clearDropMarks();
    cellDrag.target = null;
    var under = document.elementFromPoint(e.clientX, e.clientY);
    var td = under && under.closest ? under.closest('td.cell') : null;
    if (!td || !el.sheet.contains(td)) { dragChip.classList.remove('bad'); return; }
    var col = Number(td.dataset.col);
    var row = Number(td.dataset.row);
    var res = G.moveCell(JSON.parse(snapshot()), cellDrag.col, cellDrag.row, col, row);
    cellDrag.target = { col: col, row: row, error: res.error || '' };
    var cls = res.error ? 'drop-bad' : 'drop-ok';
    var last = Math.min(row + cellDrag.span, recipe().rows.length) - 1;
    var nodes = el.sheet.querySelectorAll('td[data-col="' + col + '"]');
    for (var i = 0; i < nodes.length; i++) {
      var s = Number(nodes[i].dataset.row);
      var en = Number(nodes[i].dataset.end);
      if (en >= row && s <= last) nodes[i].classList.add(cls);
    }
    dragChip.classList.toggle('bad', !!res.error);
  }

  function endCellDrag(cancel) {
    var d = cellDrag;
    if (!d) return;
    cellDrag = null;
    clearDropMarks();
    document.body.classList.remove('cell-dragging');
    if (dragChip) dragChip.remove();
    dragChip = null;
    var lifted = el.sheet.querySelector('.cell-lifted');
    if (lifted) lifted.classList.remove('cell-lifted');
    var t = d.target;
    if (cancel || !t) return;
    if (t.error) { say(t.error, { error: true }); return; }
    var res = act(function (r) { return G.moveCell(r, d.col, d.row, t.col, t.row); });
    if (!res) return;
    if (res.same) return;
    sel = { col: res.col, row: res.row, anchor: res.row };
    wantGridFocus = true;
    render();
    var node = el.sheet.querySelector('td[data-col="' + res.col + '"][data-row="' + res.row + '"]');
    if (node) node.classList.add('moved-in');
    say('Moved "' + res.text + '" to step ' + (res.col + 1) + ', ' + (res.span > 1 ? 'rows ' + (res.row + 1) + '–' + (res.row + res.span) : 'row ' + (res.row + 1)) + '.', { undo: true });
  }

  document.addEventListener('mousemove', onCellDragMove);
  document.addEventListener('mouseup', function () { if (cellDrag) endCellDrag(false); });
  document.addEventListener('keydown', function (e) {
    if (cellDrag && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endCellDrag(true); say('Move cancelled.'); }
  }, true);

  function moveStepCmd(dir) {
    if (!needStep()) return;
    var res = act(function (r) { return G.moveStep(r, sel.col, dir); });
    if (!res) return;
    sel = { col: res.col, row: sel.row, anchor: sel.row };
    wantGridFocus = true;
    render();
    if (res.crossed !== undefined) say('Step ' + (res.col + 1) + ' is now in "' + (res.crossed || 'Untitled section') + '".');
  }

  function clearCmd() {
    if (!sel) return;
    var c = sel.col;
    if (sel.row < 0) act(function (r) { return G.setTime(r, c, ''); });
    else {
      var rg = rawRange();
      var res = act(function (r) { return G.clear(r, c, rg.lo, rg.hi); });
      if (res && res.split) say('Cleared, so the merged cell was split. Empty cells stay unmerged.', { undo: true });
    }
    wantGridFocus = true;
    render();
  }

  // ---------- context menu ----------
  function openMenu(x, y, items) {
    closeMenu(false);
    el.menu.innerHTML = '';
    items.forEach(function (it) {
      if (it === '-') { el.menu.appendChild(mk('div', 'menu-sep')); return; }
      var b = mk('button', 'menu-item');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.disabled = !!it.disabled;
      b.appendChild(mk('span', '', it.label));
      if (it.keys) b.appendChild(mk('span', 'menu-keys', it.keys));
      b.addEventListener('click', function () { closeMenu(true); it.run(); });
      el.menu.appendChild(b);
    });
    el.menu.hidden = false;
    var w = el.menu.offsetWidth;
    var h = el.menu.offsetHeight;
    el.menu.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + 'px';
    el.menu.style.top = Math.max(8, Math.min(y, window.innerHeight - h - 8)) + 'px';
    var first = el.menu.querySelector('.menu-item:not(:disabled)');
    if (first) first.focus();
  }

  function closeMenu(refocus) {
    if (el.menu.hidden) return;
    el.menu.hidden = true;
    if (refocus) { wantGridFocus = true; refreshSelection(); }
  }

  // Menus stay short by target, as in a spreadsheet: moving ingredients lives on the
  // ingredient column, moving steps and joining sections on the step's time header.
  function insertStepItems(info) {
    return [
      { label: 'Insert step left', run: function () { addStepCmd('left'); } },
      { label: 'Insert step right', run: function () { addStepCmd('right'); } },
      { label: 'New section', disabled: !info.canSection, run: newSectionCmd }
    ];
  }

  function insertRowItems() {
    return [
      { label: 'Insert ingredient above', run: function () { addRowCmd('above'); } },
      { label: 'Insert ingredient below', run: function () { addRowCmd('below'); } }
    ];
  }

  function deleteRowItem() {
    return { label: rawRange().hi > rawRange().lo ? 'Delete ingredients' : 'Delete ingredient', run: deleteRowsCmd };
  }

  function menuForSelection() {
    var info = selInfo();
    var n = cols().length;
    if (sel.col < 0) {
      return [
        { label: 'Edit ingredient', keys: 'Enter', run: function () { startEdit(); } },
        '-'
      ].concat(insertRowItems(), [
        { label: 'Move up', keys: 'Alt+↑', disabled: sel.row <= 0, run: function () { moveRowCmd(-1); } },
        { label: 'Move down', keys: 'Alt+↓', disabled: sel.row >= recipe().rows.length - 1, run: function () { moveRowCmd(1); } },
        '-',
        deleteRowItem()
      ]);
    }
    var col = G.column(recipe(), sel.col);
    if (sel.row < 0) {
      return [
        { label: 'Edit time', keys: 'Enter', run: function () { startEdit(); } },
        { label: 'Clear time', keys: 'Del', run: clearCmd },
        '-'
      ].concat(insertStepItems(info), [
        { label: 'Merge section with previous', disabled: col.si === 0, run: function () { joinSectionCmd(col.si); } },
        { label: 'Remove section', disabled: recipe().sections.length < 2, run: function () { removeSectionCmd(col.si); } },
        { label: 'Move step left', keys: 'Alt+←', disabled: sel.col === 0, run: function () { moveStepCmd(-1); } },
        { label: 'Move step right', keys: 'Alt+→', disabled: sel.col === n - 1, run: function () { moveStepCmd(1); } },
        '-',
        { label: 'Delete step', run: deleteStepCmd }
      ]);
    }
    return [
      { label: 'Edit cell', keys: 'Enter', run: function () { startEdit(); } },
      { label: 'Clear', keys: 'Del', run: clearCmd },
      '-',
      { label: 'Merge cells', keys: 'Ctrl+M', disabled: !info.canMerge, run: mergeCmd },
      { label: 'Split cells', keys: 'Ctrl+M', disabled: !info.canSplit, run: splitCmd },
      '-'
    ].concat(insertRowItems(), insertStepItems(info), [
      '-',
      deleteRowItem(),
      { label: 'Delete step', run: deleteStepCmd }
    ]);
  }

  function menuForSection(si) {
    var r = recipe();
    return [
      { label: 'Rename section', run: function () { startSectionEdit(si); } },
      '-',
      { label: 'Merge with previous section', disabled: si === 0, run: function () { joinSectionCmd(si); } },
      { label: 'Merge with next section', disabled: si >= r.sections.length - 1, run: function () { joinSectionCmd(si + 1); } },
      '-',
      { label: 'Remove section', disabled: r.sections.length < 2, run: function () { removeSectionCmd(si); } }
    ];
  }

  function openMenuAtActive() {
    var node = activeCellEl();
    if (!node || !sel) return;
    var rect = node.getBoundingClientRect();
    openMenu(rect.left + 8, rect.bottom - 4, menuForSelection());
  }

  el.menu.addEventListener('keydown', function (e) {
    var items = Array.prototype.slice.call(el.menu.querySelectorAll('.menu-item:not(:disabled)'));
    var i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
    else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeMenu(true); }
  });

  // ---------- sheet events ----------
  // Mouse actions run on mousedown with the default prevented, so an open editor
  // is committed first and the click is not lost when the sheet re-renders.
  el.sheet.addEventListener('mousedown', function (e) {
    if (viewMode) return; // view mode is read-only: allow plain text selection
    if (e.target.closest('.cell-editor')) return;
    var grip = e.target.closest('.row-grip');
    if (grip) {
      e.preventDefault();
      if (e.button === 0) startRowDrag(Number(grip.closest('[data-row]').dataset.row), e);
      return;
    }
    var cgrip = e.target.closest('.cell-grip');
    if (cgrip) {
      e.preventDefault();
      if (e.button === 0) startCellDrag(cgrip.closest('td'), e);
      return;
    }
    var del = e.target.closest('.cell-del');
    if (del && del.closest('[data-section]')) {
      e.preventDefault();
      if (e.button !== 0) return;
      var si = Number(del.closest('[data-section]').dataset.section);
      if (editing) commitEdit(false);
      removeSectionCmd(si);
      return;
    }
    if (del) {
      e.preventDefault();
      if (e.button !== 0) return;
      var owner = del.closest('[data-col]');
      var dcol = Number(owner.dataset.col);
      var drow = Number(owner.dataset.row);
      if (editing) commitEdit(false);
      if (dcol < 0) { sel = { col: -1, row: drow, anchor: drow }; deleteRowsCmd(); }
      else { sel = { col: dcol, row: -1, anchor: -1 }; deleteStepCmd(); }
      return;
    }
    var target = e.target.closest('[data-col], [data-section], .ghost-col, .add-ingredient');
    if (!target) return;
    e.preventDefault();
    if (editing) commitEdit(false);
    if (e.button !== 0 && e.button !== 2) return;

    if (target.classList.contains('ghost-col')) { if (e.button === 0) addStepCmd('end'); return; }
    if (target.classList.contains('add-ingredient')) { if (e.button === 0) addRowCmd('end'); return; }
    if (target.dataset.section !== undefined) {
      if (e.button === 0) startSectionEdit(Number(target.dataset.section));
      return;
    }
    // The sheet may have re-rendered while committing, so find the cell again by position.
    var col = Number(target.dataset.col);
    var row = Number(target.dataset.row);
    var end = Number(target.dataset.end);
    if (e.button === 2) {
      if (!isSelected(col, row, end)) select(col, row, false);
      return;
    }
    if (row < 0) { select(col, -1, false); startEdit(); return; }
    select(col, row, e.shiftKey);
    if (e.detail === 2) { startEdit(); return; }
    dragging = true;
  });

  el.sheet.addEventListener('mouseover', function (e) {
    if (!dragging || !sel) return;
    var target = e.target.closest('[data-col]');
    if (!target || Number(target.dataset.col) !== sel.col) return;
    var row = Number(target.dataset.row);
    if (row < 0 || row === sel.row) return;
    sel.row = row;
    refreshSelection();
  });
  document.addEventListener('mouseup', function () { dragging = false; });

  el.sheet.addEventListener('contextmenu', function (e) {
    if (viewMode) return;
    if (e.target.closest('.cell-editor')) return;
    var band = e.target.closest('[data-section]');
    var cellEl = e.target.closest('[data-col]');
    if (!band && !cellEl) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY, band ? menuForSection(Number(band.dataset.section)) : menuForSelection());
  });

  // Keyboard users reach the sheet with Tab: pick up the focused cell as the selection.
  el.sheet.addEventListener('focusin', function (e) {
    if (sel || editing || viewMode) return;
    var t = e.target.closest('[data-col]');
    if (t) { sel = { col: Number(t.dataset.col), row: Number(t.dataset.row), anchor: Number(t.dataset.row) }; refreshSelection(); }
  });

  // Ghost buttons still work from the keyboard (Enter or Space produce a click with detail 0).
  el.sheet.addEventListener('click', function (e) {
    if (e.detail !== 0 || viewMode) return;
    if (e.target.closest('.add-step')) addStepCmd('end');
    else if (e.target.closest('.add-ingredient')) addRowCmd('end');
  });

  el.sheet.addEventListener('keydown', function (e) {
    if (viewMode || editing || e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
    var k = e.key;
    var ctrl = e.ctrlKey || e.metaKey;
    if (!sel) {
      if (k.indexOf('Arrow') === 0 || k === 'Enter') { e.preventDefault(); initSel(); }
      return;
    }
    var handled = true;
    if (k === 'ArrowUp' || k === 'ArrowDown') {
      var dr = k === 'ArrowUp' ? -1 : 1;
      if (e.altKey) moveRowCmd(dr); else move(0, dr, e.shiftKey);
    } else if (k === 'ArrowLeft' || k === 'ArrowRight') {
      var dc = k === 'ArrowLeft' ? -1 : 1;
      if (e.altKey) moveStepCmd(dc); else move(dc, 0, false);
    } else if (k === 'Tab') {
      handled = move(e.shiftKey ? -1 : 1, 0, false);
    } else if (k === 'Home') {
      move(-1 - sel.col, 0, false);
    } else if (k === 'End') {
      move(cols().length - 1 - sel.col, 0, false);
    } else if (k === 'Enter' || k === 'F2') {
      startEdit();
    } else if (k === 'Delete' || k === 'Backspace') {
      clearCmd();
    } else if (k === 'Escape') {
      sel.anchor = sel.row;
      refreshSelection();
    } else if (ctrl && k.toLowerCase() === 'm') {
      toggleMergeCmd();
    } else if (k === 'ContextMenu' || (k === 'F10' && e.shiftKey)) {
      openMenuAtActive();
    } else if (k.length === 1 && !ctrl && !e.altKey) {
      startEdit(k);
    } else {
      handled = false;
    }
    if (handled) e.preventDefault();
  });

  // ---------- edit / view mode ----------
  // The mode is saved with the recipes, so the app reopens the way it was left.
  function applyMode() {
    viewMode = !!store.viewMode;
    document.body.classList.toggle('view-mode', viewMode);
    el.editModeBtn.setAttribute('aria-checked', viewMode ? 'false' : 'true');
    el.viewModeBtn.setAttribute('aria-checked', viewMode ? 'true' : 'false');
  }

  function setMode(view) {
    if (!!store.viewMode === view) return;
    if (editing) commitEdit(false);
    closeMenu(false);
    hideHandles();
    store.viewMode = view;
    sel = null;
    save();
    say('');
    render();
  }

  el.editModeBtn.addEventListener('click', function () { setMode(false); });
  el.viewModeBtn.addEventListener('click', function () { setMode(true); });

  // Printing always uses the clean view layout.
  // Paper is always light, so the dark theme is switched off while printing.
  var printRestore = null;
  var printTheme = null;
  window.addEventListener('beforeprint', function () {
    printRestore = !!store.viewMode;
    printTheme = currentTheme();
    document.documentElement.setAttribute('data-theme', 'light');
    if (!printRestore) { store.viewMode = true; render(); }
  });
  window.addEventListener('afterprint', function () {
    if (printTheme) document.documentElement.setAttribute('data-theme', printTheme);
    printTheme = null;
    if (printRestore === false) { store.viewMode = false; render(); }
    printRestore = null;
  });

  // ---------- recipe-level ----------
  function switchRecipe(id) {
    store.currentId = id;
    resetHistory();
    save();
    say('');
    render();
  }

  function createRecipe() {
    switchRecipe(addRecipe(G.blank()));
    el.nameInput.focus();
    el.nameInput.select();
  }

  function duplicateRecipe() {
    var copy = G.normalizeRecipe(G.exportRecipe(recipe()));
    copy.name = (recipe().name || 'Untitled recipe') + ' (copy)';
    switchRecipe(addRecipe(copy));
    say('Duplicated.');
  }

  function deleteRecipe() {
    if (store.order.length <= 1) return;
    if (!window.confirm('Delete "' + recipe().name + '"? Export it first if you want a copy.')) return;
    var id = store.currentId;
    store.order = store.order.filter(function (x) { return x !== id; });
    delete store.recipes[id];
    switchRecipe(store.order[0]);
  }

  function slug(s) {
    return (s || 'recipe').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'recipe';
  }

  function exportJson() {
    var blob = new Blob([JSON.stringify(G.exportRecipe(recipe()), null, 2) + '\n'], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = slug(recipe().name) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    say('Exported ' + a.download + '.');
  }

  function importJson(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var raw = JSON.parse(String(reader.result));
        var list = Array.isArray(raw) ? raw : [raw];
        var lastId = null;
        list.forEach(function (item) {
          if (!item || typeof item !== 'object' || !(item.ingredients || item.tree || item.sections)) {
            throw new Error('this is not a recipe file.');
          }
          lastId = addRecipe(G.normalizeRecipe(item));
        });
        switchRecipe(lastId);
        say('Imported ' + plural(list.length, 'recipe') + '.');
      } catch (e) {
        say('Import failed: ' + e.message, { error: true });
      }
    };
    reader.onerror = function () { say('Could not read that file.', { error: true }); };
    reader.readAsText(file);
  }

  // ---------- wiring ----------
  el.recipeSelect.addEventListener('change', function () { switchRecipe(el.recipeSelect.value); });
  el.newBtn.addEventListener('click', createRecipe);
  el.dupBtn.addEventListener('click', duplicateRecipe);
  el.delBtn.addEventListener('click', deleteRecipe);
  el.undoBtn.addEventListener('click', undo);
  el.redoBtn.addEventListener('click', redo);
  el.exportBtn.addEventListener('click', exportJson);
  el.printBtn.addEventListener('click', function () { window.print(); });
  el.importBtn.addEventListener('click', function () { el.importFile.click(); });
  el.importFile.addEventListener('change', function () {
    importJson(el.importFile.files[0]);
    el.importFile.value = '';
  });

  // Toolbar commands return focus to the sheet, so typing carries on where it was.
  [
    [el.mergeBtn, mergeCmd],
    [el.splitBtn, splitCmd],
    [el.sectionBtn, newSectionCmd]
  ].forEach(function (pair) {
    pair[0].addEventListener('click', function () { wantGridFocus = true; pair[1](); });
  });

  wireInline(el.nameInput, function () { return recipe().name; }, 4);
  wireInline(el.servingsInput, function () { return recipe().servings; }, 4);
  el.nameInput.addEventListener('change', function () {
    var v = el.nameInput.value.trim() || 'Untitled recipe';
    act(function (r) { r.name = v; });
    el.nameInput.value = v;
    render();
  });
  el.servingsInput.addEventListener('change', function () {
    var v = el.servingsInput.value.trim();
    act(function (r) { r.servings = v === '' ? '' : (isNaN(Number(v)) ? v : Number(v)); });
    el.servingsInput.value = recipe().servings;
    render();
  });

  // ---------- theme ----------
  // The button switches between light and dark and remembers the choice. Until a choice is
  // made, the theme follows the system setting (the page sets it before first paint).
  function currentTheme() { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; }
  function applyTheme(t, remember) {
    document.documentElement.setAttribute('data-theme', t);
    var next = t === 'dark' ? 'light' : 'dark';
    el.themeBtn.title = 'Switch to ' + next + ' theme';
    el.themeBtn.setAttribute('aria-label', 'Switch to ' + next + ' theme');
    if (remember) { try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* private mode */ } }
  }
  function themeChosen() {
    try { var t = localStorage.getItem(THEME_KEY); return t === 'light' || t === 'dark'; } catch (e) { return false; }
  }
  el.themeBtn.addEventListener('click', function () { applyTheme(currentTheme() === 'dark' ? 'light' : 'dark', true); });
  applyTheme(currentTheme(), false);
  if (window.matchMedia) {
    var sysDark = matchMedia('(prefers-color-scheme: dark)');
    var follow = function () { if (!themeChosen()) applyTheme(sysDark.matches ? 'dark' : 'light', false); };
    if (sysDark.addEventListener) sysDark.addEventListener('change', follow);
  }

  document.addEventListener('mousedown', function (e) {
    if (!el.menu.hidden && !el.menu.contains(e.target)) closeMenu(false);
  });
  window.addEventListener('resize', function () { closeMenu(false); });
  window.addEventListener('scroll', function () { closeMenu(false); }, true);

  document.addEventListener('keydown', function (e) {
    var tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    var ctrl = e.ctrlKey || e.metaKey;
    var k = e.key.toLowerCase();
    if (viewMode) return;
    if (ctrl && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (ctrl && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
  });

  boot();

  // Test hook for the browser checks in tests/. Harmless in normal use.
  window.__app = {
    store: function () { return store; },
    sel: function () { return sel; },
    select: function (col, row, extend) { select(col, row, extend); },
    render: render,
    undo: undo,
    redo: redo,
    undoCount: function () { return undoStack.length; }
  };
})();
