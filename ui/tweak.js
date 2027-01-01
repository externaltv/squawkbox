import { LAYERS, fromUnit, toUnit } from '../src/synth.js';
import { MAX_LAYERS } from '../src/codec.js';

function fmtTime(sec) {
  if (sec < 0.01) return `${(sec * 1000).toFixed(1)} ms`;
  if (sec < 0.1) return `${Math.round(sec * 1000)} ms`;
  return `${sec.toFixed(2)} s`;
}

function fmtFreq(hz) {
  if (hz >= 1000) return `${(hz / 1000).toFixed(2)} kHz`;
  return `${Math.round(hz)} Hz`;
}

function fmtPct(v) {
  return `${Math.round(v * 100)}%`;
}

function fmtSignedSt(v) {
  if (Math.abs(v) < 0.05) return '0.0 st';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(1)} st`;
}

const PARAM_META = {
  gain: { label: 'Level', fmt: (v) => v.toFixed(2) },
  start: { label: 'Start delay', fmt: fmtTime },
  attack: { label: 'Attack', fmt: fmtTime },
  hold: { label: 'Hold', fmt: fmtTime },
  decay: { label: 'Decay', fmt: fmtTime },
  curve: { label: 'Decay curve', fmt: (v) => v.toFixed(2) },
  f0: { label: 'Start freq', noiseLabel: 'Start cutoff', fmt: fmtFreq },
  f1: { label: 'Mid freq', noiseLabel: 'Mid cutoff', fmt: fmtFreq },
  f2: { label: 'End freq', noiseLabel: 'End cutoff', fmt: fmtFreq },
  knee: { label: 'Mid point', fmt: fmtPct },
  vibDepth: { label: 'Vibrato depth', fmt: (v) => `${v.toFixed(1)} st` },
  vibRate: { label: 'Vibrato rate', fmt: (v) => `${v.toFixed(1)} Hz` },
  jump: { label: 'Pitch jump', fmt: fmtSignedSt },
  jumpAt: { label: 'Jump time', fmt: fmtPct },
  fmRatio: { label: 'FM ratio', fmt: (v) => `${v.toFixed(2)}x` },
  fm0: { label: 'FM start', fmt: (v) => v.toFixed(2) },
  fm1: { label: 'FM end', fmt: (v) => v.toFixed(2) },
  drive: { label: 'Drive', fmt: fmtPct },
  q: { label: 'Resonance', fmt: (v) => v.toFixed(1) },
  mode: {
    label: 'Filter mode',
    fmt: (v) => (v <= 0.05 ? 'Low-pass' : v >= 0.95 ? 'Band-pass' : `${Math.round(v * 100)}% BP`),
  },
  crush: { label: 'Bit crush', fmt: (v) => `${Math.round(v)}x` },
};

const GROUPS = {
  tone: [
    { title: 'Envelope', names: ['gain', 'start', 'attack', 'hold', 'decay', 'curve'] },
    { title: 'Pitch', names: ['f0', 'f1', 'f2', 'knee', 'jump', 'jumpAt'] },
    { title: 'Modulation & tone', names: ['vibDepth', 'vibRate', 'fmRatio', 'fm0', 'fm1', 'drive'] },
  ],
  noise: [
    { title: 'Envelope', names: ['gain', 'start', 'attack', 'hold', 'decay', 'curve'] },
    { title: 'Filter sweep', names: ['f0', 'f1', 'f2', 'knee', 'vibDepth', 'vibRate'] },
    { title: 'Filter & grit', names: ['q', 'mode', 'crush'] },
  ],
};

function labelFor(kind, name) {
  const meta = PARAM_META[name];
  if (!meta) return name;
  return kind === 'noise' && meta.noiseLabel ? meta.noiseLabel : meta.label;
}

function formatFor(name, value) {
  const meta = PARAM_META[name];
  return meta ? meta.fmt(value) : value.toFixed(2);
}

export function createTweakEditor(container, { onBeforeEdit, onParamChange, onParamCommit, onDuplicate, onRemove }) {
  let renderedSignature = '';

  function layerSignature(patch) {
    return patch.map((l) => l.kind).join(',');
  }

  function build(patch) {
    container.replaceChildren();
    const canDuplicate = patch.length < MAX_LAYERS;
    const canRemove = patch.length > 1;

    patch.forEach((layer, layerIndex) => {
      const card = document.createElement('div');
      card.className = 'layer-card';
      card.dataset.layerIndex = String(layerIndex);

      const head = document.createElement('div');
      head.className = 'layer-head';

      const title = document.createElement('div');
      title.className = 'layer-title';

      const titleText = document.createElement('span');
      titleText.textContent = `Layer ${layerIndex + 1}`;
      const badge = document.createElement('span');
      badge.className = 'layer-badge';
      badge.dataset.kind = layer.kind;
      badge.textContent = layer.kind;
      title.append(titleText, badge);

      const actions = document.createElement('div');
      actions.className = 'layer-actions';

      const dupBtn = document.createElement('button');
      dupBtn.type = 'button';
      dupBtn.className = 'btn btn-sm';
      dupBtn.textContent = 'Duplicate';
      dupBtn.disabled = !canDuplicate;
      dupBtn.setAttribute('aria-label', `Duplicate layer ${layerIndex + 1}`);
      dupBtn.addEventListener('click', () => onDuplicate(layerIndex));

      const remBtn = document.createElement('button');
      remBtn.type = 'button';
      remBtn.className = 'btn btn-sm';
      remBtn.textContent = 'Remove';
      remBtn.disabled = !canRemove;
      remBtn.setAttribute('aria-label', `Remove layer ${layerIndex + 1}`);
      remBtn.addEventListener('click', () => onRemove(layerIndex));

      actions.append(dupBtn, remBtn);
      head.append(title, actions);

      const specMap = new Map(LAYERS[layer.kind]);
      const assigned = new Set();
      const groupDefs = (GROUPS[layer.kind] || []).map((g) => ({
        title: g.title,
        params: g.names.filter((n) => specMap.has(n)),
      }));
      groupDefs.forEach((g) => g.params.forEach((n) => assigned.add(n)));

      const extras = LAYERS[layer.kind].map(([n]) => n).filter((n) => !assigned.has(n));
      if (extras.length) {
        groupDefs.push({ title: 'Other', params: extras });
      }

      const groupsEl = document.createElement('div');
      groupsEl.className = 'layer-groups';

      groupDefs.forEach((group) => {
        const groupEl = document.createElement('div');
        groupEl.className = 'param-group';

        const groupTitle = document.createElement('h3');
        groupTitle.className = 'param-group-title';
        groupTitle.textContent = group.title;
        groupEl.append(groupTitle);

        group.params.forEach((paramName) => {
          const spec = specMap.get(paramName);
          const inputId = `tweak-l${layerIndex}-${paramName}`;

          const row = document.createElement('div');
          row.className = 'param-row';

          const labelLine = document.createElement('div');
          labelLine.className = 'param-label-line';

          const label = document.createElement('label');
          label.htmlFor = inputId;
          label.textContent = labelFor(layer.kind, paramName);

          const readout = document.createElement('span');
          readout.className = 'param-val';
          readout.dataset.param = paramName;
          readout.textContent = formatFor(paramName, layer[paramName]);

          labelLine.append(label, readout);

          const slider = document.createElement('input');
          slider.type = 'range';
          slider.id = inputId;
          slider.min = '0';
          slider.max = '1';
          slider.step = '0.001';
          slider.dataset.param = paramName;
          slider.value = String(toUnit(spec, layer[paramName]));

          let gestureCaptured = false;
          const captureOnce = () => {
            if (!gestureCaptured) {
              gestureCaptured = true;
              onBeforeEdit();
            }
          };

          slider.addEventListener('pointerdown', captureOnce);
          slider.addEventListener('keydown', (ev) => {
            if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || ev.key === 'ArrowUp' || ev.key === 'ArrowDown' || ev.key === 'Home' || ev.key === 'End' || ev.key === 'PageUp' || ev.key === 'PageDown') {
              captureOnce();
            }
          });

          slider.addEventListener('input', () => {
            captureOnce();
            const physical = fromUnit(spec, Number(slider.value));
            readout.textContent = formatFor(paramName, physical);
            onParamChange(layerIndex, paramName, physical);
          });

          slider.addEventListener('change', () => {
            gestureCaptured = false;
            const physical = fromUnit(spec, Number(slider.value));
            readout.textContent = formatFor(paramName, physical);
            onParamCommit(layerIndex, paramName, physical);
          });

          slider.addEventListener('blur', () => {
            gestureCaptured = false;
          });

          row.append(labelLine, slider);
          groupEl.append(row);
        });

        groupsEl.append(groupEl);
      });

      card.append(head, groupsEl);
      container.append(card);
    });
  }

  function updateValues(patch) {
    const cards = container.querySelectorAll('.layer-card');
    patch.forEach((layer, i) => {
      const card = cards[i];
      if (!card) return;
      const specMap = new Map(LAYERS[layer.kind]);
      card.querySelectorAll('input[type="range"]').forEach((slider) => {
        const param = slider.dataset.param;
        const spec = specMap.get(param);
        if (!spec) return;
        // Avoid fighting the user while they actively drag this slider.
        if (document.activeElement !== slider) {
          slider.value = String(toUnit(spec, layer[param]));
        }
      });
      card.querySelectorAll('.param-val').forEach((readout) => {
        const param = readout.dataset.param;
        if (param in layer) {
          readout.textContent = formatFor(param, layer[param]);
        }
      });
    });
  }

  return {
    render(patch, { forceRebuild = false } = {}) {
      if (!patch || !patch.length) {
        container.replaceChildren();
        renderedSignature = '';
        return;
      }
      const sig = layerSignature(patch);
      if (forceRebuild || sig !== renderedSignature) {
        renderedSignature = sig;
        build(patch);
      } else {
        updateValues(patch);
      }
    },
  };
}
