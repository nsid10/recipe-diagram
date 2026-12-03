/*
 * Recipe tree model. No DOM code here.
 *
 * A recipe is { name, servings, setup: [text], sections: [name], tree: [node] }.
 * tree is a forest (list of top-level nodes). A node is either
 *   { id, type: 'ingredient', text }
 *   { id, type: 'action', action, temp?, minutes?, detail?, section?, inputs: [node, ...] }
 * An action merges its inputs into one result. The finished dish is the single
 * top-level action. While editing, several top-level pieces may exist.
 *
 * sections is an ordered list of names such as ["Prep", "Cook"]. The user defines
 * them. An action may name one in `section`. Columns of an earlier section always
 * sit left of columns of a later section. With no sections there are no boundaries.
 */
(function (root) {
  var counter = 0;
  function uid() {
    counter += 1;
    return 'n' + counter + Math.random().toString(36).slice(2, 6);
  }

  function ingredient(text) {
    return { id: uid(), type: 'ingredient', text: text };
  }

  function action(label, inputs, opts) {
    opts = opts || {};
    var n = { id: uid(), type: 'action', action: label, inputs: inputs || [] };
    if (opts.temp) n.temp = opts.temp;
    if (opts.minutes) n.minutes = opts.minutes;
    if (opts.detail) n.detail = opts.detail;
    if (opts.section) n.section = opts.section;
    return n;
  }

  // Text shown in an action cell: action, temperature, time, then detail.
  function actionLabel(n) {
    var parts = [n.action || ''];
    if (n.temp) parts.push(n.temp);
    if (n.minutes) parts.push(n.minutes + ' min.');
    if (n.detail) parts.push(n.detail);
    return parts.filter(Boolean).join(' ');
  }

  function locate(forest, id) {
    function walk(list, parent) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === id) return { list: list, index: i, parent: parent, node: list[i] };
        if (list[i].inputs) {
          var r = walk(list[i].inputs, list[i]);
          if (r) return r;
        }
      }
      return null;
    }
    return walk(forest, null);
  }

  function eachNode(forest, fn) {
    forest.forEach(function (n) {
      fn(n);
      if (n.inputs) eachNode(n.inputs, fn);
    });
  }

  // ---------- editing steps ----------

  // Wrap adjacent siblings in a new action node.
  function wrap(forest, ids, props) {
    if (!ids.length) return { error: 'Select at least one ingredient or action first.' };
    if (!props.action || !props.action.trim()) return { error: 'Type an action first, for example "whisk".' };
    var locs = ids.map(function (id) { return locate(forest, id); });
    if (locs.some(function (l) { return !l; })) return { error: 'Part of the selection no longer exists.' };
    var list = locs[0].list;
    if (locs.some(function (l) { return l.list !== list; })) {
      return { error: 'Selected items must be in the same group. Select items that feed the same step.' };
    }
    var idx = locs.map(function (l) { return l.index; }).sort(function (a, b) { return a - b; });
    for (var i = 1; i < idx.length; i++) {
      if (idx[i] !== idx[i - 1] + 1) {
        return { error: 'Selected items must sit next to each other. Move them together first.' };
      }
    }
    var nodes = list.splice(idx[0], idx.length);
    var n = action(props.action.trim(), nodes, props);
    list.splice(idx[0], 0, n);
    return { id: n.id };
  }

  // Remove an action but keep its inputs where it was.
  function unwrap(forest, id) {
    var l = locate(forest, id);
    if (!l || l.node.type !== 'action') return false;
    Array.prototype.splice.apply(l.list, [l.index, 1].concat(l.node.inputs));
    return true;
  }

  // Delete a node. An action left with no inputs is removed too.
  function remove(forest, id) {
    var l = locate(forest, id);
    if (!l) return false;
    l.list.splice(l.index, 1);
    if (l.parent && l.parent.inputs.length === 0) remove(forest, l.parent.id);
    return true;
  }

  function move(forest, id, dir) {
    var l = locate(forest, id);
    if (!l) return false;
    var j = l.index + dir;
    if (j < 0 || j >= l.list.length) return false;
    var tmp = l.list[j];
    l.list[j] = l.list[l.index];
    l.list[l.index] = tmp;
    return true;
  }

  function addInput(forest, parentId, text) {
    var l = locate(forest, parentId);
    if (!l || l.node.type !== 'action') return null;
    var n = ingredient(text);
    l.node.inputs.push(n);
    return n.id;
  }

  // Returns { ok: true } or { error }.
  function update(forest, id, props) {
    var l = locate(forest, id);
    if (!l) return { error: 'That item no longer exists.' };
    var n = l.node;
    if (n.type === 'ingredient') {
      n.text = props.label;
    } else {
      n.action = props.label;
      ['temp', 'minutes', 'detail'].forEach(function (k) {
        if (props[k]) n[k] = props[k];
        else delete n[k];
      });
      if (props.section) n.section = props.section;
      else delete n.section;
    }
    return { ok: true };
  }

  // Put every selected action in one section. An empty name means "auto".
  function setSection(forest, ids, name) {
    var count = 0;
    ids.forEach(function (id) {
      var l = locate(forest, id);
      if (!l || l.node.type !== 'action') return;
      if (name) l.node.section = name;
      else delete l.node.section;
      count++;
    });
    return count;
  }

  // ---------- editing sections ----------

  function cleanName(name) { return String(name || '').trim(); }
  function hasSection(recipe, name) {
    return recipe.sections.some(function (s) { return s.toLowerCase() === name.toLowerCase(); });
  }

  function addSection(recipe, name) {
    name = cleanName(name);
    if (!name) return { error: 'Type a section name first, for example "Prep".' };
    if (hasSection(recipe, name)) return { error: 'There is already a section called "' + name + '".' };
    recipe.sections.push(name);
    return { ok: true };
  }

  function renameSection(recipe, oldName, newName) {
    newName = cleanName(newName);
    if (!newName) return { error: 'A section needs a name.' };
    if (newName !== oldName && hasSection(recipe, newName)) return { error: 'There is already a section called "' + newName + '".' };
    var i = recipe.sections.indexOf(oldName);
    if (i < 0) return { error: 'That section no longer exists.' };
    recipe.sections[i] = newName;
    eachNode(recipe.tree, function (n) { if (n.section === oldName) n.section = newName; });
    return { ok: true };
  }

  // Steps in a removed section go back to "auto".
  function removeSection(recipe, name) {
    var i = recipe.sections.indexOf(name);
    if (i < 0) return { error: 'That section no longer exists.' };
    recipe.sections.splice(i, 1);
    eachNode(recipe.tree, function (n) { if (n.section === name) delete n.section; });
    return { ok: true };
  }

  function moveSection(recipe, name, dir) {
    var i = recipe.sections.indexOf(name);
    var j = i + dir;
    if (i < 0 || j < 0 || j >= recipe.sections.length) return { error: 'Already at the end.' };
    var tmp = recipe.sections[j];
    recipe.sections[j] = recipe.sections[i];
    recipe.sections[i] = tmp;
    return { ok: true };
  }

  // ---------- import, export, migration ----------

  // Older files used "phase": "prep". Convert: prep steps -> "Prep", other steps -> "Cook".
  function usesLegacyPhase(list) {
    return list.some(function (n) {
      return n && (n.phase === 'prep' || (Array.isArray(n.inputs) && usesLegacyPhase(n.inputs)));
    });
  }

  function normalizeNode(raw, legacy) {
    if (raw && Array.isArray(raw.inputs)) {
      var section = raw.section ? String(raw.section) : '';
      if (legacy) section = raw.phase === 'prep' ? 'Prep' : 'Cook';
      return action(String(raw.action || ''), raw.inputs.map(function (c) { return normalizeNode(c, legacy); }), {
        temp: raw.temp ? String(raw.temp) : '',
        minutes: Number(raw.minutes) > 0 ? Number(raw.minutes) : 0,
        detail: raw.detail ? String(raw.detail) : '',
        section: section
      });
    }
    return ingredient(String((raw && raw.text) || ''));
  }

  // Accepts imported JSON. Returns a clean recipe with fresh ids.
  function normalizeRecipe(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tree)) {
      throw new Error('Not a recipe file: expected an object with a "tree" list.');
    }
    var legacy = !Array.isArray(raw.sections) && usesLegacyPhase(raw.tree);
    var sections = legacy ? ['Prep', 'Cook'] : (Array.isArray(raw.sections) ? raw.sections : []);
    var seen = {};
    sections = sections.map(cleanName).filter(function (s) {
      var k = s.toLowerCase();
      if (!s || seen[k]) return false;
      seen[k] = true;
      return true;
    });
    var recipe = {
      name: String(raw.name || 'Untitled recipe'),
      servings: raw.servings === undefined || raw.servings === null ? '' : raw.servings,
      setup: Array.isArray(raw.setup) ? raw.setup.map(String) : [],
      sections: sections,
      tree: raw.tree.map(function (n) { return normalizeNode(n, legacy); })
    };
    // A step that names a section the recipe does not define goes back to "auto".
    eachNode(recipe.tree, function (n) {
      if (n.section && recipe.sections.indexOf(n.section) < 0) delete n.section;
    });
    return recipe;
  }

  // Recipes saved in the browser by an earlier version may still use "phase".
  function upgradeStored(recipe) {
    if (Array.isArray(recipe.sections)) return recipe;
    var legacy = usesLegacyPhase(recipe.tree);
    recipe.sections = legacy ? ['Prep', 'Cook'] : [];
    eachNode(recipe.tree, function (n) {
      if (n.type === 'action' && legacy) n.section = n.phase === 'prep' ? 'Prep' : 'Cook';
      delete n.phase;
    });
    return recipe;
  }

  function stripIds(n) {
    if (Array.isArray(n.inputs)) {
      var out = { action: n.action };
      if (n.section) out.section = n.section;
      if (n.temp) out.temp = n.temp;
      if (n.minutes) out.minutes = n.minutes;
      if (n.detail) out.detail = n.detail;
      out.inputs = n.inputs.map(stripIds);
      return out;
    }
    return { text: n.text };
  }

  function exportRecipe(r) {
    var out = { name: r.name, servings: r.servings, setup: r.setup.slice() };
    if (r.sections && r.sections.length) out.sections = r.sections.slice();
    out.tree = r.tree.map(stripIds);
    return out;
  }

  var api = {
    uid: uid, ingredient: ingredient, action: action, actionLabel: actionLabel, locate: locate,
    wrap: wrap, unwrap: unwrap, remove: remove, move: move, addInput: addInput, update: update,
    setSection: setSection, addSection: addSection, renameSection: renameSection,
    removeSection: removeSection, moveSection: moveSection,
    normalizeRecipe: normalizeRecipe, upgradeStored: upgradeStored, exportRecipe: exportRecipe
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ActionTree = api;
})(typeof window !== 'undefined' ? window : this);
