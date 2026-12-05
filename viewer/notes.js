// Note pins: click any surface of the model in "mark mode" to drop a numbered pin with a text note.
// Hold Shift and click more parts (cushions, drawers ...) to add them to the same note; Shift+click a part again to remove it.
// Pins are saved in the browser (localStorage) and can be exported as JSON or as a picture with the pins drawn on it.
// app.js calls initNotes(ctx) once the model is built and calls the returned update() after every render.

import * as THREE from 'three';

const KEY = 'house-viewer-notes-v1';
const WHAT = { furn: 'Furniture', walls: 'Wall', floors: 'Floor', fixtures: 'Fixture', roof: 'Roof', ceil: 'Ceiling', lamps: 'Lamp' };
const r3 = (v) => Math.round(v * 1000) / 1000;

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const _p = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();

export function initNotes(ctx) {
  const { scene, camera, controls, renderer, canvas, G, plan, pov, flyTo } = ctx;
  const $ = (id) => document.getElementById(id);
  const layer = $('pin-layer'), editor = $('pin-editor'), ta = $('pin-text'), listEl = $('note-list');
  const els = new Map();            // pin id -> badge element
  const behind = new Map();         // pin id -> true when another surface hides it from the camera

  let pins = load();
  let marking = false, showPins = true, editing = null;
  let occTargets = [], lastOcc = 0;

  function load() {
    try {
      const a = JSON.parse(localStorage.getItem(KEY) || '[]');
      if (!Array.isArray(a)) return [];
      return a
        .filter((p) => p && Array.isArray(p.p) && p.p.length === 3 && typeof p.text === 'string')
        .map((p) => {
          // notes saved before multi-select had one "part"; keep it as a one-item list
          if (!Array.isArray(p.parts)) p.parts = p.part ? [{ ...p.part, what: p.what || 'Furniture' }] : [];
          delete p.part;
          return p;
        });
    } catch { return []; }
  }
  function store() {
    // drop the per-frame helpers and the editor's undo copy before saving
    const clean = pins.filter((p) => !p.draft).map((p) => ({ ...p, _sx: undefined, _sy: undefined, _before: undefined }));
    try { localStorage.setItem(KEY, JSON.stringify(clean)); } catch { /* storage blocked: notes live for this session only */ }
  }

  // ---- what can be clicked: every visible, opaque mesh of the house (not the sky, glass, contact shadows or the pins)
  function targets() {
    const out = [];
    for (const k of Object.keys(WHAT)) {
      const g = G[k]; if (!g) continue;
      g.traverseVisible((o) => {
        if (!o.isMesh) return;
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        if (!m || m.visible === false || m.transparent) return;
        out.push(o);
      });
    }
    return out;
  }
  function whatOf(obj) {
    for (let o = obj; o; o = o.parent) for (const k of Object.keys(WHAT)) if (G[k] === o) return WHAT[k];
    return 'Model';
  }
  function roomAt(x, z) {
    for (const r of plan.rooms || []) {
      for (const q of [r.rect, r.extra_rect]) {
        if (q && x >= q[0] && x <= q[2] && z >= q[1] && z <= q[3]) return String(r.name).replace(/\s*\(.*\)\s*$/, '');
      }
    }
    return 'Outside the rooms';
  }

  // ---- picking: the first surface under the cursor, and the exact part it belongs to
  function pick(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    return raycaster.intersectObjects(targets(), false)[0] || null;
  }
  function partOf(obj) {
    const b = new THREE.Box3().setFromObject(obj);       // world box of the clicked mesh (one cushion, one drawer front ...)
    return { min: b.min.toArray().map(r3), max: b.max.toArray().map(r3), what: whatOf(obj) };
  }
  const partKey = (q) => q.min.join(',') + '|' + q.max.join(',');
  function partsLabel(pin) {
    if (!pin.parts.length) return 'no parts';
    if (pin.parts.length === 1) return pin.parts[0].what;
    return `${pin.parts.length} parts (${pin.parts[0].what})`;
  }
  // Shift+click on a part: add it to the open note, or take it out again if it is already there
  function togglePart(pin, part) {
    const k = partKey(part);
    const i = pin.parts.findIndex((q) => partKey(q) === k);
    if (i >= 0) pin.parts.splice(i, 1); else pin.parts.push(part);
    refreshEditor(pin);
  }

  // ---- placing a new pin on the first part clicked
  function place(hit) {
    const p = hit.point;
    const pin = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      text: '',
      p: [r3(p.x), r3(p.y), r3(p.z)],
      room: roomAt(p.x, p.z),
      what: whatOf(hit.object),
      parts: [partOf(hit.object)],
      cam: { pos: camera.position.toArray().map(r3), tgt: controls.target.toArray().map(r3), roof: G.roof.visible, ceil: G.ceil.visible, pov: pov.on },
      draft: true,
    };
    pins.push(pin);
    sync();
    openEditor(pin);
  }

  // ---- outline of every part the open note belongs to
  let outline = null;
  function showOutline(pin) {
    if (outline) {
      scene.remove(outline);
      outline.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
      outline = null;
    }
    if (!pin || !pin.parts.length) return;
    outline = new THREE.Group();
    for (const q of pin.parts) {
      const h = new THREE.Box3Helper(new THREE.Box3(new THREE.Vector3(...q.min), new THREE.Vector3(...q.max)), 0xffb25e);
      h.material.depthTest = false;
      h.renderOrder = 999;
      outline.add(h);
    }
    scene.add(outline);
  }

  // ---- on Save, also post the note to the local viewer server, which logs it so it can be read from the chat
  function sendNote(pin) {
    const body = {
      n: pins.indexOf(pin) + 1, text: pin.text, room: pin.room,
      at: { plan_x: pin.p[0], plan_y: pin.p[2], height_m: pin.p[1] },
      parts: pin.parts.map((q) => ({ on: q.what, min: q.min, max: q.max })),
      time: new Date().toISOString(),
    };
    fetch('/__note', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
  }

  // ---- editor pop-up
  function refreshEditor(pin) {
    pin.what = pin.parts.length ? pin.parts[0].what : pin.what;
    $('pin-title').textContent = `Note ${pins.indexOf(pin) + 1} · ${partsLabel(pin)} · ${pin.room}`;
    showOutline(pin);
    sync();
  }
  function openEditor(pin) {
    if (editing && editing !== pin) closeEditor(true);
    editing = pin;
    pin._before = pin.draft ? null : JSON.stringify(pin.parts);   // Cancel puts back the parts of a saved note
    ta.value = pin.text;
    $('pin-del').hidden = !!pin.draft;
    editor.hidden = false;
    refreshEditor(pin);
    ta.focus();
    update(true);
  }
  function closeEditor(save) {
    if (!editing) return;
    const pin = editing;
    const t = ta.value.trim();
    const keep = save && !!t;
    if (keep) { pin.text = t; delete pin.draft; sendNote(pin); }
    else if (pin.draft) pins = pins.filter((p) => p !== pin);
    else if (pin._before) { pin.parts = JSON.parse(pin._before); pin.what = pin.parts.length ? pin.parts[0].what : pin.what; }
    delete pin._before;
    editing = null;
    editor.hidden = true;
    showOutline(null);
    sync(); store();
  }
  function removePin(pin) {
    pins = pins.filter((p) => p !== pin);
    if (editing === pin) { editing = null; editor.hidden = true; showOutline(null); }
    sync(); store();
  }
  $('pin-save').addEventListener('click', () => closeEditor(true));
  $('pin-cancel').addEventListener('click', () => closeEditor(false));
  $('pin-del').addEventListener('click', () => { if (editing) removePin(editing); });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeEditor(false); }
    else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); closeEditor(true); }
  });

  // ---- badges + list
  function sync() {
    const live = new Set(pins.map((p) => p.id));
    for (const [id, el] of els) if (!live.has(id)) { el.remove(); els.delete(id); behind.delete(id); }
    pins.forEach((pin, i) => {
      let el = els.get(pin.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'pin';
        el.appendChild(document.createTextNode(''));
        const tip = document.createElement('span'); tip.className = 'tip';
        el.appendChild(tip);
        el.addEventListener('click', (e) => { e.stopPropagation(); openEditor(pin); });
        layer.appendChild(el);
        els.set(pin.id, el);
      }
      el.firstChild.nodeValue = String(i + 1);
      el.lastChild.textContent = pin.text || 'New note';
      el.classList.toggle('draft', !!pin.draft);
    });
    listEl.textContent = '';
    const done = pins.filter((p) => !p.draft);
    if (!done.length) {
      const e = document.createElement('div'); e.className = 'note-empty';
      e.textContent = 'No notes yet. Press Add notes, then click anything in the model.';
      listEl.appendChild(e);
    }
    pins.forEach((pin, i) => {
      if (pin.draft) return;
      const row = document.createElement('div'); row.className = 'note-row';
      const n = document.createElement('span'); n.className = 'n'; n.textContent = String(i + 1);
      const body = document.createElement('span'); body.className = 'body';
      body.textContent = pin.text;
      const small = document.createElement('small'); small.textContent = `${pin.room} · ${partsLabel(pin)}`;
      body.appendChild(small);
      row.append(n, body);
      row.addEventListener('click', () => {
        if (pin.cam && !pin.cam.pov && !pov.on) flyTo(pin.cam.pos, pin.cam.tgt, pin.cam.roof, pin.cam.ceil);
        openEditor(pin);
      });
      listEl.appendChild(row);
    });
  }

  // ---- per-frame: keep the badges on their 3D points; fade the ones another surface hides
  function update(force) {
    if (!pins.length) return;
    const w = window.innerWidth, h = window.innerHeight;
    const now = performance.now();
    const doOcc = showPins && (force || now - lastOcc > 250);
    if (doOcc) { lastOcc = now; occTargets = targets(); camera.getWorldPosition(_c); }
    for (const pin of pins) {
      const el = els.get(pin.id); if (!el) continue;
      _p.set(pin.p[0], pin.p[1], pin.p[2]);
      const inFront = _p.clone().applyMatrix4(camera.matrixWorldInverse).z < 0;
      _p.project(camera);
      const on = showPins && inFront && Math.abs(_p.x) < 1.05 && Math.abs(_p.y) < 1.05;
      el.style.display = on ? '' : 'none';
      if (!on) { pin._sx = null; continue; }
      pin._sx = (_p.x * 0.5 + 0.5) * w; pin._sy = (-_p.y * 0.5 + 0.5) * h;
      el.style.transform = `translate(${pin._sx.toFixed(1)}px, ${pin._sy.toFixed(1)}px) translate(-50%, -50%)`;
      if (doOcc) {
        _d.set(pin.p[0], pin.p[1], pin.p[2]).sub(_c);
        const dist = _d.length();
        raycaster.set(_c, _d.normalize());
        const hit = raycaster.intersectObjects(occTargets, false)[0];
        behind.set(pin.id, !!hit && hit.distance < dist - 0.06);
        el.classList.toggle('behind', behind.get(pin.id));
      }
    }
    if (editing && editing._sx != null) {
      const ew = editor.offsetWidth || 270, eh = editor.offsetHeight || 150;
      const x = Math.min(Math.max(8, editing._sx + 18), w - ew - 8);
      const y = Math.min(Math.max(8, editing._sy + 18), h - eh - 8);
      editor.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px)`;
    }
  }

  // ---- mark mode: a click (not a drag) on the model drops a pin; Shift+click adds parts to the open note
  const markBtn = $('mark-btn'), banner = $('mark-banner'), pinsBox = $('t-pins');
  function setMarking(on) {
    marking = on;
    document.body.classList.toggle('marking', on);
    markBtn.classList.toggle('on', on);
    markBtn.textContent = on ? 'Stop adding notes (M)' : 'Add notes (M)';
    banner.hidden = !on;
    if (on) setShow(true);
    else closeEditor(true);
  }
  function setShow(on) {
    showPins = on;
    pinsBox.checked = on;
    layer.style.display = on ? '' : 'none';
    if (on) update(true);
  }
  markBtn.addEventListener('click', () => setMarking(!marking));
  pinsBox.addEventListener('change', () => setShow(pinsBox.checked));

  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = e.button === 0 ? { x: e.clientX, y: e.clientY, t: performance.now() } : null; });
  canvas.addEventListener('pointercancel', () => { down = null; });
  canvas.addEventListener('pointerup', (e) => {
    const d = down; down = null;
    if (!d || e.button !== 0) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || performance.now() - d.t > 600) return;   // it was a drag (orbit / look)
    if (e.shiftKey && editing) {
      const hit = pick(e.clientX, e.clientY);
      if (hit) togglePart(editing, partOf(hit.object));
      return;
    }
    if (editing) { closeEditor(true); return; }
    if (marking) {
      const hit = pick(e.clientX, e.clientY);
      if (hit) place(hit);
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) && e.target.type !== 'checkbox' && e.target.type !== 'range') return;
    const k = e.key.toLowerCase();
    if (k === 'm') setMarking(!marking);
    else if (k === 'n') setShow(!showPins);
    else if (k === 'escape' && (marking || editing)) {
      e.stopImmediatePropagation();                 // do not also leave walk mode
      if (editing) closeEditor(false); else setMarking(false);
    }
  }, true);

  // ---- export
  function download(name, href) {
    const a = document.createElement('a');
    a.href = href; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }
  $('note-json').addEventListener('click', () => {
    closeEditor(true);
    const done = pins.filter((p) => !p.draft);
    const data = {
      exported: new Date().toISOString(),
      note: 'Positions are in metres. plan_x and plan_y use the plan.json axes (y runs down the page); height_m is above the slab. ' +
        'In parts, each box is [x, height_m, plan_y]; size_m is the box size in the same order.',
      notes: done.map((p, i) => ({
        n: i + 1, text: p.text, room: p.room, on: partsLabel(p),
        plan_x: p.p[0], plan_y: p.p[2], height_m: p.p[1],
        parts: p.parts.map((q) => ({
          on: q.what,
          box_min: [q.min[0], q.min[1], q.min[2]],
          box_max: [q.max[0], q.max[1], q.max[2]],
          size_m: q.max.map((v, k) => r3(v - q.min[k])),
        })),
        view: p.cam,
      })),
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    download('house-notes.json', url);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  $('note-png').addEventListener('click', () => {
    closeEditor(true);
    renderer.render(scene, camera);                 // the WebGL buffer is only readable right after a render
    const out = document.createElement('canvas');
    out.width = canvas.width; out.height = canvas.height;
    const c = out.getContext('2d');
    c.drawImage(canvas, 0, 0);
    const s = canvas.width / canvas.clientWidth;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    pins.forEach((pin, i) => {
      _p.set(pin.p[0], pin.p[1], pin.p[2]);
      if (_p.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0) return;
      _p.project(camera);
      if (Math.abs(_p.x) > 1 || Math.abs(_p.y) > 1) return;
      const x = (_p.x * 0.5 + 0.5) * canvas.width, y = (-_p.y * 0.5 + 0.5) * canvas.height;
      c.globalAlpha = behind.get(pin.id) ? 0.5 : 1;
      c.beginPath(); c.arc(x, y, 12 * s, 0, Math.PI * 2);
      c.fillStyle = '#ffb25e'; c.fill();
      c.lineWidth = 2 * s; c.strokeStyle = '#fff'; c.stroke();
      c.fillStyle = '#2a1a08'; c.font = `700 ${12 * s}px system-ui, sans-serif`;
      c.fillText(String(i + 1), x, y + 0.5 * s);
    });
    c.globalAlpha = 1;
    const lines = pins.map((p, i) => `${i + 1}  ${p.text}`).slice(0, 14);
    if (lines.length) {
      c.font = `${13 * s}px system-ui, sans-serif`; c.textAlign = 'left';
      const rowH = 20 * s, pad = 10 * s;
      let wMax = 0;
      const txt = lines.map((l) => (l.length > 80 ? l.slice(0, 79) + '…' : l));
      for (const l of txt) wMax = Math.max(wMax, c.measureText(l).width);
      c.fillStyle = 'rgba(24,22,20,0.82)';
      c.fillRect(12 * s, 12 * s, wMax + pad * 2, rowH * txt.length + pad * 2);
      c.fillStyle = '#f1ebe2';
      txt.forEach((l, i) => c.fillText(l, 12 * s + pad, 12 * s + pad + rowH * (i + 0.5)));
    }
    download('house-notes.png', out.toDataURL('image/png'));
  });
  const clearBtn = $('note-clear');
  let clearTimer = 0;
  clearBtn.addEventListener('click', () => {
    if (!pins.length) return;
    if (clearBtn.dataset.armed !== '1') {
      clearBtn.dataset.armed = '1'; clearBtn.textContent = 'Really clear all?';
      clearTimer = setTimeout(() => { clearBtn.dataset.armed = ''; clearBtn.textContent = 'Clear all'; }, 3000);
      return;
    }
    clearTimeout(clearTimer);
    clearBtn.dataset.armed = ''; clearBtn.textContent = 'Clear all';
    editing = null; editor.hidden = true; showOutline(null);
    pins = [];
    sync(); store();
  });

  sync();
  update(true);
  return { update, setMarking };
}
