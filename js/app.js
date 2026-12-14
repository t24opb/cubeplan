/*
 CubePlanner — the page: state, tables, options and
 the wiring between the controls, the optimiser and the 3D views.
*/
(function () {
  'use strict';
  var P = window.SPPacker, D = window.SPData, X = window.SPExport;
  // The key keeps the product's first name so plans saved before the
  // rename are still found.
  var KEY = 'smartpallet.containerBuilder.v1';
  function $(id) { return document.getElementById(id); }

  var MODES = [['asOrdered', 'As ordered'], ['topUp', 'Top up'], ['trim', 'Trim']];
  var LOCK_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.6" fill="currentColor"/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
  var UNLOCK_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.3-1.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

  /** How the page starts: the example products in the library, nothing on order. */
  function fresh() {
    var state = exampleState();
    state.products = [];
    return state;
  }
  /** The example: the same library, with five of its products on order. */
  function exampleState() {
    var sample = D.sampleState();
    return { library: sample.library, products: sample.products, types: D.defaultContainers(), settings: { kpi: 85, maxChange: 5, gap: 5, heavyLow: true, balance: true }, choice: 'auto', example: true };
  }
  var CARTON_FIELDS = ['name', 'sku', 'l', 'w', 'h', 'weight', 'topLoad', 'tippable', 'colour', 'notes'];
  var EDIT_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M11.3 2.2l2.5 2.5-7.6 7.6-3.2.7.7-3.2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
  /** A library product with the same carton as an order line. */
  function libraryCopy(line) {
    var item = { id: D.newId(), qty: 0 };
    CARTON_FIELDS.forEach(function (key) { item[key] = line[key]; });
    return item;
  }
  // Business accounts. Signed in to a business, the library is that
  // business's shared products; otherwise the page works on its own.
  var Cloud = window.SPCloud || { available: false };
  function inBusiness() { return !!(Cloud.available && Cloud.user && Cloud.business && Cloud.paid()); }
  /** Signed in to a business that has not subscribed: the example only. */
  function needsToPay() { return !!(Cloud.available && Cloud.user && Cloud.business && !Cloud.paid()); }
  function businessKey(id) { return 'cubeplanner.business.' + id + '.v1'; }
  function storageKey() { return inBusiness() ? businessKey(Cloud.business.id) : KEY; }
  function blank() {
    return { library: [], products: [], types: D.defaultContainers(), settings: { kpi: 85, maxChange: 5, gap: 5, heavyLow: true, balance: true }, choice: 'auto', example: false };
  }

  function restore(key) {
    try {
      var saved = JSON.parse(window.localStorage.getItem(key || KEY));
      if (saved && Array.isArray(saved.products) && Array.isArray(saved.types) && saved.types.length && saved.settings) {
        // Saved before there was a library: every order line becomes a
        // library product too.
        if (!Array.isArray(saved.library)) saved.library = [];
        // Saved before stacking strength and weight balance: both start on.
        if (saved.settings.heavyLow === undefined) saved.settings.heavyLow = true;
        if (saved.settings.balance === undefined) saved.settings.balance = true;
        saved.products.forEach(function (line) {
          if (line.lib && saved.library.some(function (item) { return item.id === line.lib; })) return;
          var item = libraryCopy(line);
          saved.library.push(item);
          line.lib = item.id;
        });
        return saved;
      }
    } catch (ignore) { /* nothing saved, or storage is off */ }
    return null;
  }
  var saveTimer;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try { window.localStorage.setItem(storageKey(), JSON.stringify(state)); } catch (ignore) { /* storage is off */ }
    }, 300);
  }
  /** Writes the current order straight away, under the key it belongs to. */
  function saveNow(key) {
    clearTimeout(saveTimer);
    try { window.localStorage.setItem(key, JSON.stringify(state)); } catch (ignore) { /* storage is off */ }
  }

  var state = restore() || fresh();
  var result = null, shownMode = null, contIndex = 0, openId = null, litId = null;
  var viewer = null, cartonViewer = null, cartonHost = null;

  // ---------- formatting ----------
  function esc(text) {
    return String(text === undefined || text === null ? '' : text).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function int(n) { return Math.round(n).toLocaleString('en-AU'); }
  function num(n) { return (Math.round(n * 10) / 10).toLocaleString('en-AU'); }
  /** Rounded down, so a container just under the minimum never reads as meeting it. */
  function pct(fraction) { return (Math.floor(fraction * 1000 + 1e-6) / 10).toFixed(1) + '%'; }
  function signedPct(fraction) {
    var value = Math.round(fraction * 1000) / 10;
    return (value > 0 ? '+' : value < 0 ? '−' : '') + Math.abs(value).toFixed(1) + '%';
  }
  function m3(cubicCm) { return (cubicCm / 1e6).toFixed(1); }
  function plural(n, word) { return int(n) + ' ' + word + (n === 1 ? '' : 's'); }
  function product(id) { return state.products.filter(function (p) { return p.id === id; })[0]; }
  function libraryItem(id) { return state.library.filter(function (item) { return item.id === id; })[0]; }
  /** The order line for a library product, if it is on order. */
  function lineFor(libId) { return state.products.filter(function (p) { return p.lib === libId; })[0]; }
  function sizeText(p) {
    return num(p.l) + ' × ' + num(p.w) + ' × ' + num(p.h) + ' cm' + (p.weight > 0 ? ' · ' + num(p.weight) + ' kg' : '');
  }
  function plan() { return result && shownMode ? result[shownMode] : null; }

  // ---------- toast ----------
  var toastTimer;
  function toast(message, actionLabel, action) {
    var el = $('toast');
    el.innerHTML = esc(message) + (actionLabel ? ' <button type="button" class="link" id="toast-action" style="color:inherit;margin-left:8px">' + esc(actionLabel) + '</button>' : '');
    el.hidden = false;
    if (actionLabel) $('toast-action').addEventListener('click', function () { el.hidden = true; action(); });
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, actionLabel ? 8000 : 3200);
  }

  // ---------- rules ----------
  function renderRules() {
    $('type-chips').innerHTML = state.types.map(function (t) {
      return '<button type="button" class="chip" data-type="' + esc(t.id) + '" aria-pressed="' + (t.enabled !== false) + '">' + esc(t.name) + '</button>';
    }).join('');
    $('in-kpi').value = state.settings.kpi;
    $('out-kpi').textContent = state.settings.kpi + '%';
    $('in-change').value = state.settings.maxChange;
    $('in-gap').value = state.settings.gap;
    $('in-heavy').checked = !!state.settings.heavyLow;
    $('in-balance').checked = !!state.settings.balance;
    $('in-alone').checked = !!state.settings.alone;
  }

  function renderTypes() {
    $('types-body').innerHTML = state.types.map(function (t) {
      function cell(field, step) {
        return '<td><input class="cell-input" type="number" min="0" step="' + step + '" inputmode="decimal" data-type="' + esc(t.id) + '" data-tf="' + field + '" id="type-' + esc(t.id) + '-' + field + '" value="' + (t[field] || 0) + '" aria-label="' + esc(t.name) + ' ' + field + '"></td>';
      }
      return '<tr>' +
        '<td><input type="checkbox" data-type="' + esc(t.id) + '" data-tf="enabled" id="type-' + esc(t.id) + '-on" ' + (t.enabled !== false ? 'checked' : '') + ' aria-label="Use ' + esc(t.name) + '"></td>' +
        '<td class="left"><input type="text" data-type="' + esc(t.id) + '" data-tf="name" id="type-' + esc(t.id) + '-name" value="' + esc(t.name) + '" aria-label="Container name"></td>' +
        cell('length', 0.1) + cell('width', 0.1) + cell('height', 0.1) + cell('payload', 1) + cell('cost', 1) +
        '<td>' + (t.custom ? '<button type="button" class="btn quiet small danger" data-type="' + esc(t.id) + '" data-tf="remove">Remove</button>' : '') + '</td></tr>';
    }).join('');
  }

  // ---------- product library ----------
  /** A small drawing of the carton, to its own proportions. */
  /**
   A carton drawn from a corner. With `faces` (the photos the iPhone app
   took of its top, side and end) each photo is laid on its face, as the
   app draws it; a face with no photo is plain cardboard, and a dot
   keeps the product's colour in view. Without, a plain coloured box.
  */
  function cartonDrawing(l, w, h, colour, faces) {
    var c = Math.cos(Math.PI / 6);
    function at(x, y, z) { return [(x - y) * c, (x + y) * 0.5 - z]; }
    var p = { x: at(l, 0, 0), y: at(0, w, 0), xy: at(l, w, 0), z: at(0, 0, h), xz: at(l, 0, h), yz: at(0, w, h), xyz: at(l, w, h) };
    var all = Object.keys(p).map(function (key) { return p[key]; });
    var minX = Math.min.apply(null, all.map(function (q) { return q[0]; })), maxX = Math.max.apply(null, all.map(function (q) { return q[0]; }));
    var minY = Math.min.apply(null, all.map(function (q) { return q[1]; })), maxY = Math.max.apply(null, all.map(function (q) { return q[1]; }));
    var k = Math.min(50 / Math.max(1, maxX - minX), 40 / Math.max(1, maxY - minY));
    var ox = (54 - (maxX - minX) * k) / 2, oy = (44 - (maxY - minY) * k) / 2;
    function points(keys) {
      return keys.map(function (key) { return ((p[key][0] - minX) * k + ox).toFixed(1) + ',' + ((p[key][1] - minY) * k + oy).toFixed(1); }).join(' ');
    }
    if (faces) {
      function spot(key) { return [(p[key][0] - minX) * k + ox, (p[key][1] - minY) * k + oy]; }
      // A photo fills the face whose corner `o` is its top left, with
      // `u` its top right and `v` its bottom left.
      function face(url, o, u, v, keys, shade) {
        var a = spot(o), b = spot(u), d = spot(v);
        var matrix = [b[0] - a[0], b[1] - a[1], d[0] - a[0], d[1] - a[1], a[0], a[1]].map(function (n) { return n.toFixed(3); }).join(' ');
        return (url ? '<image href="' + esc(url) + '" width="1" height="1" preserveAspectRatio="none" transform="matrix(' + matrix + ')"/>'
                    : '<polygon fill="#c9a877" points="' + points(keys) + '"/>') +
          (shade ? '<polygon fill="#000" fill-opacity="' + shade + '" points="' + points(keys) + '"/>' : '') +
          '<polygon class="edge" fill="none" points="' + points(keys) + '"/>';
      }
      return '<svg viewBox="0 0 54 44" aria-hidden="true">' +
        face(faces.end, 'xyz', 'xz', 'xy', ['x', 'xy', 'xyz', 'xz'], 0.08) +
        face(faces.side, 'yz', 'xyz', 'y', ['y', 'xy', 'xyz', 'yz'], 0.2) +
        face(faces.top, 'z', 'xz', 'yz', ['z', 'xz', 'xyz', 'yz'], 0) +
        '<circle cx="5" cy="39" r="3.2" fill="' + esc(colour || '#c29e73') + '" stroke="#fff" stroke-width="1"/></svg>';
    }
    var fill = esc(colour || '#c29e73');
    return '<svg viewBox="0 0 54 44" aria-hidden="true">' +
      '<polygon class="edge" fill="' + fill + '" points="' + points(['x', 'xy', 'xyz', 'xz']) + '"/>' +
      '<polygon class="edge" fill="' + fill + '" points="' + points(['y', 'xy', 'xyz', 'yz']) + '"/>' +
      '<polygon fill="#000" fill-opacity="0.2" points="' + points(['y', 'xy', 'xyz', 'yz']) + '"/>' +
      '<polygon class="edge" fill="' + fill + '" points="' + points(['z', 'xz', 'xyz', 'yz']) + '"/>' +
      '<polygon fill="#fff" fill-opacity="0.28" points="' + points(['z', 'xz', 'xyz', 'yz']) + '"/></svg>';
  }

  /**
   The products the search box asks for: every word typed must be
   somewhere in the product's name, SKU or notes, as a whole word or any
   part of one. Nothing typed is every product.
  */
  function searched() {
    var words = $('lib-search').value.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return state.library;
    return state.library.filter(function (item) {
      var text = [item.name, item.sku, item.notes].join(' ').toLowerCase();
      return words.every(function (word) { return text.indexOf(word) >= 0; });
    });
  }
  /**
   The order the Products box lists its products in (owner, 14 Dec 2026:
   by SKU, by description, by date added, or by any other attribute).
   Only the list is put in order: the library itself is left as it is.
   A product with no date (one kept in this browser, not in a business)
   counts as added in the order it was put in the library.
  */
  var sortBy = 'name';
  try { sortBy = localStorage.getItem('cubeplanner.sort') || 'name'; } catch (ignore) { /* storage is off */ }
  function inOrder(list, by) {
    var place = {};
    state.library.forEach(function (item, i) { place[item.id] = i; });
    function text(a, b) { return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' }); }
    function byName(a, b) { return text(a.name, b.name) || place[a.id] - place[b.id]; }
    function when(item) { var t = item.added ? Date.parse(item.added) : NaN; return isNaN(t) ? null : t; }
    function newest(a, b) {
      var x = when(a), y = when(b);
      if (x !== null && y !== null && x !== y) return y - x;
      if ((x === null) !== (y === null)) return x === null ? -1 : 1;   // not yet saved anywhere: the newest
      return place[b.id] - place[a.id];
    }
    function biggest(size) { return function (a, b) { return size(b) - size(a) || byName(a, b); }; }
    var orders = {
      name: byName,
      // Products with no SKU come after those with one.
      sku: function (a, b) { return (a.sku ? 0 : 1) - (b.sku ? 0 : 1) || text(a.sku || '', b.sku || '') || byName(a, b); },
      added: newest,
      oldest: function (a, b) { return newest(b, a); },
      l: biggest(function (p) { return p.l; }),
      w: biggest(function (p) { return p.w; }),
      h: biggest(function (p) { return p.h; }),
      volume: biggest(function (p) { return p.l * p.w * p.h; }),
      weight: biggest(function (p) { return p.weight || 0; }),
    };
    return list.slice().sort(orders[by] || byName);
  }
  function addedOn(item) {
    var t = item.added ? new Date(item.added) : null;
    return t && !isNaN(t) ? 'Added ' + t.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  }
  function renderLibrary() {
    var all = state.library.length, found = inOrder(searched(), sortBy);
    var dated = sortBy === 'added' || sortBy === 'oldest';
    if ($('lib-sort').value !== sortBy) $('lib-sort').value = sortBy;
    var count = all ? (found.length < all ? found.length + ' of ' : '') + all + (all === 1 ? ' product' : ' products') : '';
    $('lib-count').textContent = inBusiness() ? Cloud.business.name + (count ? ' · ' + count : '') : count;
    $('lib-search-box').hidden = !all;
    $('lib-list').innerHTML = found.map(function (item) {
      var line = lineFor(item.id);
      return '<div class="lib-item" draggable="true" data-lib="' + item.id + '" title="Drag onto the container">' +
        '<span class="lib-box">' + cartonDrawing(item.l, item.w, item.h, item.colour, photos[item.id]) + '</span>' +
        '<span><span class="lib-name">' + esc(item.name) + (item.sku ? ' <span class="lib-sku">' + esc(item.sku) + '</span>' : '') + '</span><span class="lib-size">' + esc(num(item.l) + ' × ' + num(item.w) + ' × ' + num(item.h) + ' cm') + '</span>' +
        (dated && addedOn(item) ? '<span class="lib-size">' + esc(addedOn(item)) + '</span>' : '') +
        (item.notes ? '<span class="lib-note" title="' + esc(item.notes) + '">' + esc(item.notes) + '</span>' : '') +
        (line && line.qty > 0 ? '<span class="lib-in">' + int(line.qty) + ' in the load</span>' : '') + '</span>' +
        '<span class="lib-actions"><button type="button" class="lib-btn add" data-act="add" aria-label="Add ' + esc(item.name) + ' to the load" title="Add to the load">+</button>' +
        '<button type="button" class="lib-btn edit" data-act="edit" aria-label="Edit ' + esc(item.name) + '" title="Edit this product, or remove it">' + EDIT_ICON + '</button>' +
        '</span></div>';
    }).join('') || '<p class="lib-empty">' + (all
      ? 'No product has “' + esc($('lib-search').value.trim()) + '” in its name, SKU or notes.'
      : inBusiness()
        ? 'No products set up for ' + esc(Cloud.business.name) + ' yet. Press Add a product, or use Import products.'
        : 'No products yet. Press Add a product, or use Import products.') + '</p>';
  }

  /** A product from the Products box, opened to be changed. */
  var editing = null;
  function openEdit(libId) {
    var item = libraryItem(libId);
    if (!item) return;
    editing = libId;
    $('edit-title').textContent = 'Edit ' + item.name;
    $('edit-hint').textContent = inBusiness()
      ? 'Saved for everyone at ' + Cloud.business.name + '.' + (Cloud.hasNotes ? '' : ' Notes are kept in this browser only for now.')
      : 'Saved in this browser.';
    function blankable(value) { return value === null || value === undefined ? '' : value; }
    $('e-name').value = item.name; $('e-sku').value = item.sku || '';
    $('e-l').value = item.l; $('e-w').value = item.w; $('e-h').value = item.h;
    $('e-weight').value = item.weight > 0 ? item.weight : '';
    $('e-top').value = blankable(item.topLoad);
    $('e-tip').checked = !!item.tippable;
    $('e-notes').value = item.notes || '';
    note('edit-note', '');
    $('edit-save').disabled = false;
    // A product on the order is taken off the order first; in a
    // business only an admin removes a product.
    var remove = $('edit-remove'), onOrder = !!lineFor(libId), allowed = !inBusiness() || Cloud.isAdmin();
    remove.hidden = !allowed;
    remove.disabled = onOrder;
    remove.title = onOrder ? 'Take it off the order first' : inBusiness() ? 'Removes it for everyone at ' + Cloud.business.name : 'Removes it from the library';
    $('edit-sheet').hidden = false;
    $('e-name').focus();
  }
  /** A new product: the same sheet, empty. Nothing is made until Save. */
  var NEW_PRODUCT = 'new';
  function openNew() {
    editing = NEW_PRODUCT;
    $('edit-title').textContent = 'Add a product';
    $('edit-hint').textContent = inBusiness()
      ? 'Saved for everyone at ' + Cloud.business.name + '. Then drag it into the order.'
      : 'Saved in this browser. Then drag it into the order.';
    ['e-name', 'e-sku', 'e-l', 'e-w', 'e-h', 'e-weight', 'e-top', 'e-notes'].forEach(function (id) { $(id).value = ''; });
    $('e-tip').checked = false;
    note('edit-note', '');
    $('edit-save').disabled = false;
    $('edit-remove').hidden = true;
    $('edit-sheet').hidden = false;
    $('e-name').focus();
  }
  /** Takes a product out of the library, with a way back. */
  function forget(id) {
    var index = state.library.indexOf(libraryItem(id)), removed = state.library[index];
    if (index < 0 || lineFor(id)) return;
    if (inBusiness()) {
      // Removed for everyone in the business.
      Cloud.deleteProduct(id).then(function () {
        state.library.splice(index, 1);
        renderLibrary(); save();
        toast(removed.name + ' removed for everyone at ' + Cloud.business.name + '.', 'Undo', function () {
          var back = {};
          Object.keys(removed).forEach(function (key) { back[key] = removed[key]; });
          back.keepId = true;
          Cloud.addProducts([back], 'manual').then(function (saved) { state.library.splice(index, 0, saved[0]); renderLibrary(); save(); }).catch(cloudFailed);
        });
      }).catch(cloudFailed);
      return;
    }
    state.library.splice(index, 1);
    edited(); renderLibrary(); save();
    toast(removed.name + ' removed from the library.', 'Undo', function () { state.library.splice(index, 0, removed); renderLibrary(); save(); });
  }
  function saveEdit() {
    var fresh = editing === NEW_PRODUCT;
    var item = fresh ? null : editing && libraryItem(editing);
    if (!item && !fresh) { $('edit-sheet').hidden = true; return; }
    var next = {
      name: $('e-name').value.trim() || 'Carton', sku: $('e-sku').value.trim(),
      l: Math.round(+$('e-l').value * 10) / 10, w: Math.round(+$('e-w').value * 10) / 10, h: Math.round(+$('e-h').value * 10) / 10,
      weight: Math.max(0, +$('e-weight').value || 0),
      topLoad: $('e-top').value === '' ? null : Math.max(0, +$('e-top').value || 0),
      tippable: $('e-tip').checked,
      notes: $('e-notes').value.trim().slice(0, D.NOTES_MAX),
    };
    if (!(next.l > 0 && next.w > 0 && next.h > 0)) { note('edit-note', 'The length, width and height must each be more than 0.', true); return; }
    if (next.l > 2000 || next.w > 2000 || next.h > 2000) { note('edit-note', 'No side may be longer than 2,000 cm.', true); return; }
    if (fresh) {
      if (!$('e-name').value.trim()) { note('edit-note', 'Give the product a name.', true); $('e-name').focus(); return; }
      var draft = libraryCopy(D.product(next, state.library.length));
      var added = function (entry) {
        state.library.push(entry);
        editing = null;
        $('edit-sheet').hidden = true;
        edited(); renderLibrary(); save();
        toast(entry.name + ' added. Drag it into the order, or press +.');
      };
      if (!inBusiness()) { added(draft); return; }
      $('edit-save').disabled = true;
      note('edit-note', 'Saving…');
      Cloud.addProducts([draft], 'manual').then(function (saved) { added(saved[0]); }).catch(function (error) {
        $('edit-save').disabled = false;
        note('edit-note', 'That could not be saved for your business: ' + (error && error.message ? error.message : 'no connection') + '.', true);
      });
      return;
    }
    function done() {
      Object.keys(next).forEach(function (key) { item[key] = next[key]; });
      // The same carton on the order follows.
      state.products.forEach(function (line) {
        if (line.lib === item.id) CARTON_FIELDS.forEach(function (key) { line[key] = item[key]; });
      });
      editing = null;
      $('edit-sheet').hidden = true;
      edited();
      renderOrder(); recalc(true);
      toast(item.name + ' saved.');
    }
    if (!inBusiness()) { done(); return; }
    var sent = {};
    Object.keys(item).forEach(function (key) { sent[key] = item[key]; });
    Object.keys(next).forEach(function (key) { sent[key] = next[key]; });
    clearTimeout(shareTimers[item.id]);
    $('edit-save').disabled = true;
    note('edit-note', 'Saving…');
    Cloud.updateProduct(sent).then(done).catch(function (error) {
      $('edit-save').disabled = false;
      note('edit-note', 'That could not be saved for your business: ' + (error && error.message ? error.message : 'no connection') + '.', true);
    });
  }

  /** Asks how many cartons of a library product to add, offering what fits. */
  var adding = null;
  function openAdd(libId) {
    var item = libraryItem(libId);
    if (!item) return;
    var line = lineFor(libId);
    var candidate = {};
    Object.keys(item).forEach(function (key) { candidate[key] = item[key]; });
    candidate.id = line ? line.id : 'candidate';
    var room = P.roomFor(state.products, state.types, state.settings, candidate);
    adding = libId;
    $('add-title').textContent = 'Add ' + item.name;
    var hint;
    if (room.tooBig) hint = 'This carton is too big for the containers you have allowed, so it will be left out of the plan.';
    else if (room.containers === 0) hint = plural(room.count, 'carton') + ' would fill one container.';
    else if (room.opensNew) hint = 'The ' + plural(room.containers, 'container') + ' planned ' + (room.containers === 1 ? 'is' : 'are') + ' full. ' + plural(room.count, 'carton') + ' would fill one more.';
    else hint = plural(room.count, (line ? 'more ' : '') + 'carton') + ' fit in the space left in the ' + plural(room.containers, 'container') + ' already planned.';
    $('add-hint').textContent = hint;
    $('add-qty').value = Math.max(1, room.count);
    $('add-sheet').hidden = false;
    $('add-qty').focus();
    $('add-qty').select();
  }
  function confirmAdd() {
    var item = adding && libraryItem(adding);
    var qty = Math.max(0, Math.round(+$('add-qty').value || 0));
    $('add-sheet').hidden = true;
    adding = null;
    if (!item || !qty) return;
    var line = lineFor(item.id);
    if (line) line.qty += qty;
    else {
      line = D.orderLine(item, qty);
      state.products.push(line);
    }
    edited();
    // Show where it went: the product just added stands out in the picture.
    litId = line.id;
    renderOrder(); recalc();
    toast('Added ' + plural(qty, 'carton') + ' of ' + item.name + '.');
  }

  // ---------- order table ----------
  /** How many cartons − and + move a product by: 10, 100, 1,000, or one row of it. */
  function stepFor(p) {
    var step = state.settings.step || 100;
    return step === 'row' ? P.rowSize(p, state.types, state.settings) : +step;
  }

  function renderOrder() {
    var general = state.settings.maxChange;
    var rows = state.products.map(function (p) {
      var open = p.id === openId;
      var html = '<tr class="row' + (open ? ' open' : '') + (p.id === litId ? ' lit' : '') + '" data-id="' + p.id + '">' +
        '<td><button type="button" class="prod" data-act="open" aria-expanded="' + open + '"><i class="dot" style="background:' + esc(p.colour) + '"></i>' +
        '<span><span class="prod-name">' + esc(p.name) + '</span><span class="prod-size">' + esc(sizeText(p)) + '</span></span></button></td>' +
        '<td><span class="qty"><button type="button" class="nudge" data-nudge="-1" aria-label="' + int(stepFor(p)) + ' fewer cartons of ' + esc(p.name) + '" title="−' + int(stepFor(p)) + '">−</button>' +
        '<input class="cell-input" type="number" min="0" step="1" inputmode="numeric" data-f="qty" id="qty-' + p.id + '" value="' + p.qty + '" aria-label="Cartons of ' + esc(p.name) + ' ordered">' +
        '<button type="button" class="nudge" data-nudge="1" aria-label="' + int(stepFor(p)) + ' more cartons of ' + esc(p.name) + '" title="+' + int(stepFor(p)) + '">+</button></span></td>' +
        '<td><button type="button" class="lock" data-act="lock" aria-pressed="' + !!p.locked + '" aria-label="Lock the quantity of ' + esc(p.name) + '" title="' + (p.locked ? 'Locked: this quantity will not change' : 'Lock this quantity') + '">' + (p.locked ? LOCK_ICON : UNLOCK_ICON) + '</button></td>' +
        '<td><input class="cell-input narrow" type="number" min="0" max="100" step="1" inputmode="decimal" data-f="maxChange" id="lim-' + p.id + '" placeholder="' + general + '" value="' + (p.maxChange === null || p.maxChange === undefined ? '' : p.maxChange) + '"' + (p.locked ? ' disabled' : '') + ' aria-label="Limit for ' + esc(p.name) + ', per cent"></td>' +
        '<td class="planned" data-out="planned"></td>' +
        '<td class="row-end"><button type="button" class="row-remove" data-act="remove" aria-label="Remove ' + esc(p.name) + ' from the order" title="Remove from the order">−</button></td></tr>';
      if (open) {
        html += '<tr class="detail" data-id="' + p.id + '"><td colspan="6"><div class="detail-inner">' +
          '<div id="carton-slot"></div>' +
          '<div class="fields">' +
          field('wide', 'Name', 'name', 'text', p.name) + field('', 'SKU', 'sku', 'text', p.sku) +
          field('', 'Length cm', 'l', 'number', p.l) + field('', 'Width cm', 'w', 'number', p.w) + field('', 'Height cm', 'h', 'number', p.h) +
          field('', 'Weight kg', 'weight', 'number', p.weight) +
          field('wide', 'Max weight on top kg', 'topLoad', 'number', p.topLoad).replace('<input', '<input placeholder="No limit" title="The most weight one carton can carry on top of it. Leave empty for no limit of its own; 0 means nothing may be stacked on it."') +
          '<div class="field full"><label class="check" for="d-tip" style="font:inherit;letter-spacing:0;text-transform:none;color:inherit"><input type="checkbox" id="d-tip" data-f="tippable"' + (p.tippable ? ' checked' : '') + '>May be loaded on its side or end</label></div>' +
          '<div class="field full"><label for="d-notes">Notes</label><textarea id="d-notes" data-f="notes" rows="2" maxlength="' + D.NOTES_MAX + '" placeholder="Anything worth knowing about this product">' + esc(p.notes || '') + '</textarea></div>' +
          '<div class="detail-foot"><span id="d-vol"></span><button type="button" class="btn quiet small danger" data-act="remove">Remove product</button></div>' +
          '</div></div></td></tr>';
      }
      return html;
    }).join('');
    $('order-body').innerHTML = rows || '<tr class="empty"><td colspan="6"><div class="order-empty">' +
      '<strong>The order is empty</strong>' +
      '<span>Drag products in from the library on the left, or press + beside one.</span>' +
      (inBusiness() ? '' : '<button type="button" class="btn solid" data-example="1">Load the example order</button>' +
        '<span class="hint">Five flat-pack products, to see how it works.</span>') +
      '</div></td></tr>';
    document.querySelector('.order-table thead').hidden = !rows;
    $('step-bar').hidden = !rows;
    Array.prototype.forEach.call(document.querySelectorAll('#step-bar .step'), function (button) {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-step') === String(state.settings.step || 100)));
    });
    var slot = $('carton-slot');
    if (slot && openId) {
      slot.parentNode.replaceChild(cartonHost, slot);
      if (cartonViewer && cartonViewer.ok) cartonViewer.showCarton(product(openId), photos[product(openId).lib]);
    }
    updateOutputs();
  }
  function field(extra, label, key, type, value) {
    var id = 'd-' + key;
    return '<div class="field ' + extra + '"><label for="' + id + '">' + label + '</label><input id="' + id + '" data-f="' + key + '" type="' + type + '"' +
      (type === 'number' ? ' min="0" step="0.1" inputmode="decimal"' : '') + ' value="' + esc(value === undefined || value === null ? '' : value) + '"></div>';
  }

  function updateRowLabel(p) {
    var row = document.querySelector('#order-body tr.row[data-id="' + p.id + '"]');
    if (!row) return;
    row.querySelector('.prod-name').textContent = p.name;
    row.querySelector('.prod-size').textContent = sizeText(p);
  }

  function updateOutputs() {
    var shown = plan(), lines = {};
    if (shown && shown.lines) shown.lines.forEach(function (line) { lines[line.id] = line; });
    var oversize = result ? result.oversize.map(function (p) { return p.id; }) : [];
    function changed(by, of) {
      if (!by) return '';
      return '<small class="change ' + (by > 0 ? 'up' : 'down') + '">' + (by > 0 ? '+' : '−') + int(Math.abs(by)) +
        (of ? ' (' + signedPct(by / Math.max(1, of)) + ')' : '') + '</small>';
    }
    Array.prototype.forEach.call(document.querySelectorAll('#order-body tr.row'), function (row) {
      var id = row.getAttribute('data-id'), p = product(id), line = lines[id];
      var planned = row.querySelector('[data-out="planned"]');
      row.classList.toggle('lit', id === litId);
      if (oversize.indexOf(id) >= 0) { planned.innerHTML = '—<small class="change down">Too big</small>'; return; }
      if (!line) { planned.textContent = p && p.qty > 0 ? '—' : '0'; return; }
      planned.innerHTML = int(line.planned) + changed(line.change, line.ordered);
    });
    var foot = $('order-foot');
    if (!shown || !shown.lines || !state.products.length) { foot.innerHTML = ''; }
    else {
      foot.innerHTML = '<tr><td>' + m3(shown.orderedVolume) + ' m³ ordered · ' + m3(shown.plannedVolume) + ' m³ planned</td>' +
        '<td>' + int(shown.orderedCartons) + '</td><td></td><td></td><td>' + int(shown.plannedCartons) +
        changed(shown.plannedCartons - shown.orderedCartons, 0) + '</td><td></td></tr>';
    }
    var open = openId && product(openId), volume = $('d-vol');
    if (open && volume) {
      var each = open.l * open.w * open.h / 1e6;
      volume.textContent = each.toFixed(3) + ' m³ a carton · ' + (each * open.qty).toFixed(1) + ' m³ ordered';
    }
  }

  // ---------- options and advice ----------
  /** The three options as one row of switches; the detail of the one on screen goes on a line beneath. */
  function renderOptions() {
    var kpi = state.settings.kpi;
    $('options').innerHTML = MODES.map(function (mode) {
      var key = mode[0], o = result ? result[key] : null;
      if (!o || !o.feasible) {
        var why = !result || !result.asOrdered ? 'Nothing to load yet'
          : key === 'trim' ? (result.asOrdered.containers.length < 2 ? 'There is only one container, so nothing to trim' : 'Not possible within your limits')
          : 'Not possible';
        return '<button type="button" class="option" disabled title="' + why + '"><span class="state none">–</span><span class="option-text"><span class="option-name">' + mode[1] + '</span><span class="option-count"><small>' + (key === 'trim' ? 'not possible' : 'nothing to load') + '</small></span></span></button>';
      }
      var n = o.containers.length;
      var verdict = o.meetsKpi ? 'Every container is ' + kpi + '% full or more' : 'A container is under ' + kpi + '%';
      return '<button type="button" class="option" data-mode="' + key + '" aria-pressed="' + (key === shownMode) + '" title="' + verdict + '">' +
        '<span class="state ' + (o.meetsKpi ? 'good">✓' : 'bad">✕') + '</span>' +
        '<span class="option-text"><span class="option-name">' + mode[1] + '</span>' +
        '<span class="option-count">' + n + '<small> ' + (n === 1 ? 'container' : 'containers') + '</small></span></span>' +
        (key === result.recommended && result.anyPass ? '<span class="tag pick">Suggested</span>' : '') + '</button>';
    }).join('');
    var shown = plan(), summary = '';
    if (shown && shown.feasible) {
      var diff = shown.plannedCartons - shown.orderedCartons;
      summary = 'Emptiest container ' + pct(shown.minFill) + ' full · ' +
        (diff === 0 && shown.productsChanged === 0 ? 'no changes to the order'
          : (diff > 0 ? '+' : '−') + int(Math.abs(diff)) + ' cartons (' + signedPct(shown.changeFraction) + ' by volume)');
    }
    $('option-summary').textContent = summary;
  }
  var neededTimer, needed = null;
  function renderAdvice() {
    var el = $('advice'), kpi = state.settings.kpi;
    el.className = 'advice';
    if (!result || !result.asOrdered) {
      el.textContent = result && result.oversize.length ? 'None of these cartons fits in the containers you have allowed.' : '';
      return;
    }
    var text = '', a = result.asOrdered, best = result[result.recommended];
    if (result.anyPass) {
      if (result.recommended === 'asOrdered') {
        text = 'The order as it stands fills ' + plural(a.containers.length, 'container') + ', each at least ' + kpi + '% full. Nothing needs to change.';
      } else if (result.recommended === 'trim') {
        text = 'Trimming ' + signedPct(best.changeFraction).replace('−', '') + ' off the order saves a container: ' + best.containers.length + ' instead of ' + a.containers.length +
          ', each at least ' + kpi + '% full. ' + plural(best.productsChanged, 'product') + ' changed, none past its limit.';
      } else {
        text = 'Adding ' + signedPct(best.changeFraction).replace('+', '') + ' to the order fills the last container to ' + pct(best.minFill) + '. ' +
          plural(best.productsChanged, 'product') + ' changed, none past its limit. The paler cartons in the picture are the extras.';
      }
    } else {
      el.className = 'advice warn';
      var full = a.containers.slice(0, -1), fullMin = full.length ? Math.min.apply(null, full.map(function (c) { return c.use; })) : 1;
      text = 'No option gets every container to ' + kpi + '% within your limits.';
      if (fullMin * 100 < kpi) {
        text += ' These cartons pack to about ' + pct(fullMin) + ' of a container at best, so the minimum cannot be met. Lower it, or let more products be loaded on their side.';
      } else if (needed && needed.key === neededKey()) {
        text += needed.pct === null ? ' Even ±40% would not be enough. Allowing a smaller container type may help.'
          : ' Allowing ±' + needed.pct + '% would do it.';
      }
    }
    if (result.oversize.length) {
      text += ' ' + result.oversize.map(function (p) { return p.name; }).join(', ') + (result.oversize.length === 1 ? ' is' : ' are') + ' too big for the containers allowed and left out.';
    }
    var shown = plan(), uneven = [];
    if (shown) shown.containers.forEach(function (c, i) { if (c.balance && !c.balance.light && !c.balance.ok) uneven.push(i + 1); });
    if (uneven.length) {
      text += ' Container' + (uneven.length === 1 ? ' ' + uneven[0] + ' is' : 's ' + uneven.join(', ') + ' are') + ' out of balance' +
        (state.settings.balance ? ': the cartons only fit one way, so it could not be evened out.' : '. Switch on “Balance the weight” to rearrange.');
    }
    el.textContent = text;
    if (!result.anyPass && needed && needed.key === neededKey() && needed.pct !== null && el.textContent.indexOf('would do it') >= 0) {
      var button = document.createElement('button');
      button.type = 'button'; button.className = 'link'; button.textContent = 'Use ±' + needed.pct + '%';
      button.addEventListener('click', function () {
        state.settings.maxChange = needed.pct;
        renderRules(); renderOrder(); recalc();
      });
      el.appendChild(button);
    }
  }
  function neededKey() {
    return JSON.stringify([state.settings, state.types, state.products.map(function (p) { return [p.l, p.w, p.h, p.weight, p.qty, p.locked, p.maxChange, p.tippable, p.topLoad]; })]);
  }
  /** Works out, once the page is idle, how much change would be needed. */
  function scheduleNeeded() {
    clearTimeout(neededTimer);
    if (!result || !result.asOrdered || result.anyPass) return;
    var key = neededKey();
    if (needed && needed.key === key) return;
    neededTimer = setTimeout(function () {
      var s = state.settings;
      var found = P.changeNeeded(state.products, state.types, { kpi: s.kpi, gap: s.gap, maxChange: s.maxChange, effort: 4 }, 40);
      // The quick search uses fewer tries; confirm it at full effort.
      for (var tries = 0; found !== null && tries < 4; tries++) {
        if (P.optimise(state.products, state.types, { kpi: s.kpi, gap: s.gap, maxChange: found }).anyPass) break;
        found = found < 40 ? found + 1 : null;
      }
      needed = { key: key, pct: found };
      renderAdvice();
    }, 400);
  }

  // ---------- containers and stage ----------
  function renderContainers() {
    var shown = plan(), kpi = state.settings.kpi;
    if (!shown || !shown.containers.length) { $('containers').innerHTML = ''; return; }
    $('containers').innerHTML = shown.containers.map(function (c, i) {
      var ok = c.use * 100 >= kpi - 1e-9;
      var byWeight = c.weightFill > c.fill;
      var mix = Object.keys(c.counts).map(function (id) {
        var p = product(id);
        return '<span><i class="dot" style="background:' + esc(p ? p.colour : '#999') + '"></i>' + esc(p ? p.name : 'Product') + ' ' + int(c.counts[id]) + '</span>';
      }).join('');
      var facts = [m3(c.volume) + ' of ' + m3(c.capacity) + ' m³'];
      if (c.weight > 0) facts.push(int(c.weight) + (c.type.payload > 0 ? ' of ' + int(c.type.payload) : '') + ' kg' + (byWeight ? ' (at limit)' : ''));
      facts.push(plural(c.cartons, 'carton'));
      if (c.type.cost > 0) facts.push('$' + int(c.type.cost));
      var bal = balanceText(c);
      if (bal) facts.push('<span class="' + (bal.bad ? 'bal bad' : 'bal') + '" title="' + esc(bal.title) + '">' + esc(bal.short) + '</span>');
      // Until the new load's picture is drawn, the card keeps the one
      // it had, so it changes in place instead of going blank.
      var picture = thumbs[thumbKey(c)] || shownThumbs[i];
      shownThumbs[i] = picture;
      return '<button type="button" class="cont" data-cont="' + i + '" aria-pressed="' + (i === contIndex) + '">' +
        '<span class="cont-pic" data-thumb="' + i + '">' + (picture ? '<img alt="" src="' + picture + '">' : '') + '</span>' +
        '<span class="cont-head"><span class="cont-name">' + (i + 1) + ' · ' + esc(c.type.code || c.type.name) + '</span>' +
        '<span class="cont-fill ' + (ok ? 'good' : 'bad') + '">' + pct(c.use) + '</span></span>' +
        '<span class="bar" title="Minimum ' + kpi + '%"><span class="bar-fill ' + (ok ? '' : 'bad') + '" style="width:' + Math.min(100, c.use * 100).toFixed(1) + '%"></span><span class="bar-mark" style="left:' + kpi + '%"></span></span>' +
        '<span class="cont-facts">' + facts.join(' · ') + '</span>' +
        '<span class="mix">' + mix + '</span></button>';
    }).join('');
    drawThumbsSoon();
  }

  /**
   A container's weight balance in words. Shares are front (closed end)
   to doors, and side to side; out of balance is more than 60% in one half.
  */
  function balanceText(c) {
    var b = c.balance;
    if (!b) return null;
    function pair(share) { var a = Math.round(share * 100); return a + ' / ' + (100 - a); }
    var limit = Math.round(P.HALF_LIMIT * 100), problems = [];
    if (!b.light) {
      if (!b.lengthOk) problems.push(b.front > 0.5 ? 'front-heavy ' + pair(b.front) : 'door-heavy ' + pair(b.front));
      if (!b.sideOk) problems.push('heavy to one side ' + pair(Math.max(b.left, 1 - b.left)));
    }
    var title = Math.round(b.front * 100) + '% of the weight is in the front half (the closed end), ' + (100 - Math.round(b.front * 100)) + '% in the door half; ' +
      pair(Math.max(b.left, 1 - b.left)) + ' from side to side. ' +
      (b.light ? 'This load is too light for its balance to matter.' : 'No half should carry more than ' + limit + '%.') +
      (b.unweighed ? ' ' + plural(b.unweighed, 'carton') + ' with no weight left out.' : '');
    return {
      bad: problems.length > 0,
      short: problems.length ? problems.join(', ') : 'balance ' + pair(b.front) + (b.unweighed ? '*' : ''),
      long: problems.length ? 'Out of balance: ' + problems.join(', ') + ' (no half should carry more than ' + limit + '%)'
        : 'Weight balance: ' + pair(b.front) + ' front to doors, ' + pair(Math.max(b.left, 1 - b.left)) + ' side to side' + (b.light ? '' : ' (within ' + limit + ' / ' + (100 - limit) + ')'),
      title: title,
    };
  }

  // A small 3D picture of each container for its card. Drawn one at a
  // time once the page is idle, and kept until the load changes.
  var thumbs = {}, shownThumbs = [], thumbViewer = null, thumbTimer;
  function thumbKey(c) {
    return c.type.id + '|' + state.settings.gap + '|' + c.blocks.map(function (b) {
      var p = product(b.id);
      return [p ? (photosOn && pictures[p.lib] ? 'photos' : p.colour) : '', b.x, b.y, b.z, b.a, b.b, b.c, b.nx, b.ny, b.nz, b.tier].join(',');
    }).join(';');
  }
  function drawThumbsSoon() {
    clearTimeout(thumbTimer);
    if (!window.SPViewer) return;
    thumbTimer = setTimeout(function draw() {
      var shown = plan();
      if (!shown) return;
      if (!thumbViewer) thumbViewer = new window.SPViewer(document.createElement('div'), { still: { width: 640, height: 250 } });
      if (!thumbViewer.ok) return;
      var colours = {};
      state.products.forEach(function (p) { colours[p.id] = p.colour; });
      for (var i = 0; i < shown.containers.length; i++) {
        var key = thumbKey(shown.containers[i]);
        if (thumbs[key]) continue;
        // Keep only what is on screen: old loads are not coming back.
        if (Object.keys(thumbs).length > 60) thumbs = {};
        thumbs[key] = thumbViewer.picture(shown.containers[i], colours, state.settings.gap, cartonPictures());
        var slot = document.querySelector('.cont-pic[data-thumb="' + i + '"]');
        if (thumbs[key]) shownThumbs[i] = thumbs[key];
        if (slot && thumbs[key]) slot.innerHTML = '<img alt="" src="' + thumbs[key] + '">';
        thumbTimer = setTimeout(draw, 0);     // the next one, after the page has had a turn
        return;
      }
    }, 220);
  }

  function renderStage(keepView) {
    var shown = plan(), empty = $('stage-empty');
    var container = shown && shown.containers[contIndex];
    $('stage-foot').hidden = !container;
    if (!container) {
      empty.hidden = false;
      empty.textContent = 'Your containers appear here as you add products to the order.';
      $('stage-title').innerHTML = '';
      if (viewer && viewer.ok) { viewer._clear(); viewer.size = null; viewer.invalidate(); }
      return;
    }
    empty.hidden = true;
    $('stage-title').innerHTML = 'Container ' + (contIndex + 1) + ' of ' + shown.containers.length +
      '<small>' + esc(container.type.name) + ' · ' + pct(container.use) + ' full · ' + plural(container.cartons, 'carton') + '</small>';
    var colours = {};
    state.products.forEach(function (p) { colours[p.id] = p.colour; });
    if (viewer && viewer.ok) {
      viewer.showContainer(container, colours, state.settings.gap, keepView, cartonPictures());
      if (litId) viewer.setHighlight(litId);
    }
    var slider = $('in-seq');
    slider.max = container.cartons; slider.value = container.cartons;
    $('out-seq').textContent = int(container.cartons) + ' of ' + int(container.cartons);
  }

  // ---------- recalculation ----------
  function recalc(keepView) {
    result = P.optimise(state.products, state.types, state.settings);
    var wanted = state.choice !== 'auto' && result[state.choice] && result[state.choice].feasible ? state.choice : result.recommended;
    shownMode = wanted || null;
    var shown = plan();
    if (!shown || contIndex >= shown.containers.length) contIndex = 0;
    if (litId && !product(litId)) litId = null;
    renderOptions(); renderAdvice(); renderContainers(); renderStage(keepView); updateOutputs(); renderLibrary();
    save();
    scheduleNeeded();
  }
  var recalcTimer;
  function recalcSoon() { clearTimeout(recalcTimer); recalcTimer = setTimeout(function () { recalc(true); }, 90); }
  function edited() { state.example = false; }

  // ---------- business accounts ----------
  function cloudFailed(error) {
    toast('That could not be saved for your business: ' + (error && error.message ? error.message : 'no connection') + '.');
  }

  /** Sends a changed product to the business a moment after the last edit. */
  var shareTimers = {};
  function shareSoon(item) {
    if (!inBusiness()) return;
    clearTimeout(shareTimers[item.id]);
    shareTimers[item.id] = setTimeout(function () {
      delete shareTimers[item.id];
      if (inBusiness() && libraryItem(item.id)) Cloud.updateProduct(item).catch(cloudFailed);
    }, 700);
  }

  function renderAccount() {
    var el = $('account');
    if (!Cloud.available) { el.hidden = true; return; }
    if (!Cloud.user) {
      el.innerHTML = '<button type="button" class="btn quiet" data-account="create">Create account</button>' +
        '<button type="button" class="btn quiet" data-account="signin">Sign in</button>';
    } else if (Cloud.business) {
      el.innerHTML = '<button type="button" class="btn quiet" data-account="team" title="' + esc(Cloud.user.email) + '"><span class="who">' + esc(Cloud.business.name) + '</span></button>' +
        (needsToPay() ? '<button type="button" class="btn solid" data-account="pay">Subscribe</button>' : '') +
        '<button type="button" class="btn quiet" data-account="signout">Sign out</button>';
    } else {
      el.innerHTML = '<button type="button" class="btn quiet" data-account="signout">Sign out</button>';
    }
    $('btn-sample').hidden = inBusiness();
  }

  function resetView() {
    openId = null; litId = null; contIndex = 0; needed = null;
    renderRules(); renderTypes(); renderOrder(); recalc();
  }

  // The photos the iPhone app took of each product's carton, by product
  // id: { top, side, end }. Fetched after the list, a few at a time.
  var photos = {};
  // The same photos as loaded pictures, for the container view, which
  // needs them ready before it draws: { top, side, end } by product id.
  var pictures = {};
  // Cartons in the containers wear their photos, or (switched off with
  // the Photos button) their colours.
  var photosOn = true;
  try { photosOn = localStorage.getItem('cubeplanner.photos') !== 'off'; } catch (ignore) { /* storage is off */ }
  function loadPhotos(items) {
    var wanted = items.map(function (item) { return item.id; }).filter(function (id) { return !photos[id]; });
    if (!wanted.length) return;
    Cloud.photos(wanted, function (batch) {
      Object.keys(batch).forEach(function (id) {
        photos[id] = batch[id];
        var waiting = 0, loaded = {};
        ['top', 'side', 'end'].forEach(function (face) {
          if (!batch[id][face]) return;
          waiting++;
          var image = new Image();
          image.onload = function () { loaded[face] = image; done(); };
          image.onerror = done;
          image.src = batch[id][face];
        });
        function done() {
          if (--waiting > 0 || !Object.keys(loaded).length) return;
          pictures[id] = loaded;
          picturesArrived();
        }
      });
      renderLibrary();
      var open = openId && product(openId);
      if (open && batch[open.lib] && cartonViewer && cartonViewer.ok) cartonViewer.showCarton(open, photos[open.lib]);
    }).catch(function () { /* the plain drawings stay */ });
  }
  // Several products' pictures arrive together: the containers are drawn again once.
  var arrivedTimer;
  function picturesArrived() {
    clearTimeout(arrivedTimer);
    arrivedTimer = setTimeout(function () {
      if (!state.products.some(function (p) { return pictures[p.lib]; })) return;
      renderStage(true);
      renderContainers();
    }, 60);
  }
  /** For the container view: each product in the order that has photos, with its sizes. */
  function cartonPictures() {
    var out = {}, any = false;
    state.products.forEach(function (p) {
      var faces = pictures[p.lib];
      if (!faces) return;
      any = true;
      out[p.id] = { l: p.l, w: p.w, h: p.h, top: faces.top, side: faces.side, end: faces.end };
    });
    var button = $('btn-photos');
    if (button) { button.hidden = !any; button.setAttribute('aria-pressed', String(photosOn)); }
    return any && photosOn ? out : null;
  }

  /** The business's products become the library; the order follows them. */
  function applyLibrary(items) {
    items.forEach(function (item, index) { if (!item.colour) item.colour = D.COLOURS[index % D.COLOURS.length]; });
    // Until the shared library can hold stacking limits, the ones set
    // in this browser are kept here.
    if (!Cloud.stacking) {
      var limits = {};
      state.library.forEach(function (item) { if (item.topLoad !== null && item.topLoad !== undefined) limits[item.id] = item.topLoad; });
      items.forEach(function (item) { item.topLoad = limits[item.id] === undefined ? null : limits[item.id]; });
    }
    // The same for notes.
    if (!Cloud.hasNotes) {
      var kept = {};
      state.library.forEach(function (item) { if (item.notes) kept[item.id] = item.notes; });
      items.forEach(function (item) { item.notes = kept[item.id] || ''; });
    }
    state.library = items;
    loadPhotos(items);
    // A product a colleague has changed is changed here too; one they
    // have removed leaves the order.
    state.products = state.products.filter(function (line) { return !!libraryItem(line.lib); });
    state.products.forEach(function (line) {
      var item = libraryItem(line.lib);
      CARTON_FIELDS.forEach(function (key) { line[key] = item[key]; });
    });
    openId = null;
    renderOrder(); recalc();
  }

  /** Which set of data is on screen: a business's id, or null for this browser's own. */
  var showing = null;
  function onCloudChange() {
    renderAccount();
    if (Cloud.user) { $('signin-sheet').hidden = true; $('create-sheet').hidden = true; }
    // Another browser signed in with this login, which signed this one out.
    if (Cloud.elsewhere) {
      Cloud.elsewhere = false;
      $('pay-sheet').hidden = true;
      $('team-sheet').hidden = true;
      $('signin-password').value = '';
      $('signin-sheet').hidden = false;
      note('signin-note', 'This login has just been used to sign in on another computer or browser, so it was signed out here. A login works in one browser at a time. Sign in again to carry on here; each person in your business needs a login of their own.', true);
    }
    var needsBusiness = !!(Cloud.user && Cloud.ready && !Cloud.business);
    if (needsBusiness && $('business-sheet').hidden) {
      $('business-hint').textContent = 'You are signed in as ' + Cloud.user.email + '. If your business already uses CubePlanner, ask its admin to invite this address instead.';
      $('business-note').hidden = true;
    }
    $('business-sheet').hidden = !needsBusiness;
    // Signed in but not subscribed: say so once, over the example.
    if (needsToPay() && !payShown) { payShown = true; openPay(); }
    if (!needsToPay()) $('pay-sheet').hidden = true;
    var next = inBusiness() ? Cloud.business.id : null;
    if (next === showing) return;
    // Put away what is on screen under its own key before swapping.
    saveNow(showing ? businessKey(showing) : KEY);
    showing = next;
    if (!next) {
      state = restore(KEY) || fresh();
      resetView();
      return;
    }
    state = restore(businessKey(next)) || blank();
    state.example = false;
    resetView();
    Cloud.products().then(function (items) {
      if (showing === next) applyLibrary(items);
    }).catch(function (error) { toast('Your business\'s products could not be loaded: ' + error.message + '.'); });
  }

  var payShown = false;
  function openPay() {
    var admin = Cloud.isAdmin();
    var price = (window.CUBEPLANNER_CONFIG && window.CUBEPLANNER_CONFIG.planText) || '';
    // Paying on the website itself (Stripe) is offered only once it is switched on in js/config.js.
    var web = !!(window.CUBEPLANNER_CONFIG && window.CUBEPLANNER_CONFIG.webPayments);
    var lapsed = !!(Cloud.plan && Cloud.plan.source === 'apple');
    $('pay-title').textContent = 'Subscribe to use CubePlanner for ' + Cloud.business.name;
    var inApp = 'Already subscribed in the iPhone app? Sign in there with ' + Cloud.user.email + ' and this page opens.';
    $('pay-text').textContent = (lapsed ? 'The CubePlanner app subscription on this login has ended. ' : '') +
      (web
        ? 'Planning with your own products is ' + (price || 'a subscription') + '. ' + inApp
        : 'Planning with your own products comes with the CubePlanner iPhone app\'s subscription. In the app, open Settings and sign in to Business account with ' + Cloud.user.email + '.');
    $('pay-go').hidden = !web;
    $('pay-go-year').hidden = !web;
    $('pay-go').disabled = false;
    $('pay-go-year').disabled = false;
    $('pay-check').disabled = false;
    note('pay-note', '');
    $('pay-sheet').hidden = false;
  }

  /** Back from Stripe: the plan is recorded a moment later, so look a few times. */
  function awaitPlan() {
    var tries = 0;
    toast('Thank you. Switching your login on…');
    (function look() {
      tries++;
      Cloud.recheck().then(function () {
        if (Cloud.business && Cloud.paid()) { toast('You are subscribed. Your products are ready.'); return; }
        if (tries < 12) setTimeout(look, 2500);
        else toast('The payment went through but has not shown up here yet. Reload the page in a minute.');
      }).catch(function () { if (tries < 12) setTimeout(look, 2500); });
    })();
  }

  function note(id, message, bad) {
    var el = $(id);
    el.hidden = !message;
    el.textContent = message || '';
    el.className = 'sheet-note' + (bad ? ' bad' : '');
  }

  function renderTeam() {
    if (!inBusiness()) { $('team-sheet').hidden = true; return; }
    $('team-title').textContent = Cloud.business.name;
    $('team-hint').textContent = 'You are signed in as ' + Cloud.user.email + '. Everyone listed here sees the products set up for this business.';
    $('invite-form').hidden = !Cloud.isAdmin();
    var several = Cloud.businesses.length > 1;
    $('team-switch-field').hidden = !several;
    if (several) {
      $('team-switch').innerHTML = Cloud.businesses.map(function (b) {
        return '<option value="' + esc(b.id) + '"' + (b.id === Cloud.business.id ? ' selected' : '') + '>' + esc(b.name) + '</option>';
      }).join('');
    }
    $('team-billing').hidden = !(Cloud.plan && Cloud.plan.source === 'stripe');
    $('team-list').innerHTML = '<div class="team-row"><span class="role">Loading…</span></div>';
    var business = Cloud.business.id;
    Cloud.team().then(function (team) {
      if (!inBusiness() || Cloud.business.id !== business) return;
      var admin = Cloud.isAdmin();
      var rows = team.members.map(function (m) {
        var me = m.user_id === Cloud.user.id;
        return '<div class="team-row"><span class="email">' + esc(m.email || 'Unknown') + (me ? ' (you)' : '') + '</span><span class="side"><span class="role">' + (m.role === 'admin' ? 'Admin' : 'Member') + '</span>' +
          (admin || me ? '<button type="button" class="link" data-remove="' + esc(m.user_id) + '">' + (me ? 'Leave' : 'Remove') + '</button>' : '') + '</span></div>';
      });
      team.invitations.forEach(function (i) {
        rows.push('<div class="team-row"><span class="email">' + esc(i.email) + '</span><span class="side"><span class="role">Invited · joins when they sign in</span>' +
          '<button type="button" class="link" data-cancel="' + esc(i.id) + '">Cancel</button></span></div>');
      });
      $('team-list').innerHTML = rows.join('');
    }).catch(function (error) { note('team-note', error.message, true); });
  }

  function openSignIn() {
    $('create-sheet').hidden = true;
    if (!$('signin-email').value) $('signin-email').value = $('create-email').value;
    note('signin-note', '');
    $('signin-send').disabled = false;
    $('signin-go').disabled = false;
    $('signin-sheet').hidden = false;
    $('signin-email').focus();
  }

  /** A new person: an emailed link proves the address, then they set up a business. */
  function openCreate() {
    var config = window.CUBEPLANNER_CONFIG || {};
    $('signin-sheet').hidden = true;
    if (!$('create-email').value) $('create-email').value = $('signin-email').value;
    $('create-hint').textContent = 'We email you a link; open it to set up your business' +
      (config.webPayments && config.planText ? ' and subscribe: ' + config.planText + '.' : '.');
    note('create-note', '');
    $('create-go').disabled = false;
    $('create-sheet').hidden = false;
    $('create-email').focus();
  }

  function bindAccounts() {
    if (!Cloud.available) return;
    $('account').addEventListener('click', function (e) {
      var button = e.target.closest('[data-account]');
      if (!button) return;
      var what = button.getAttribute('data-account');
      if (what === 'signin') {
        openSignIn();
      } else if (what === 'create') {
        openCreate();
      } else if (what === 'signout') {
        Cloud.signOut().catch(cloudFailed);
      } else if (what === 'pay') {
        openPay();
      } else {
        note('team-note', '');
        $('team-sheet').hidden = false;
        renderTeam();
      }
    });
    $('signin-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var email = $('signin-email').value.trim(), password = $('signin-password').value;
      if (!email) return;
      if (!password) { note('signin-note', 'Enter your password, or use the emailed link below.', true); return; }
      $('signin-go').disabled = true;
      note('signin-note', 'Signing in…');
      Cloud.signIn(email, password).then(function () {
        $('signin-password').value = '';
        $('signin-go').disabled = false;
      }).catch(function (error) {
        $('signin-go').disabled = false;
        note('signin-note', /invalid login/i.test(error.message)
          ? 'That email and password do not match. If you have not set a password yet, use the emailed link below.'
          : 'Sign-in failed: ' + error.message, true);
      });
    });
    $('signin-send').addEventListener('click', function () {
      var email = $('signin-email').value.trim();
      if (!email) { note('signin-note', 'Enter your email first.', true); $('signin-email').focus(); return; }
      $('signin-send').disabled = true;
      note('signin-note', 'Sending…');
      Cloud.sendLink(email).then(function () {
        note('signin-note', 'A sign-in link is on its way to ' + email + '. Open it on this device and you will come back here signed in. It can take a minute to arrive.');
      }).catch(function (error) {
        $('signin-send').disabled = false;
        note('signin-note', 'The link could not be sent: ' + error.message, true);
      });
    });
    $('password-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var password = $('new-password').value;
      if (password.length < 8) { note('team-note', 'Use at least 8 characters.', true); return; }
      Cloud.setPassword(password).then(function () {
        $('new-password').value = '';
        note('team-note', 'Password saved. Next time, sign in with ' + Cloud.user.email + ' and this password, here or in the iPhone app.');
      }).catch(function (error) { note('team-note', 'The password could not be saved: ' + error.message, true); });
    });
    $('signin-cancel').addEventListener('click', function () { $('signin-sheet').hidden = true; });
    $('signin-create').addEventListener('click', openCreate);
    $('create-signin').addEventListener('click', openSignIn);
    $('create-cancel').addEventListener('click', function () { $('create-sheet').hidden = true; });
    $('create-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var email = $('create-email').value.trim();
      if (!email) return;
      $('create-go').disabled = true;
      note('create-note', 'Sending…');
      Cloud.sendLink(email).then(function () {
        note('create-note', 'A link is on its way to ' + email + '. Open it on this device and you will come back here signed in. It can take a minute to arrive.');
      }).catch(function (error) {
        $('create-go').disabled = false;
        note('create-note', 'The link could not be sent: ' + error.message, true);
      });
    });
    $('business-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var name = $('business-name').value.trim(), password = $('business-password').value;
      if (!name) return;
      if (password.length < 8) { note('business-note', 'Use at least 8 characters for the password.', true); return; }
      note('business-note', 'Creating…');
      Cloud.setPassword(password).then(function () {
        $('business-password').value = '';
        return Cloud.createBusiness(name);
      }).catch(function (error) { note('business-note', error.message, true); });
    });
    $('business-signout').addEventListener('click', function () { Cloud.signOut().catch(cloudFailed); });
    $('team-close').addEventListener('click', function () { $('team-sheet').hidden = true; });
    $('pay-later').addEventListener('click', function () { $('pay-sheet').hidden = true; });
    $('pay-check').addEventListener('click', function () {
      $('pay-check').disabled = true;
      note('pay-note', 'Checking…');
      Cloud.recheck().then(function () {
        $('pay-check').disabled = false;
        if (Cloud.business && Cloud.paid()) toast('Your subscription was found. Your products are ready.');
        else note('pay-note', 'No subscription was found for ' + (Cloud.user ? Cloud.user.email : 'this login') + ' yet. Check that the app is signed in with the same email, then try again.', true);
      }).catch(function (error) { $('pay-check').disabled = false; note('pay-note', error.message, true); });
    });
    function subscribe(plan) {
      $('pay-go').disabled = true;
      $('pay-go-year').disabled = true;
      note('pay-note', 'Opening the secure payment page…');
      Cloud.billing('checkout', plan).then(function (url) { window.location.href = url; }).catch(function (error) {
        $('pay-go').disabled = false;
        $('pay-go-year').disabled = false;
        note('pay-note', error.message, true);
      });
    }
    $('pay-go').addEventListener('click', function () { subscribe('monthly'); });
    $('pay-go-year').addEventListener('click', function () { subscribe('yearly'); });
    $('team-billing').addEventListener('click', function () {
      note('team-note', 'Opening your subscription…');
      Cloud.billing('portal').then(function (url) { window.location.href = url; }).catch(function (error) { note('team-note', error.message, true); });
    });
    $('team-switch').addEventListener('change', function () { Cloud.choose(this.value); renderTeam(); });
    $('invite-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var email = $('invite-email').value.trim().toLowerCase();
      if (!email) return;
      Cloud.invite(email, $('invite-role').value).then(function () {
        $('invite-email').value = '';
        note('team-note', email + ' is invited. Ask them to open this site and sign in with that address; they join ' + Cloud.business.name + ' as soon as they do.');
        renderTeam();
      }).catch(function (error) {
        note('team-note', /duplicate|unique/i.test(error.message) ? 'That address has already been invited.' : error.message, true);
      });
    });
    $('team-list').addEventListener('click', function (e) {
      var remove = e.target.closest('[data-remove]'), cancel = e.target.closest('[data-cancel]');
      if (cancel) {
        Cloud.cancelInvitation(cancel.getAttribute('data-cancel')).then(renderTeam).catch(function (error) { note('team-note', error.message, true); });
      } else if (remove) {
        var person = remove.getAttribute('data-remove'), me = person === Cloud.user.id;
        Cloud.removeMember(person).then(function () {
          if (me) { $('team-sheet').hidden = true; window.location.reload(); } else renderTeam();
        }).catch(function (error) { note('team-note', error.message, true); });
      }
    });
  }

  // ---------- copy ----------
  /** The container on screen as a short note anyone can read: what it is, how full, and what goes in it. */
  function planText() {
    var shown = plan(), c = shown && shown.containers[contIndex];
    if (!c) return '';
    var today = new Date().toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
    var out = [
      'CubePlanner load plan · ' + today,
      'Container ' + (contIndex + 1) + ' of ' + shown.containers.length + ': ' + c.type.name,
      '',
      pct(c.use) + ' full · ' + m3(c.volume) + ' of ' + m3(c.capacity) + ' m³' +
        (c.weight > 0 ? ' · ' + int(c.weight) + ' kg' + (c.type.payload > 0 ? ' of ' + int(c.type.payload) + ' kg' : '') : '') +
        ' · ' + plural(c.cartons, 'carton'),
    ];
    var bal = balanceText(c);
    if (bal) out.push(bal.long);
    out.push('', 'Load:');
    Object.keys(c.counts).map(function (id) { return { p: product(id) || {}, n: c.counts[id] }; })
      .sort(function (a, b) { return b.n - a.n; })
      .forEach(function (row) {
        var p = row.p;
        out.push('  ' + int(row.n) + ' × ' + (p.name || 'Product') + (p.sku ? ' (' + p.sku + ')' : '') +
          (p.l ? ' — ' + num(p.l) + ' × ' + num(p.w) + ' × ' + num(p.h) + ' cm' : '') +
          (p.weight > 0 ? ', ' + int(row.n * p.weight) + ' kg' : ''));
      });
    return out.join('\n');
  }
  function copyPlan() {
    var text = planText();
    if (!text) { toast('There is no plan to copy yet.'); return; }
    function fallback() {
      $('copy-text').value = text;
      $('copy-sheet').hidden = false;
      $('copy-text').focus(); $('copy-text').select();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('Container ' + (contIndex + 1) + ' copied. Paste it into an email or a message.'); }, fallback);
    } else fallback();
  }

  // ---------- export ----------
  /** Hands the browser a file to save. */
  function download(name, content, type) {
    var link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([content], { type: type }));
    link.download = name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(link.href); }, 4000);
  }

  /**
   The plan on screen as the sheets of an Excel workbook: every
   container, what goes in each, the order beside what is planned, and
   the blocks of each container in the order they are loaded.
  */
  function planSheets() {
    var shown = plan();
    if (!shown || !shown.containers.length) return null;
    function round(n, places) { var k = Math.pow(10, places); return Math.round(n * k) / k; }
    function blankable(n) { return n > 0 ? n : ''; }
    var conts = shown.containers;
    var anyCost = conts.some(function (c) { return c.type.cost > 0; });
    var anyBalance = conts.some(function (c) { return !!c.balance; });

    var containers = {
      name: 'Containers',
      columns: [{ title: 'Container', width: 10 }, { title: 'Type', width: 18 }, { title: 'Utilisation %', width: 13 }, { title: 'Volume m³', width: 11 },
        { title: 'Capacity m³', width: 12 }, { title: 'Weight kg', width: 11 }, { title: 'Payload kg', width: 11 }, { title: 'Cartons', width: 9 }, { title: 'Products', width: 9 }],
      rows: conts.map(function (c, i) {
        return [i + 1, c.type.name, Math.floor(c.use * 1000 + 1e-6) / 10, round(c.volume / 1e6, 2), round(c.capacity / 1e6, 2),
          blankable(round(c.weight, 1)), blankable(c.type.payload), c.cartons, Object.keys(c.counts).length];
      }),
    };
    if (anyCost) {
      containers.columns.push({ title: 'Freight cost', width: 12 });
      conts.forEach(function (c, i) { containers.rows[i].push(blankable(c.type.cost)); });
    }
    if (anyBalance) {
      containers.columns.push({ title: 'Weight in the front half %', width: 23 }, { title: 'Weight on the heavier side %', width: 25 });
      conts.forEach(function (c, i) {
        var b = c.balance;
        containers.rows[i].push(b ? Math.round(b.front * 100) : '', b ? Math.round(Math.max(b.left, 1 - b.left) * 100) : '');
      });
    }

    var cartonColumns = [{ title: 'Length cm', width: 10 }, { title: 'Width cm', width: 10 }, { title: 'Height cm', width: 10 }, { title: 'Carton weight kg', width: 15 }];
    function carton(p) { return [p.l || '', p.w || '', p.h || '', blankable(p.weight)]; }

    var load = {
      name: 'Load',
      columns: [{ title: 'Container', width: 10 }, { title: 'Type', width: 18 }, { title: 'Product', width: 32 }, { title: 'SKU', width: 14 }, { title: 'Cartons', width: 9 }]
        .concat(cartonColumns, [{ title: 'Total weight kg', width: 14 }, { title: 'Total volume m³', width: 14 }, { title: 'Notes', width: 40 }]),
      rows: [],
    };
    conts.forEach(function (c, i) {
      Object.keys(c.counts).map(function (id) { return { p: product(id) || {}, n: c.counts[id] }; })
        .sort(function (a, b) { return b.n - a.n; })
        .forEach(function (row) {
          var p = row.p;
          load.rows.push([i + 1, c.type.name, p.name || 'Product', p.sku || '', row.n].concat(carton(p),
            [p.weight > 0 ? round(row.n * p.weight, 1) : '', p.l ? round(row.n * p.l * p.w * p.h / 1e6, 3) : '', p.notes || '']));
        });
    });

    var lines = {};
    (shown.lines || []).forEach(function (line) { lines[line.id] = line; });
    var tooBig = result ? result.oversize.map(function (p) { return p.id; }) : [];
    var order = {
      name: 'Order',
      columns: [{ title: 'Product', width: 32 }, { title: 'SKU', width: 14 }, { title: 'Ordered', width: 10 }, { title: 'Planned', width: 10 }, { title: 'Change', width: 9 }]
        .concat(cartonColumns, [{ title: 'Remark', width: 34 }, { title: 'Notes', width: 40 }]),
      rows: [],
    };
    state.products.forEach(function (p) {
      var line = lines[p.id], big = tooBig.indexOf(p.id) >= 0;
      if (!line && !big) return;
      order.rows.push([p.name, p.sku || '', line ? line.ordered : p.qty, line ? line.planned : 0, line ? line.change : -p.qty].concat(carton(p),
        [big ? 'Too big for the containers allowed' : '', p.notes || '']));
    });

    var blocks = {
      name: 'Loading order',
      columns: [{ title: 'Container', width: 10 }, { title: 'Type', width: 18 }, { title: 'Step', width: 7 }, { title: 'Product', width: 32 }, { title: 'SKU', width: 14 },
        { title: 'Cartons', width: 9 }, { title: 'Rows deep', width: 10 }, { title: 'Across', width: 8 }, { title: 'High', width: 7 },
        { title: 'Carton along cm', width: 15 }, { title: 'Carton across cm', width: 15 }, { title: 'Carton up cm', width: 13 },
        { title: 'From the closed end cm', width: 21 }, { title: 'From the side wall cm', width: 20 }, { title: 'Off the floor cm', width: 15 }, { title: 'Remark', width: 16 }],
      rows: [],
    };
    conts.forEach(function (c, i) {
      P.loadingOrder(c.blocks).forEach(function (b, step) {
        var p = product(b.id) || {};
        blocks.rows.push([i + 1, c.type.name, step + 1, p.name || 'Product', p.sku || '', b.count, b.nx, b.ny, b.nz,
          round(b.a, 1), round(b.b, 1), round(b.c, 1), round(b.x, 1), round(b.y, 1), round(b.z, 1), b.tier === 'opt2' ? 'Extra (top-up)' : '']);
      });
    });
    return [containers, load, order, blocks];
  }
  function exportPlan() {
    var sheets = planSheets();
    if (!sheets) { toast('There is no plan to export yet.'); return; }
    var now = new Date();
    function two(n) { return (n < 10 ? '0' : '') + n; }
    var name = 'CubePlanner plan ' + now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate()) + '.xlsx';
    try {
      download(name, X.workbook(sheets), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      var n = plan().containers.length;
      toast(plural(n, 'container') + ' saved as ' + name + '. Open it in Excel, Numbers or Google Sheets.');
    } catch (error) {
      toast('The plan could not be exported: ' + error.message);
    }
  }

  // ---------- events ----------
  function bind() {
    $('in-kpi').addEventListener('input', function () {
      state.settings.kpi = +this.value;
      $('out-kpi').textContent = this.value + '%';
      recalcSoon();
    });
    $('in-change').addEventListener('input', function () {
      state.settings.maxChange = Math.max(0, Math.min(100, +this.value || 0));
      Array.prototype.forEach.call(document.querySelectorAll('[data-f="maxChange"]'), function (el) { el.placeholder = state.settings.maxChange; });
      recalcSoon();
    });
    $('in-gap').addEventListener('input', function () {
      state.settings.gap = Math.max(0, Math.min(50, +this.value || 0));
      recalcSoon();
    });
    $('in-heavy').addEventListener('change', function () { state.settings.heavyLow = this.checked; recalc(true); });
    $('in-balance').addEventListener('change', function () { state.settings.balance = this.checked; recalc(true); });
    $('in-alone').addEventListener('change', function () { state.settings.alone = this.checked; recalc(true); });

    $('type-chips').addEventListener('click', function (e) {
      var chip = e.target.closest('.chip');
      if (!chip) return;
      var type = state.types.filter(function (t) { return t.id === chip.getAttribute('data-type'); })[0];
      var on = state.types.filter(function (t) { return t.enabled !== false; });
      if (type.enabled !== false && on.length === 1) { toast('Keep at least one container type.'); return; }
      type.enabled = type.enabled === false;
      renderRules(); renderTypes(); recalc();
    });
    $('btn-types').addEventListener('click', function () {
      var editor = $('types-editor');
      editor.hidden = !editor.hidden;
      this.setAttribute('aria-expanded', String(!editor.hidden));
      this.textContent = editor.hidden ? 'Sizes and costs' : 'Hide sizes and costs';
    });
    $('types-body').addEventListener('change', function (e) {
      var el = e.target, type = state.types.filter(function (t) { return t.id === el.getAttribute('data-type'); })[0];
      if (!type) return;
      var f = el.getAttribute('data-tf');
      if (f === 'enabled') {
        var on = state.types.filter(function (t) { return t.enabled !== false; });
        if (!el.checked && on.length === 1) { el.checked = true; toast('Keep at least one container type.'); return; }
        type.enabled = el.checked;
      } else if (f === 'name') {
        type.name = el.value.trim() || type.name; el.value = type.name;
        if (type.custom) type.code = type.name;
      } else {
        type[f] = Math.max(0, +el.value || 0);
      }
      renderRules(); recalc();
    });
    $('types-body').addEventListener('click', function (e) {
      var button = e.target.closest('[data-tf="remove"]');
      if (!button) return;
      state.types = state.types.filter(function (t) { return t.id !== button.getAttribute('data-type'); });
      if (!state.types.some(function (t) { return t.enabled !== false; })) state.types[0].enabled = true;
      renderRules(); renderTypes(); recalc();
    });
    $('btn-add-type').addEventListener('click', function () {
      var n = state.types.filter(function (t) { return t.custom; }).length + 1;
      state.types.push({ id: 'x' + Date.now().toString(36), name: 'Custom ' + n, code: 'Custom ' + n, length: 1203.2, width: 235.2, height: 239.3, payload: 26000, cost: 0, enabled: true, custom: true });
      renderRules(); renderTypes(); recalc();
    });

    $('options').addEventListener('click', function (e) {
      var option = e.target.closest('.option[data-mode]');
      if (!option) return;
      state.choice = option.getAttribute('data-mode');
      contIndex = 0;
      recalc();
    });
    $('containers').addEventListener('click', function (e) {
      var card = e.target.closest('.cont');
      if (!card) return;
      contIndex = +card.getAttribute('data-cont');
      renderContainers(); renderStage(true);
    });

    var body = $('order-body');
    body.addEventListener('click', function (e) {
      var row = e.target.closest('tr[data-id]');
      if (!row) return;
      var id = row.getAttribute('data-id'), p = product(id), act = e.target.closest('[data-act]');
      if (act && act.getAttribute('data-act') === 'lock') {
        p.locked = !p.locked; edited();
        renderOrder(); recalc(true);
        return;
      }
      if (act && act.getAttribute('data-act') === 'remove') {
        var index = state.products.indexOf(p), removed = p;
        state.products.splice(index, 1);
        openId = null; edited();
        renderOrder(); recalc();
        toast(removed.name + ' removed from the order.', 'Undo', function () { state.products.splice(index, 0, removed); renderOrder(); recalc(); });
        return;
      }
      if (row.classList.contains('detail')) return;
      if (e.target.closest('input') || e.target.closest('.nudge')) return;
      openId = openId === id ? null : id;
      litId = openId;
      renderOrder();
      if (viewer && viewer.ok) viewer.setHighlight(litId);
    });
    function fieldChanged(e) {
      var el = e.target, f = el.getAttribute('data-f');
      var row = el.closest('tr[data-id]');
      if (!f || !row) return;
      var p = product(row.getAttribute('data-id'));
      if (!p) return;
      if (f === 'qty') p.qty = Math.max(0, Math.round(+el.value || 0));
      else if (f === 'maxChange') p.maxChange = el.value === '' ? null : Math.max(0, Math.min(100, +el.value || 0));
      else if (f === 'tippable') p.tippable = el.checked;
      else if (f === 'topLoad') p.topLoad = el.value === '' ? null : Math.max(0, +el.value || 0);
      else if (f === 'name') p.name = el.value.trim() || 'Carton';
      else if (f === 'sku') p.sku = el.value.trim();
      else if (f === 'notes') p.notes = el.value.trim().slice(0, D.NOTES_MAX);
      else p[f] = Math.max(0, +el.value || 0);
      edited();
      updateRowLabel(p);
      // The same carton in the library follows.
      var item = libraryItem(p.lib);
      if (item && CARTON_FIELDS.indexOf(f) >= 0) {
        item[f] = p[f];
        shareSoon(item);
      }
      if ((f === 'l' || f === 'w' || f === 'h') && e.type === 'change' && cartonViewer && cartonViewer.ok && p.id === openId) cartonViewer.showCarton(p, photos[p.lib]);
      recalcSoon();
    }
    // − and + beside a quantity: one step per press, repeating while held.
    function nudge(button) {
      var row = button.closest('tr[data-id]'), p = row && product(row.getAttribute('data-id'));
      if (!p) return;
      p.qty = Math.max(0, p.qty + (+button.getAttribute('data-nudge')) * stepFor(p));
      row.querySelector('[data-f="qty"]').value = p.qty;
      edited();
      recalcSoon();
    }
    var holdTimer = null, holdRepeat = null;
    function stopHold() { clearTimeout(holdTimer); clearInterval(holdRepeat); holdTimer = holdRepeat = null; }
    body.addEventListener('pointerdown', function (e) {
      var button = e.target.closest('.nudge');
      if (!button) return;
      e.preventDefault();
      nudge(button);
      stopHold();
      holdTimer = setTimeout(function () {
        holdRepeat = setInterval(function () {
          if (!document.body.contains(button)) { stopHold(); return; }
          nudge(button);
        }, 110);
      }, 420);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (name) { body.addEventListener(name, stopHold, true); });
    window.addEventListener('blur', stopHold);
    body.addEventListener('click', function (e) {
      // From the keyboard there is no press-and-hold: one step per key press.
      var button = e.target.closest('.nudge');
      if (button && e.detail === 0) nudge(button);
    });
    $('step-bar').addEventListener('click', function (e) {
      var button = e.target.closest('.step');
      if (!button) return;
      var value = button.getAttribute('data-step');
      state.settings.step = value === 'row' ? 'row' : +value;
      renderOrder();
      save();
    });

    body.addEventListener('input', function (e) {
      var f = e.target.getAttribute('data-f');
      if (f === 'qty' || f === 'maxChange') fieldChanged(e);
    });
    body.addEventListener('change', fieldChanged);

    $('btn-add').addEventListener('click', openNew);
    function loadExample() {
      if (inBusiness()) return;
      var before = JSON.stringify(state);
      state = exampleState(); openId = null; litId = null; contIndex = 0; needed = null;
      renderRules(); renderTypes(); renderOrder(); recalc();
      toast('Example order loaded.', 'Undo', function () {
        state = JSON.parse(before); openId = null; litId = null; contIndex = 0;
        renderRules(); renderTypes(); renderOrder(); recalc();
      });
    }
    $('btn-sample').addEventListener('click', loadExample);
    body.addEventListener('click', function (e) {
      if (e.target.closest('[data-example]')) loadExample();
    });
    // Import products: what the file should look like, a template, then the file.
    $('btn-import').addEventListener('click', function () {
      $('import-where').textContent = inBusiness()
        ? 'Adds products for everyone at ' + Cloud.business.name + '.'
        : 'Adds products to the library in this browser.';
      $('import-sheet').hidden = false;
      $('import-choose').focus();
    });
    $('import-cancel').addEventListener('click', function () { $('import-sheet').hidden = true; });
    $('import-choose').addEventListener('click', function () { $('file-import').click(); });
    $('import-template').addEventListener('click', function () {
      // The mark at the front tells Excel the file is UTF-8.
      download('CubePlanner products template.csv', '\uFEFF' + X.csv(D.templateRows()), 'text/csv;charset=utf-8');
    });
    $('file-import').addEventListener('change', function () {
      var file = this.files && this.files[0], input = this;
      if (!file) return;
      $('import-sheet').hidden = true;
      if (/\.(xlsx?|numbers)$/i.test(file.name)) {
        toast('That is a spreadsheet file, which cannot be read here. Save it as a CSV file (in Excel: File, Save As, CSV) and import that.');
        input.value = '';
        return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        try {
          // An untouched example is replaced; otherwise the file is added.
          var replacing = state.example && !inBusiness();
          var read = D.parseProducts(String(reader.result), replacing ? 0 : state.library.length);
          if (inBusiness()) {
            // Into the business's shared products; rows with a quantity also go on this order.
            Cloud.addProducts(read.products, 'import').then(function (saved) {
              var onOrder = 0;
              saved.forEach(function (item, index) {
                state.library.push(item);
                if (read.products[index] && read.products[index].qty > 0) { state.products.push(D.orderLine(item, read.products[index].qty)); onOrder++; }
              });
              state.choice = 'auto'; openId = null; litId = null;
              renderOrder(); recalc();
              toast(plural(saved.length, 'product') + ' added for ' + Cloud.business.name + '.' + (onOrder ? ' ' + onOrder + ' with a quantity ' + (onOrder === 1 ? 'is' : 'are') + ' on the order.' : '') +
                (read.skipped ? ' ' + read.skipped + ' skipped (no size).' : ''));
            }).catch(cloudFailed);
            input.value = '';
            return;
          }
          if (replacing) { state.library = []; state.products = []; }
          var ordered = 0;
          read.products.forEach(function (p) {
            var item = libraryCopy(p);
            state.library.push(item);
            if (p.qty > 0) { state.products.push(D.orderLine(item, p.qty)); ordered++; }
          });
          state.example = false; state.choice = 'auto'; openId = null; litId = null;
          renderOrder(); recalc();
          var n = read.products.length;
          toast(plural(n, 'product') + ' added to the library. ' +
            (ordered === n ? 'All are on the order.' : ordered ? ordered + ' had a quantity and ' + (ordered === 1 ? 'is' : 'are') + ' on the order.' : 'Drag them onto the container to build a load.') +
            (read.skipped ? ' ' + read.skipped + ' skipped (no size).' : ''));
        } catch (error) {
          toast(error instanceof SyntaxError ? 'That file could not be read. Use a CSV file with the column names in its first row, or the app\'s JSON export.' : error.message);
        }
        input.value = '';
      };
      reader.onerror = function () { toast('That file could not be opened.'); };
      reader.readAsText(file);
    });
    // The library: drag onto the container (or the order), or press +.
    var list = $('lib-list'), dragging = null;
    list.addEventListener('click', function (e) {
      var card = e.target.closest('.lib-item'), act = e.target.closest('[data-act]');
      if (!card || !act) return;
      var id = card.getAttribute('data-lib');
      if (act.getAttribute('data-act') === 'add') { openAdd(id); return; }
      if (act.getAttribute('data-act') === 'edit') openEdit(id);
    });
    list.addEventListener('dragstart', function (e) {
      var card = e.target.closest ? e.target.closest('.lib-item') : null;
      if (!card) return;
      dragging = card.getAttribute('data-lib');
      try { e.dataTransfer.setData('text/plain', libraryItem(dragging).name); e.dataTransfer.effectAllowed = 'copy'; } catch (ignore) { /* some browsers refuse */ }
      card.classList.add('dragging');
      document.body.classList.add('dragging-product');
    });
    list.addEventListener('dragend', function (e) {
      var card = e.target.closest ? e.target.closest('.lib-item') : null;
      if (card) card.classList.remove('dragging');
      document.body.classList.remove('dragging-product');
      document.querySelector('.order').classList.remove('drop-over');
      dragging = null;
    });
    [document.querySelector('.order')].forEach(function (target) {
      target.addEventListener('dragover', function (e) {
        if (!dragging) return;
        e.preventDefault();
        try { e.dataTransfer.dropEffect = 'copy'; } catch (ignore) { /* not settable everywhere */ }
        target.classList.add('drop-over');
      });
      target.addEventListener('dragleave', function (e) {
        if (!target.contains(e.relatedTarget)) target.classList.remove('drop-over');
      });
      target.addEventListener('drop', function (e) {
        if (!dragging) return;
        e.preventDefault();
        var id = dragging;
        target.classList.remove('drop-over');
        document.body.classList.remove('dragging-product');
        dragging = null;
        openAdd(id);
      });
    });
    $('lib-search').addEventListener('input', renderLibrary);
    $('lib-sort').addEventListener('change', function () {
      sortBy = $('lib-sort').value;
      try { localStorage.setItem('cubeplanner.sort', sortBy); } catch (ignore) { /* storage is off */ }
      renderLibrary();
    });
    $('edit-form').addEventListener('submit', function (e) { e.preventDefault(); saveEdit(); });
    $('edit-cancel').addEventListener('click', function () { $('edit-sheet').hidden = true; editing = null; });
    $('edit-remove').addEventListener('click', function () {
      var id = editing;
      $('edit-sheet').hidden = true; editing = null;
      if (id) forget(id);
    });
    $('add-form').addEventListener('submit', function (e) { e.preventDefault(); confirmAdd(); });
    $('add-cancel').addEventListener('click', function () { $('add-sheet').hidden = true; adding = null; });

    bindAccounts();
    $('btn-copy').addEventListener('click', copyPlan);
    $('btn-export').addEventListener('click', exportPlan);
    $('btn-copy-close').addEventListener('click', function () { $('copy-sheet').hidden = true; });

    $('in-seq').addEventListener('input', function () {
      var shown = plan(), container = shown && shown.containers[contIndex];
      if (!container) return;
      if (viewer && viewer.ok) viewer.setShown(+this.value);
      $('out-seq').textContent = int(+this.value) + ' of ' + int(container.cartons);
    });
    $('btn-auto').addEventListener('click', function () { if (viewer && viewer.ok) viewer.setAuto(!viewer.auto); });
    $('btn-photos').addEventListener('click', function () {
      photosOn = !photosOn;
      try { localStorage.setItem('cubeplanner.photos', photosOn ? 'on' : 'off'); } catch (ignore) { /* storage is off */ }
      renderStage(true);
      renderContainers();
    });
    $('btn-reset').addEventListener('click', function () { if (viewer && viewer.ok) viewer.resetView(); });
    $('btn-zoom-in').addEventListener('click', function () { if (viewer) viewer.zoomBy(0.8); });
    $('btn-zoom-out').addEventListener('click', function () { if (viewer) viewer.zoomBy(1.25); });
  }

  function setAutoButton(on) {
    var button = $('btn-auto');
    button.setAttribute('aria-pressed', String(!!on));
    button.textContent = on ? 'Turning' : 'Turn';
  }

  function start() {
    cartonHost = document.createElement('div');
    cartonHost.className = 'carton-stage';
    if (window.SPViewer) {
      viewer = new window.SPViewer($('stage'), {
        onAuto: setAutoButton,
        onHover: function (hit) {
          var tip = $('stage-tip');
          if (!hit) { tip.hidden = true; return; }
          var p = product(hit.item.id), shown = plan(), block = shown && shown.containers[contIndex] && shown.containers[contIndex].blocks[hit.item.block];
          tip.innerHTML = '<b>' + esc(p ? p.name : 'Carton') + '</b>' + (hit.item.tier === 'opt2' ? ' · extra' : '') +
            (block ? '<br>Block of ' + int(block.count) + ' · ' + block.nx + ' deep × ' + block.ny + ' across × ' + block.nz + ' high' : '');
          tip.style.left = Math.min(hit.x, $('stage').clientWidth - 200) + 'px';
          tip.style.top = hit.y + 'px';
          tip.hidden = false;
        },
        onPick: function (id) {
          litId = id && id !== litId ? id : null;
          viewer.setHighlight(litId);
          updateOutputs();
        },
      });
      cartonViewer = new window.SPViewer(cartonHost, {});
      setAutoButton(viewer.auto);
    } else {
      $('stage').classList.add('no-webgl');
    }
    renderRules(); renderTypes(); bind(); renderOrder(); recalc();
    if (Cloud.available) {
      $('account').hidden = false;
      renderAccount();
      Cloud.start(onCloudChange);
      // Returning from Stripe's payment page.
      if (/[?&]billing=done/.test(window.location.search)) {
        try { window.history.replaceState(null, '', window.location.pathname); } catch (ignore) { /* address stays as it is */ }
        setTimeout(awaitPlan, 1500);
      }
    }
    // Sprite labels are drawn with the display font; redraw once it has loaded.
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { if (openId && cartonViewer && cartonViewer.ok) cartonViewer.showCarton(product(openId)); });
    }
  }

  if (window.claude && window.claude.hot && window.claude.hot.ready) window.claude.hot.ready(start);
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
