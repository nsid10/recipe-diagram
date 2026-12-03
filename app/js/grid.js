/*
 * Recipe sheet model. No DOM code here.
 *
 * A recipe is a sheet:
 *   rows      one per ingredient, top to bottom.
 *   sections  ordered groups of steps, such as Prep then Cook. A boundary between
 *             sections is simply where one section's steps end and the next begin,
 *             so sections can never overlap or interleave.
 *   steps     the columns, read left to right. Each step has a time and a list of
 *             cells covering every row. A cell can span several rows (a merge);
 *             merging only happens down a column, never across.
 *
 * Internal shape:
 *   { name, servings, setup: [text],
 *     rows: [{ text }],
 *     sections: [{ name, steps: [{ time, cells: [{ text, span }] }] }] }
 *
 * Column numbers used by the API are flat step indexes, 0 = first step.
 * The ingredient column is -1. Rows are 0-based.
 */
(function (root) {
  var counter = 0;
  function uid() {
    counter += 1;
    return Date.now().toString(36) + counter.toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function cell(text, span) { return { text: text || '', span: span || 1 }; }

  function emptyCells(n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(cell('', 1));
    return out;
  }

  function newStep(rowCount) { return { time: '', cells: emptyCells(rowCount) }; }
  function newSection(name, steps) { return { name: name || '', steps: steps || [] }; }

  // A new recipe starts with Prep and Cook, one empty step each, so both sections show.
  // They are ordinary sections: rename, join or delete them like any other.
  function blank(name) {
    return {
      name: name || 'New recipe', servings: '', setup: [], rows: [],
      sections: [newSection('Prep', [newStep(0)]), newSection('Cook', [newStep(0)])]
    };
  }

  // ---------- reading ----------
  function columns(r) {
    var out = [];
    r.sections.forEach(function (s, si) {
      s.steps.forEach(function (st, ki) { out.push({ step: st, section: s, si: si, ki: ki, index: out.length }); });
    });
    return out;
  }

  function column(r, c) { return columns(r)[c] || null; }

  function segments(step) {
    var out = [];
    var row = 0;
    step.cells.forEach(function (c, i) {
      out.push({ index: i, start: row, end: row + c.span - 1, cell: c });
      row += c.span;
    });
    return out;
  }

  function segmentAt(step, row) {
    var segs = segments(step);
    for (var i = 0; i < segs.length; i++) if (row >= segs[i].start && row <= segs[i].end) return segs[i];
    return null;
  }

  // ---------- grouping for view mode ----------
  // An ingredient's first action is the first cell, left to right, with text in its row.
  // Neighbouring ingredients whose first action is the same merged cell enter the recipe
  // together, so they form a group (for example four ingredients that are combined).
  // Returns one entry per row: { group, col, section } where col/section are -1 when the
  // ingredient has no action at all.
  function entryGroups(r) {
    var cols = columns(r);
    var first = r.rows.map(function (row, i) {
      for (var c = 0; c < cols.length; c++) {
        var seg = segmentAt(cols[c].step, i);
        if (seg && seg.cell.text) return { col: c, start: seg.start, section: cols[c].si };
      }
      return null;
    });
    var group = -1;
    return first.map(function (f, i) {
      var prev = first[i - 1];
      var same = i > 0 && f && prev && f.col === prev.col && f.start === prev.start;
      if (!same) group += 1;
      return { group: group, col: f ? f.col : -1, section: f ? f.section : -1 };
    });
  }

  // Lanes for view mode: where each thing goes next, across the empty cells in between.
  //   From ingredients: one lane per entry group, from the ingredient column to the step
  //   where the group enters. Skipped when skipEntry(sectionName) is true (e.g. Prep).
  //   From action cells: every filled cell sends its result to the next step that uses
  //   it, the first later column with a filled cell overlapping the same rows.
  // Neighbouring columns need no lane, so only lanes with empty columns between are kept.
  // Returns [{ from, to, first, last, source, target }]: from is -1 for ingredients;
  // first..last are the rows the lane covers; source/target are section indexes
  // (source -1 for ingredients).
  function flowLanes(r, skipEntry) {
    var cols = columns(r);
    var out = [];
    var groups = entryGroups(r);
    groups.forEach(function (g, i) {
      if (i > 0 && groups[i - 1].group === g.group) return; // each group once, at its first row
      if (g.col <= 0) return;
      if (skipEntry && skipEntry(r.sections[g.section].name)) return;
      var last = i;
      while (last + 1 < groups.length && groups[last + 1].group === g.group) last += 1;
      out.push({ from: -1, to: g.col, first: i, last: last, source: -1, target: g.section });
    });
    cols.forEach(function (col, s) {
      segments(col.step).forEach(function (seg) {
        if (!seg.cell.text) return;
        for (var c = s + 1; c < cols.length; c++) {
          var used = segments(cols[c].step).some(function (x) { return x.cell.text && x.end >= seg.start && x.start <= seg.end; });
          if (!used) continue;
          if (c > s + 1) out.push({ from: s, to: c, first: seg.start, last: seg.end, source: col.si, target: cols[c].si });
          return;
        }
      });
    });
    return out;
  }

  // ---------- time ----------
  // Turns "5", "5 min", "1 h 30 min", "1:30" or "5-10 min" into minutes. Unknown text counts as 0.
  function parseMinutes(text) {
    var t = String(text || '').toLowerCase().trim();
    if (!t) return 0;
    var clock = t.match(/^(\d+):(\d{1,2})$/);
    if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
    t = t.replace(/(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)/g, '$2'); // a range counts as its upper end
    if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t);
    var total = 0;
    var hours = t.match(/(\d+(?:\.\d+)?)\s*h/);
    if (hours) { total += Number(hours[1]) * 60; t = t.replace(hours[0], ''); }
    var mins = t.match(/(\d+(?:\.\d+)?)\s*m/);
    if (mins) total += Number(mins[1]);
    return total;
  }

  // A bare number means minutes.
  function formatTime(text) {
    var t = String(text || '').trim();
    return /^\d+(?:\.\d+)?$/.test(t) ? t + ' min' : t;
  }

  function formatMinutes(m) {
    if (!m) return '';
    var h = Math.floor(m / 60);
    var rest = Math.round((m - h * 60) * 10) / 10;
    if (!h) return rest + ' min';
    return h + ' h' + (rest ? ' ' + rest + ' min' : '');
  }

  function totals(r) {
    var per = r.sections.map(function (s) {
      var m = 0;
      s.steps.forEach(function (st) { m += parseMinutes(st.time); });
      return { name: s.name, minutes: m, steps: s.steps.length };
    });
    var total = 0;
    per.forEach(function (p) { total += p.minutes; });
    return { total: total, sections: per };
  }

  // ---------- rows ----------
  function insertRow(r, at, text) {
    at = Math.max(0, Math.min(at, r.rows.length));
    columns(r).forEach(function (col) {
      var seg = at < r.rows.length ? segmentAt(col.step, at) : null;
      if (seg && at > seg.start) seg.cell.span += 1; // inside a merged cell: it grows, like a spreadsheet
      else col.step.cells.splice(seg ? seg.index : col.step.cells.length, 0, cell('', 1));
    });
    r.rows.splice(at, 0, { text: text || '' });
    return at;
  }

  function deleteRow(r, at) {
    if (at < 0 || at >= r.rows.length) return { error: 'Pick an ingredient row first.' };
    columns(r).forEach(function (col) {
      var seg = segmentAt(col.step, at);
      seg.cell.span -= 1;
      if (seg.cell.span === 0) col.step.cells.splice(seg.index, 1);
    });
    r.rows.splice(at, 1);
    return { ok: true };
  }

  // Moves an ingredient one place up (dir -1) or down (+1). Merged cells are
  // handled in small stages, so the ingredient can stay inside a step's merged
  // cell or come out of it. Each call does exactly one of these:
  //   exit   the ingredient is on the edge of a merged cell it is moving away
  //          from: the merge shrinks to leave it out. The row does not move.
  //   enter  the next row belongs to a merged cell: the merge grows to take
  //          this ingredient in. The row does not move.
  //   move   the ingredient swaps places with its neighbour, carrying its own
  //          single cells along. Rows inside the same merge just reorder.
  // Result: { ok, kind, row, steps: [{ step, text }] } or { error }.
  function moveRow(r, at, dir) {
    var to = at + dir;
    if (at < 0 || at >= r.rows.length) return { error: 'Pick an ingredient row first.' };
    if (to < 0 || to >= r.rows.length) return { error: 'Already the ' + (dir < 0 ? 'first' : 'last') + ' ingredient.' };
    var cols = columns(r);

    var exits = [];
    cols.forEach(function (col, i) {
      var a = segmentAt(col.step, at);
      var edge = dir > 0 ? a.end === at : a.start === at;
      if (a.cell.span > 1 && edge) exits.push({ col: col, seg: a, step: i + 1 });
    });
    if (exits.length) {
      exits.forEach(function (e) {
        e.seg.cell.span -= 1;
        e.col.step.cells.splice(dir > 0 ? e.seg.index + 1 : e.seg.index, 0, cell('', 1));
      });
      return { ok: true, kind: 'exit', row: at, steps: exits.map(function (e) { return { step: e.step, text: e.seg.cell.text }; }) };
    }

    var enters = [];
    for (var i = 0; i < cols.length; i++) {
      var a = segmentAt(cols[i].step, at);
      var b = segmentAt(cols[i].step, to);
      if (a.index === b.index || b.cell.span < 2) continue;
      if (a.cell.text) {
        return { error: 'In step ' + (i + 1) + ' this ingredient has its own action ("' + a.cell.text + '"), so it cannot join "' +
          (b.cell.text || 'the merged cell') + '". Clear or move that action first.' };
      }
      enters.push({ col: cols[i], own: a, merge: b, step: i + 1 });
    }
    if (enters.length) {
      enters.forEach(function (e) {
        e.col.step.cells.splice(e.col.step.cells.indexOf(e.own.cell), 1);
        e.merge.cell.span += 1;
      });
      return { ok: true, kind: 'enter', row: at, steps: enters.map(function (e) { return { step: e.step, text: e.merge.cell.text }; }) };
    }

    // No merge edges left in the way: every step either shares one cell for both rows or has single cells.
    cols.forEach(function (col) {
      var a = segmentAt(col.step, at);
      var b = segmentAt(col.step, to);
      if (a.index === b.index) return;
      var t = a.cell.text;
      a.cell.text = b.cell.text;
      b.cell.text = t;
    });
    var row = r.rows[at];
    r.rows[at] = r.rows[to];
    r.rows[to] = row;
    return { ok: true, kind: 'move', row: to, steps: [] };
  }

  // ---------- steps (columns) ----------
  // side -1 inserts left of column c, +1 right of it. The new step joins c's section.
  // With no column given it is added at the end of the last section.
  function insertStep(r, c, side) {
    var cols = columns(r);
    var step = newStep(r.rows.length);
    if (c === undefined || c === null || c < 0 || !cols.length) {
      r.sections[r.sections.length - 1].steps.push(step);
      return cols.length;
    }
    var col = cols[Math.min(c, cols.length - 1)];
    var after = side > 0 ? 1 : 0;
    col.section.steps.splice(col.ki + after, 0, step);
    return col.index + after;
  }

  function dropEmptySections(r) {
    r.sections = r.sections.filter(function (s) { return s.steps.length; });
    if (!r.sections.length) r.sections.push(newSection('Steps'));
  }

  function deleteStep(r, c) {
    var col = column(r, c);
    if (!col) return { error: 'Pick a step first.' };
    col.section.steps.splice(col.ki, 1);
    dropEmptySections(r);
    return { ok: true };
  }

  // Within a section the step swaps with its neighbour. At a boundary it crosses
  // into the neighbouring section instead, so the boundary moves past it.
  function moveStep(r, c, dir) {
    var cols = columns(r);
    var a = cols[c];
    var b = cols[c + dir];
    if (!a) return { error: 'Pick a step first.' };
    if (!b) return { error: 'Already the ' + (dir < 0 ? 'first' : 'last') + ' step.' };
    if (a.si === b.si) {
      a.section.steps[a.ki] = b.step;
      a.section.steps[b.ki] = a.step;
      return { ok: true, col: c + dir };
    }
    a.section.steps.splice(a.ki, 1);
    if (dir > 0) b.section.steps.unshift(a.step);
    else b.section.steps.push(a.step);
    dropEmptySections(r);
    return { ok: true, col: c, crossed: b.section.name };
  }

  function setTime(r, c, text) {
    var col = column(r, c);
    if (!col) return { error: 'Pick a step first.' };
    col.step.time = formatTime(text);
    return { ok: true };
  }

  // ---------- cells ----------
  // Empty cells always stay unmerged: a merged cell that has lost its text falls
  // back to single cells. Returns how many merged cells were split.
  function settle(step) {
    var count = 0;
    segments(step).reverse().forEach(function (s) {
      if (s.cell.text || s.cell.span < 2) return;
      Array.prototype.splice.apply(step.cells, [s.index, 1].concat(emptyCells(s.cell.span)));
      count += 1;
    });
    return count;
  }

  function setText(r, c, row, text) {
    text = String(text || '').trim();
    if (c < 0) {
      if (!r.rows[row]) return { error: 'No such ingredient.' };
      r.rows[row].text = text;
      return { ok: true };
    }
    var col = column(r, c);
    var seg = col && segmentAt(col.step, row);
    if (!seg) return { error: 'No such cell.' };
    seg.cell.text = text;
    return { ok: true, split: settle(col.step) };
  }

  function textAt(r, c, row) {
    if (c < 0) return r.rows[row] ? r.rows[row].text : '';
    var col = column(r, c);
    var seg = col && segmentAt(col.step, row);
    return seg ? seg.cell.text : '';
  }

  function clear(r, c, r0, r1) {
    var lo = Math.min(r0, r1);
    var hi = Math.max(r0, r1);
    if (c < 0) {
      for (var i = lo; i <= hi; i++) if (r.rows[i]) r.rows[i].text = '';
      return { ok: true };
    }
    var col = column(r, c);
    if (!col) return { error: 'Pick a cell first.' };
    segments(col.step).forEach(function (s) { if (s.end >= lo && s.start <= hi) s.cell.text = ''; });
    return { ok: true, split: settle(col.step) };
  }

  // Moves a filled cell, with its merge height, to an empty area: the same number of
  // rows starting at toRow, in step toC (which may be another step). Every cell in
  // that area must be empty. The cell's own old place counts as free, so a cell can
  // slide a short way within its own step. The old place is left empty and unmerged.
  function moveCell(r, c, row, toC, toRow) {
    var from = column(r, c);
    var to = column(r, toC);
    if (!from || !to) return { error: 'Pick a cell and a step first.' };
    var seg = segmentAt(from.step, row);
    if (!seg) return { error: 'No such cell.' };
    if (!seg.cell.text) return { error: 'That cell is empty, so there is nothing to move.' };
    var span = seg.cell.span;
    if (toRow < 0 || toRow + span > r.rows.length) {
      return { error: 'A ' + span + '-row cell does not fit there. Drop it higher up.' };
    }
    if (c === toC && toRow === seg.start) return { ok: true, col: toC, row: toRow, same: true };
    for (var i = toRow; i < toRow + span; i++) {
      var t = segmentAt(to.step, i);
      var own = c === toC && t.index === seg.index;
      if (!own && t.cell.text) return { error: 'That area is not empty. Drop the cell on empty cells.' };
    }
    var text = seg.cell.text;
    from.step.cells.splice.apply(from.step.cells, [seg.index, 1].concat(emptyCells(span)));
    var first = segmentAt(to.step, toRow);
    to.step.cells.splice(first.index, span, cell(text, span));
    return { ok: true, col: toC, row: toRow, span: span, text: text };
  }

  // The range grows to whole merged cells, as in a spreadsheet. Texts are joined so nothing is lost.
  function merge(r, c, r0, r1) {
    if (c < 0) return { error: 'Ingredients each keep their own row. Merge cells in a step column instead.' };
    var col = column(r, c);
    if (!col) return { error: 'Pick cells in a step first.' };
    var a = segmentAt(col.step, Math.min(r0, r1));
    var b = segmentAt(col.step, Math.max(r0, r1));
    if (!a || !b) return { error: 'Pick cells in a step first.' };
    if (a.index === b.index) return { error: 'Select two or more cells in one step to merge them.' };
    var parts = col.step.cells.slice(a.index, b.index + 1);
    var texts = parts.map(function (p) { return p.text; }).filter(Boolean);
    if (!texts.length) return { error: 'Empty cells stay unmerged. Type an action in one of the cells first, then merge.' };
    col.step.cells.splice(a.index, parts.length, cell(texts.join(' '), b.end - a.start + 1));
    return { ok: true, start: a.start, end: b.end, joined: texts.length > 1 };
  }

  // Every merged cell touching the range splits back into single cells. The text stays in the top one.
  function split(r, c, r0, r1) {
    if (c < 0) return { error: 'Ingredient cells are never merged.' };
    var col = column(r, c);
    if (!col) return { error: 'Pick a merged cell first.' };
    var lo = Math.min(r0, r1);
    var hi = Math.max(r0, r1);
    var count = 0;
    segments(col.step).reverse().forEach(function (s) {
      if (s.end < lo || s.start > hi || s.cell.span < 2) return;
      var parts = [cell(s.cell.text, 1)].concat(emptyCells(s.cell.span - 1));
      Array.prototype.splice.apply(col.step.cells, [s.index, 1].concat(parts));
      count += 1;
    });
    return count ? { ok: true, count: count } : { error: 'Nothing to split. Select a merged cell.' };
  }

  // ---------- sections ----------
  function splitSection(r, c, name) {
    var col = column(r, c);
    if (!col) return { error: 'Pick a step first.' };
    if (col.ki === 0) return { error: 'This step already starts the section "' + col.section.name + '".' };
    var moved = col.section.steps.splice(col.ki);
    r.sections.splice(col.si + 1, 0, newSection(name || 'Section ' + (r.sections.length + 1), moved));
    return { ok: true, section: col.si + 1 };
  }

  // Merges section si into the one before it. The earlier section keeps its title
  // and takes over the steps.
  function joinSection(r, si) {
    if (si <= 0 || si >= r.sections.length) return { error: 'There is no section before this one to merge with.' };
    var prev = r.sections[si - 1];
    prev.steps = prev.steps.concat(r.sections[si].steps);
    r.sections.splice(si, 1);
    return { ok: true, section: si - 1 };
  }

  // Removes section si but keeps its steps: the section to its left inherits them.
  // The first section has nothing to its left, so the one after it takes them instead.
  function removeSection(r, si) {
    var s = r.sections[si];
    if (!s) return { error: 'No such section.' };
    if (r.sections.length < 2) return { error: 'This is the only section, so there is nowhere for its steps to go.' };
    var count = s.steps.length;
    var into = si > 0 ? si - 1 : 1;
    if (si > 0) r.sections[into].steps = r.sections[into].steps.concat(s.steps);
    else r.sections[into].steps = s.steps.concat(r.sections[into].steps);
    r.sections.splice(si, 1);
    return { ok: true, section: si > 0 ? into : 0, steps: count, removed: s.name };
  }

  function renameSection(r, si, name) {
    if (!r.sections[si]) return { error: 'No such section.' };
    r.sections[si].name = String(name || '').trim();
    return { ok: true };
  }

  // ---------- import / export ----------
  function fitCells(list, rowCount) {
    var out = [];
    var used = 0;
    (list || []).forEach(function (c) {
      if (used >= rowCount) return;
      var text = typeof c === 'string' ? c : (c && c.text) || '';
      var span = typeof c === 'object' && c ? Math.floor(Number(c.rows || c.span || 1)) : 1;
      span = Math.max(1, Math.min(span || 1, rowCount - used));
      out.push(cell(String(text).trim(), span));
      used += span;
    });
    return out.concat(emptyCells(rowCount - used));
  }

  function normalizeRecipe(raw) {
    raw = raw || {};
    if (Array.isArray(raw.tree) && !raw.ingredients) return fromLegacy(raw);
    var rows = (raw.ingredients || raw.rows || []).map(function (x) {
      return { text: String(typeof x === 'string' ? x : (x && x.text) || '').trim() };
    });
    var sections = (raw.sections || []).filter(function (s) { return s && typeof s === 'object'; }).map(function (s) {
      return newSection(String(s.name || '').trim(), (s.steps || []).map(function (st) {
        return { time: formatTime(st.time || (st.minutes ? String(st.minutes) : '')), cells: fitCells(st.cells, rows.length) };
      }));
    });
    var r = {
      name: String(raw.name || 'Untitled recipe').trim() || 'Untitled recipe',
      servings: raw.servings === undefined || raw.servings === null ? '' : raw.servings,
      setup: (raw.setup || []).map(function (s) { return String(s).trim(); }).filter(Boolean),
      rows: rows,
      sections: sections
    };
    dropEmptySections(r);
    settleAll(r);
    return r;
  }

  function settleAll(r) {
    r.sections.forEach(function (s) { s.steps.forEach(settle); });
  }

  function exportRecipe(r) {
    return {
      name: r.name,
      servings: r.servings,
      setup: r.setup.slice(),
      ingredients: r.rows.map(function (x) { return x.text; }),
      sections: r.sections.map(function (s) {
        return {
          name: s.name,
          steps: s.steps.map(function (st) {
            return {
              time: st.time,
              cells: st.cells.map(function (c) { return c.span > 1 ? { text: c.text, rows: c.span } : c.text; })
            };
          })
        };
      })
    };
  }

  // Older files stored a tree of actions. Lay the tree out with the old rules, then read the grid off it.
  function fromLegacy(raw) {
    var T = root.ActionTree;
    var L = root.ActionLayout;
    if (!T || !L) throw new Error('This file uses the older tree format, and the converter is not loaded.');
    var t = T.normalizeRecipe(raw);
    var lay = L.layout(t);
    var first = lay.setupCount + (lay.hasHeader ? 2 : 1);
    var rows = [];
    for (var i = 0; i < lay.bodyRows; i++) rows.push({ text: '' });
    var nSteps = Math.max(0, lay.cols - 1);
    var placed = [];
    var minutes = [];
    for (var k = 0; k < nSteps; k++) { placed.push({}); minutes.push(0); }

    lay.cells.forEach(function (c) {
      if (c.kind !== 'ingredient' && c.kind !== 'action') return;
      var row = c.row - first;
      if (c.col === 1) { rows[row].text = c.text; return; }
      var node = T.locate(t.tree, c.ids[0]).node;
      var text = [node.action, node.temp, node.detail].filter(Boolean).join(' ');
      placed[c.col - 2][row] = cell(text, c.rowspan);
      if (Number(node.minutes) > minutes[c.col - 2]) minutes[c.col - 2] = Number(node.minutes);
    });

    var steps = placed.map(function (byRow, k) {
      var cells = [];
      for (var row = 0; row < rows.length;) {
        var c = byRow[row] || cell('', 1);
        cells.push(c);
        row += c.span;
      }
      return { time: minutes[k] ? formatTime(String(minutes[k])) : '', cells: cells };
    });

    var sections = [];
    steps.forEach(function (st, k) {
      var col = k + 2;
      var name = 'Steps';
      lay.ranges.forEach(function (rg) { if (col >= rg.start && col <= rg.end) name = rg.name; });
      var last = sections[sections.length - 1];
      if (last && last.name === name) last.steps.push(st);
      else sections.push(newSection(name, [st]));
    });

    var r = { name: t.name, servings: t.servings, setup: t.setup.slice(), rows: rows, sections: sections };
    dropEmptySections(r);
    settleAll(r);
    return r;
  }

  var api = {
    uid: uid, blank: blank, columns: columns, column: column, segments: segments, segmentAt: segmentAt,
    entryGroups: entryGroups, flowLanes: flowLanes, parseMinutes: parseMinutes, formatTime: formatTime, formatMinutes: formatMinutes, totals: totals,
    insertRow: insertRow, deleteRow: deleteRow, moveRow: moveRow,
    insertStep: insertStep, deleteStep: deleteStep, moveStep: moveStep, setTime: setTime,
    setText: setText, textAt: textAt, clear: clear, merge: merge, split: split,
    moveCell: moveCell,
    splitSection: splitSection, joinSection: joinSection, removeSection: removeSection, renameSection: renameSection,
    normalizeRecipe: normalizeRecipe, exportRecipe: exportRecipe, fromLegacy: fromLegacy
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RecipeGrid = api;
})(typeof window !== 'undefined' ? window : this);
