/*
 * Turns a recipe tree into a grid of merged cells. No DOM code here.
 *
 * Rules:
 *  - Each ingredient gets one row, in tree order. Ingredients sit in column 1.
 *  - An action sits one column right of its right-most input and spans all
 *    the rows of its inputs.
 *  - The recipe may define sections, an ordered list of names chosen by the user
 *    (for example Prep, Cook). An action names the section it belongs to.
 *    Columns of an earlier section always sit left of columns of a later section,
 *    so reading left to right follows the section order.
 *  - An action with no section follows its inputs. A step cannot sit in an
 *    earlier section than a step that feeds it, so it moves to the later one.
 *  - With no sections there are no boundaries and no header row.
 *  - An input that finishes early shows blank "waiting" cells in the columns
 *    between it and the step that uses it. Adjacent waiting cells in one
 *    column merge into one tall cell.
 *  - Setup steps are full-width bands at the top. A header row under them
 *    labels the sections.
 *
 * Rows and columns are 1-based, as in CSS grid.
 */
(function (root) {
  var Tree = root.ActionTree || (typeof require !== 'undefined' ? require('./tree.js') : null);

  function isLeaf(node) {
    return node.type === 'ingredient' || !node.inputs || node.inputs.length === 0;
  }

  function layout(recipe) {
    var forest = recipe.tree || [];
    var sections = recipe.sections || [];
    var nSec = sections.length;
    var setup = (recipe.setup || []).filter(function (s) { return String(s).trim(); });

    // 1. Which section does each action end up in?
    var eff = {};
    var order = []; // actions with inputs, children before parents
    function effOf(node) {
      if (node.type === 'ingredient') return -1;
      var kids = (node.inputs || []).map(effOf);
      var explicit = node.section ? sections.indexOf(node.section) : -1;
      var e = nSec ? Math.max(explicit, Math.max.apply(null, kids.concat([0]))) : 0;
      eff[node.id] = e;
      if (!isLeaf(node)) order.push(node);
      return e;
    }
    forest.forEach(effOf);

    // 2. Which column does each action sit in? Section k starts after section k-1 ends.
    var colOf = {};
    var ends = [];
    for (var k = 0; k < Math.max(nSec, 1); k++) {
      var floor = k > 0 ? ends[k - 1] : 1;
      var widest = floor; // an empty section has no width
      order.forEach(function (node) {
        if (eff[node.id] !== k) return;
        var inputsEnd = Math.max.apply(null, node.inputs.map(function (c) {
          return c.type === 'ingredient' || isLeaf(c) ? 1 : colOf[c.id];
        }));
        colOf[node.id] = 1 + Math.max(inputsEnd, floor);
        widest = Math.max(widest, colOf[node.id]);
      });
      ends[k] = widest;
    }
    var maxCol = 1;
    order.forEach(function (n) { if (colOf[n.id] > maxCol) maxCol = colOf[n.id]; });

    // 3. Column range of each section, for header cells.
    var ranges = [];
    if (nSec) {
      sections.forEach(function (name, i) {
        var start = (i > 0 ? ends[i - 1] : 1) + 1;
        var end = ends[i];
        if (end >= start) ranges.push({ name: name, index: i, start: start, end: end });
      });
    }
    var hasHeader = forest.length > 0 && ranges.length > 0;
    function sectionAtCol(c) {
      for (var i = 0; i < ranges.length; i++) if (c >= ranges[i].start && c <= ranges[i].end) return ranges[i].index;
      return -1;
    }

    // 4. Rows and cells.
    var cells = [];
    var gaps = {}; // "parentId|col" -> [{start,end,ids}]
    var headerRow = setup.length + 1;
    var firstBodyRow = setup.length + (hasHeader ? 2 : 1);
    var nextRow = firstBodyRow;

    function visit(node) {
      if (isLeaf(node)) {
        var r = nextRow++;
        cells.push({
          kind: node.type === 'ingredient' ? 'ingredient' : 'action',
          section: node.type === 'ingredient' || !nSec ? -1 : eff[node.id],
          row: r, col: 1, rowspan: 1, colspan: 1,
          text: node.type === 'ingredient' ? node.text : Tree.actionLabel(node),
          ids: [node.id]
        });
        return { id: node.id, col: 1, start: r, end: r };
      }
      var kids = node.inputs.map(visit);
      var col = colOf[node.id];
      var start = kids[0].start;
      var end = kids[kids.length - 1].end;
      cells.push({
        kind: 'action', section: nSec ? eff[node.id] : -1,
        row: start, col: col, rowspan: end - start + 1, colspan: 1,
        text: Tree.actionLabel(node), ids: [node.id]
      });
      kids.forEach(function (kid) {
        for (var c = kid.col + 1; c < col; c++) {
          var key = node.id + '|' + c;
          (gaps[key] = gaps[key] || []).push({ start: kid.start, end: kid.end, ids: [kid.id] });
        }
      });
      return { id: node.id, col: col, start: start, end: end };
    }
    forest.forEach(visit);

    Object.keys(gaps).forEach(function (key) {
      var col = Number(key.split('|')[1]);
      var merged = [];
      gaps[key].forEach(function (g) {
        var last = merged[merged.length - 1];
        if (last && last.end + 1 === g.start) {
          last.end = g.end;
          last.ids = last.ids.concat(g.ids);
        } else {
          merged.push({ start: g.start, end: g.end, ids: g.ids.slice() });
        }
      });
      merged.forEach(function (g) {
        cells.push({
          kind: 'gap', section: sectionAtCol(col),
          row: g.start, col: col, rowspan: g.end - g.start + 1, colspan: 1,
          text: '', ids: g.ids
        });
      });
    });

    setup.forEach(function (text, i) {
      cells.push({ kind: 'setup', section: -1, row: i + 1, col: 1, rowspan: 1, colspan: maxCol, text: text, ids: [] });
    });

    if (hasHeader) {
      cells.push({ kind: 'header', section: -1, row: headerRow, col: 1, rowspan: 1, colspan: 1, text: 'Ingredients', ids: [] });
      ranges.forEach(function (rg) {
        cells.push({
          kind: 'header', section: rg.index, row: headerRow, col: rg.start,
          rowspan: 1, colspan: rg.end - rg.start + 1, text: rg.name, ids: []
        });
      });
    }

    function minutesOf(n) {
      var own = Number(n.minutes) > 0 ? Number(n.minutes) : 0;
      if (!n.inputs || !n.inputs.length) return own;
      return own + Math.max.apply(null, n.inputs.map(minutesOf));
    }
    var total = 0;
    forest.forEach(function (n) { total = Math.max(total, minutesOf(n)); });

    return {
      cols: maxCol,
      rows: nextRow - 1,
      bodyRows: nextRow - firstBodyRow,
      cells: cells,
      setupCount: setup.length,
      hasHeader: hasHeader,
      ranges: ranges,
      pieces: forest.length,
      totalMinutes: total
    };
  }

  var api = { layout: layout };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ActionLayout = api;
})(typeof window !== 'undefined' ? window : this);
