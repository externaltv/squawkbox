import { render } from '../src/synth.js';
import { decode } from '../src/codec.js';
import { bankFromJson, bankToJson, bankToModule, cleanName, MAX_NAME } from '../src/bank.js';
import { formatBytes } from './format.js';

const STORAGE_KEY = 'squawkbox.bank.v1';
const MAX_ENTRIES = 200;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

function makeId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function readEntries(text) {
  const { sounds, skipped } = bankFromJson(text, MAX_ENTRIES);
  return { valid: sounds.map((sound) => ({ id: makeId(), ...sound })), skipped };
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function createSoundBank(els, { getVary, onPlay, onLoad, onNotify }) {
  let entries = [];
  let storageState = 'ok'; // 'ok' | 'blocked' | 'full'
  let playingId = null;
  let editingId = null;
  let lastDeleted = null; // { entry, index }
  const sampleCache = new Map();

  function setStatus(text, kind = 'info') {
    if (!text) {
      els.status.hidden = true;
      els.status.textContent = '';
      return;
    }
    els.status.hidden = false;
    els.status.dataset.kind = kind;
    els.status.textContent = text;
  }

  function loadFromStorage() {
    let raw = null;
    try {
      raw = window.localStorage.getItem(STORAGE_KEY);
    } catch {
      storageState = 'blocked';
      setStatus('Browser storage is blocked. Export JS or JSON to keep your bank across sessions.', 'info');
      return;
    }

    if (!raw) return;

    try {
      const { valid, skipped } = readEntries(raw);
      entries = valid;
      if (skipped > 0) {
        setStatus(`Recovered ${valid.length} saved ${valid.length === 1 ? 'sound' : 'sounds'}; skipped ${skipped} damaged ${skipped === 1 ? 'entry' : 'entries'}.`, 'info');
        persist();
      }
    } catch {
      entries = [];
      setStatus('Saved bank data was corrupted and has been reset.', 'error');
      try {
        window.localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Ignore cleanup failure.
      }
    }
  }

  function persist() {
    if (storageState === 'blocked') return false;
    try {
      window.localStorage.setItem(STORAGE_KEY, bankToJson(entries));
      if (storageState === 'full') {
        storageState = 'ok';
        setStatus('');
      }
      return true;
    } catch (err) {
      const isQuota = err && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22 || err.code === 1014);
      if (isQuota) {
        storageState = 'full';
        setStatus('Browser storage is full. Export your bank or remove older sounds to save more.', 'error');
      } else {
        storageState = 'blocked';
        setStatus('Browser storage is blocked. Export JS or JSON to keep your bank.', 'info');
      }
      return false;
    }
  }

  function getSamplesForEntry(entry) {
    let samples = sampleCache.get(entry.code);
    if (!samples) {
      const patch = decode(entry.code);
      samples = render(patch);
      if (sampleCache.size >= 40) {
        sampleCache.delete(sampleCache.keys().next().value);
      }
      sampleCache.set(entry.code, samples);
    }
    return samples;
  }

  function renderUndoBar() {
    if (!lastDeleted) {
      els.undoBar.hidden = true;
      els.undoText.textContent = '';
      return;
    }
    els.undoBar.hidden = false;
    els.undoText.textContent = `Removed "${lastDeleted.entry.name}".`;
  }

  function renderList() {
    const count = entries.length;
    els.count.textContent = `${count} ${count === 1 ? 'sound' : 'sounds'}`;
    els.exportJsBtn.disabled = count === 0;
    els.exportJsonBtn.disabled = count === 0;
    els.empty.hidden = count > 0;
    els.list.hidden = count === 0;

    renderUndoBar();
    els.list.replaceChildren();

    entries.forEach((entry, index) => {
      const li = document.createElement('li');
      li.className = 'bank-item';
      li.dataset.entryId = entry.id;
      if (entry.id === playingId) li.classList.add('is-playing');

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'btn btn-icon bank-play-btn';
      playBtn.setAttribute('aria-label', entry.id === playingId ? `Stop ${entry.name}` : `Play ${entry.name}`);
      playBtn.setAttribute('aria-pressed', String(entry.id === playingId));
      playBtn.innerHTML = entry.id === playingId
        ? '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1"></rect></svg>'
        : '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><polygon points="4.5,2.5 13.5,8 4.5,13.5"></polygon></svg>';
      playBtn.addEventListener('click', () => {
        try {
          const samples = getSamplesForEntry(entry);
          onPlay(entry, samples);
        } catch {
          onNotify(`Could not play "${entry.name}".`, 'error');
        }
      });

      const info = document.createElement('div');
      info.className = 'bank-info';

      if (editingId === entry.id) {
        const form = document.createElement('form');
        form.className = 'bank-rename-form';

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'bank-rename-input';
        input.value = entry.name;
        input.maxLength = MAX_NAME;
        input.setAttribute('aria-label', `Rename ${entry.name}`);

        const saveBtn = document.createElement('button');
        saveBtn.type = 'submit';
        saveBtn.className = 'btn btn-sm btn-primary';
        saveBtn.textContent = 'Save';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn btn-sm';
        cancelBtn.textContent = 'Cancel';

        const commitRename = () => {
          const next = cleanName(input.value, entry.name);
          entry.name = next;
          editingId = null;
          persist();
          renderList();
        };

        form.addEventListener('submit', (ev) => {
          ev.preventDefault();
          commitRename();
        });

        cancelBtn.addEventListener('click', () => {
          editingId = null;
          renderList();
        });

        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            editingId = null;
            renderList();
          }
        });

        form.append(input, saveBtn, cancelBtn);
        info.append(form);
        requestAnimationFrame(() => {
          input.focus();
          input.select();
        });
      } else {
        const nameEl = document.createElement('span');
        nameEl.className = 'bank-name';
        nameEl.textContent = entry.name;

        const metaEl = document.createElement('span');
        metaEl.className = 'bank-meta';
        const byteLen = new TextEncoder().encode(entry.code).length;
        metaEl.textContent = `${formatBytes(byteLen)} · ${entry.layers} ${entry.layers === 1 ? 'layer' : 'layers'}`;

        info.append(nameEl, metaEl);
      }

      const actions = document.createElement('div');
      actions.className = 'bank-actions';

      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'btn btn-sm';
      loadBtn.textContent = 'Load';
      loadBtn.setAttribute('aria-label', `Load ${entry.name} into editor`);
      loadBtn.addEventListener('click', () => onLoad(entry));

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'btn btn-sm';
      renameBtn.textContent = 'Rename';
      renameBtn.setAttribute('aria-label', `Rename ${entry.name}`);
      renameBtn.disabled = editingId === entry.id;
      renameBtn.addEventListener('click', () => {
        editingId = entry.id;
        renderList();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-sm btn-danger-ghost';
      delBtn.textContent = 'Delete';
      delBtn.setAttribute('aria-label', `Delete ${entry.name}`);
      delBtn.addEventListener('click', () => {
        const [removed] = entries.splice(index, 1);
        if (playingId === removed.id) playingId = null;
        if (editingId === removed.id) editingId = null;
        lastDeleted = { entry: removed, index };
        persist();
        renderList();
        els.undoBtn.focus();
      });

      actions.append(loadBtn, renameBtn, delBtn);
      li.append(playBtn, info, actions);
      els.list.append(li);
    });
  }

  function uniqueDefaultName(base) {
    const cleaned = cleanName(base, 'Sound');
    const existing = new Set(entries.map((e) => e.name.toLowerCase()));
    if (!existing.has(cleaned.toLowerCase())) return cleaned;
    let n = 2;
    while (existing.has(`${cleaned} ${n}`.toLowerCase())) n++;
    return `${cleaned} ${n}`;
  }

  els.undoBtn.addEventListener('click', () => {
    if (!lastDeleted) return;
    const { entry, index } = lastDeleted;
    lastDeleted = null;
    entries.splice(Math.min(index, entries.length), 0, entry);
    persist();
    renderList();
  });

  els.exportJsBtn.addEventListener('click', () => {
    if (!entries.length) return;
    const vary = typeof getVary === 'function' ? getVary() : 0;
    const js = bankToModule(entries, { vary });
    downloadFile('squawkbox-sounds.js', js, 'text/javascript;charset=utf-8');
    setStatus(`Exported ${entries.length} ${entries.length === 1 ? 'sound' : 'sounds'} as squawkbox-sounds.js.`, 'ok');
  });

  els.exportJsonBtn.addEventListener('click', () => {
    if (!entries.length) return;
    downloadFile('squawkbox-bank.json', bankToJson(entries), 'application/json;charset=utf-8');
    setStatus(`Exported ${entries.length} ${entries.length === 1 ? 'sound' : 'sounds'} as squawkbox-bank.json.`, 'ok');
  });

  els.importBtn.addEventListener('click', () => {
    els.importInput.value = '';
    els.importInput.click();
  });

  els.importInput.addEventListener('change', async () => {
    const file = els.importInput.files && els.importInput.files[0];
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      setStatus('That JSON file is too large (limit is 2 MB).', 'error');
      return;
    }

    let text;
    try {
      text = await file.text();
    } catch {
      setStatus('Could not read that file.', 'error');
      return;
    }

    let imported;
    try {
      imported = readEntries(text);
    } catch (err) {
      setStatus(err && err.message ? err.message : 'Could not import that JSON file.', 'error');
      return;
    }

    if (!imported.valid.length) {
      setStatus('No valid Squawkbox patches were found in that JSON file.', 'error');
      return;
    }

    const existingKeys = new Set(entries.map((e) => `${e.name}\0${e.code}`));
    let added = 0;
    for (const item of imported.valid) {
      if (entries.length >= MAX_ENTRIES) break;
      const key = `${item.name}\0${item.code}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      entries.push(item);
      added++;
    }

    lastDeleted = null;
    persist();
    renderList();

    if (added === 0 && imported.skipped === 0) {
      setStatus('All sounds in that file are already in your bank.', 'info');
    } else if (imported.skipped > 0) {
      setStatus(`Imported ${added} ${added === 1 ? 'sound' : 'sounds'} (${imported.skipped} invalid skipped).`, 'ok');
    } else {
      setStatus(`Imported ${added} ${added === 1 ? 'sound' : 'sounds'}.`, 'ok');
    }
  });

  loadFromStorage();
  renderList();

  // Another tab changed the bank. Without this, the next save here would undo its changes.
  window.addEventListener('storage', (ev) => {
    if (ev.key !== STORAGE_KEY && ev.key !== null) return;
    entries = [];
    lastDeleted = null;
    editingId = null;
    loadFromStorage();
    renderList();
  });

  return {
    save({ name, code }) {
      let patch;
      try {
        patch = decode(code);
      } catch {
        setStatus('Cannot save an invalid patch.', 'error');
        return null;
      }
      if (entries.length >= MAX_ENTRIES) {
        setStatus(`Bank limit reached (${MAX_ENTRIES} sounds). Delete or export sounds to make room.`, 'error');
        return null;
      }
      const entry = {
        id: makeId(),
        name: cleanName(name, uniqueDefaultName('Sound')),
        code,
        layers: patch.length,
      };
      entries.unshift(entry);
      lastDeleted = null;
      const savedOk = persist();
      renderList();
      if (savedOk || storageState === 'blocked') {
        if (storageState === 'ok') {
          setStatus(`Saved "${entry.name}" to bank.`, 'ok');
        }
      }
      return entry;
    },

    suggestName(sourceName) {
      const stripped = (sourceName || 'Sound').replace(/\.[^.]+$/, '');
      return uniqueDefaultName(stripped);
    },

    setPlayingId(id) {
      playingId = id || null;
      els.list.querySelectorAll('.bank-item').forEach((li) => {
        const entryId = li.dataset.entryId;
        const isPlaying = entryId === playingId;
        li.classList.toggle('is-playing', isPlaying);
        const playBtn = li.querySelector('.bank-play-btn');
        if (playBtn) {
          const entry = entries.find((e) => e.id === entryId);
          const name = entry ? entry.name : 'sound';
          playBtn.setAttribute('aria-pressed', String(isPlaying));
          playBtn.setAttribute('aria-label', isPlaying ? `Stop ${name}` : `Play ${name}`);
          playBtn.innerHTML = isPlaying
            ? '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="1"></rect></svg>'
            : '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><polygon points="4.5,2.5 13.5,8 4.5,13.5"></polygon></svg>';
        }
      });
    },

    getEntries() {
      return entries.slice();
    },
  };
}
