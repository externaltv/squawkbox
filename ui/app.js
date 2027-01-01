import { SR, MAX_SECONDS, render } from '../src/synth.js';
import { encode, decode, quantize, MAX_LAYERS } from '../src/codec.js';
import { fit } from '../src/fit.js';
import { prepare, melSpectrogram } from '../src/dsp.js';
import { encodeWav } from '../src/wav.js';
import {
  playSamples,
  playAB,
  stopPlayback,
  decodeAudioArrayBuffer,
  startMicRecording,
} from './audio.js';
import { buildSpecBitmap, drawScopeTrack, drawTimeRuler } from './scope.js';
import { createTweakEditor } from './tweak.js';
import { createVariationsDeck } from './variations.js';

const INITIAL_BUDGET = 20;
const MAX_BUDGET = 60;
const BUDGET_STEP = 15;
const MAX_RECORD_SECONDS = 3;
const MAX_UNDO = 40;
const AUTO_PLAY_MIN_GAP_MS = 750;

const $ = (id) => document.getElementById(id);

const els = {
  appStatus: $('app-status'),
  appStatusText: $('app-status-text'),
  sourceMeta: $('source-meta'),
  dropzone: $('dropzone'),
  dropzoneTitle: $('dropzone-title'),
  fileInput: $('file-input'),
  recordBtn: $('record-btn'),
  recordBtnLabel: $('record-btn-label'),
  recordMeterFill: $('record-meter-fill'),
  recordTime: $('record-time'),
  samplesWrap: $('samples-wrap'),
  sampleList: $('sample-list'),
  sampleCredit: $('sample-credit'),
  noticeBar: $('notice-bar'),
  noticeText: $('notice-text'),
  noticeDismiss: $('notice-dismiss'),

  metricMatch: $('metric-match'),
  metricEvals: $('metric-evals'),
  metricTimeLabel: $('metric-time-label'),
  metricTime: $('metric-time'),
  metricLayers: $('metric-layers'),
  fitStage: $('fit-stage'),
  stopFitBtn: $('stop-fit-btn'),
  improveBtn: $('improve-btn'),
  improveBtnLabel: $('improve-btn-label'),

  scopeEmpty: $('scope-empty'),
  scopeTracks: $('scope-tracks'),
  trackTarget: $('track-target'),
  timeRulerRow: $('time-ruler-row'),
  targetDur: $('target-dur'),
  recreationDur: $('recreation-dur'),
  canvasTarget: $('canvas-target'),
  canvasRuler: $('canvas-ruler'),
  canvasRecreation: $('canvas-recreation'),

  playOriginalBtn: $('play-original-btn'),
  playRecreationBtn: $('play-recreation-btn'),
  playAbBtn: $('play-ab-btn'),
  playAbLabel: $('play-ab-label'),
  autoplayToggle: $('autoplay-toggle'),

  resultPanel: $('result-panel'),
  sizeCompare: $('size-compare'),
  patchCode: $('patch-code'),
  copyPatchBtn: $('copy-patch-btn'),
  copyJsBtn: $('copy-js-btn'),
  downloadWavBtn: $('download-wav-btn'),
  copyLinkBtn: $('copy-link-btn'),

  variationsPanel: $('variations-panel'),
  variationGrid: $('variation-grid'),
  variationAmount: $('variation-amount'),
  variationAmountOut: $('variation-amount-out'),
  rerollBtn: $('reroll-btn'),

  tweakPanel: $('tweak-panel'),
  tweakToggle: $('tweak-toggle'),
  tweakCount: $('tweak-count'),
  tweakBody: $('tweak-body'),
  layerList: $('layer-list'),
  undoBtn: $('undo-btn'),
};

const state = {
  sourceName: '',
  targetSamples: null,
  targetSpecBitmap: null,
  patch: null,
  code: '',
  recSamples: null,
  recSpecBitmap: null,
  bestFit: null, // { patch, code, match, evals, layers }
  fitAttempt: 0,
  nextBudget: INITIAL_BUDGET,
  fitting: false,
  fitController: null,
  recording: false,
  recorder: null,
  playbackMode: null, // 'target' | 'recreation' | 'ab' | 'variation' | null
  playheadTrack: null, // 'target' | 'recreation' | null
  playheadSeconds: null,
  lastAutoPlayAt: 0,
  lastAutoPlayCode: '',
  undoStack: [],
  activeSampleFile: '',
};

let tweakRenderRaf = 0;
let tweakPlayTimer = 0;
let suppressHashChange = false;
const copyTimers = new WeakMap();

function clonePatch(patch) {
  return patch ? patch.map((l) => ({ ...l })) : null;
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(samples) {
  if (!samples || !samples.length) return '0.00 s';
  return `${(samples.length / SR).toFixed(2)} s`;
}

function formatPercent(match) {
  if (typeof match !== 'number' || Number.isNaN(match)) return '--';
  const pct = Math.max(0, Math.min(100, match * 100));
  return `${pct.toFixed(pct >= 99.5 || pct === 0 ? 0 : 1)}%`;
}

function setAppStatus(kind, text) {
  els.appStatus.dataset.state = kind;
  els.appStatusText.textContent = text;
}

function showNotice(text, kind = 'info') {
  els.noticeBar.hidden = false;
  els.noticeBar.dataset.kind = kind;
  els.noticeBar.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  els.noticeText.textContent = text;
}

function clearNotice() {
  els.noticeBar.hidden = true;
  els.noticeText.textContent = '';
}

function getViewSeconds() {
  const tDur = state.targetSamples ? state.targetSamples.length / SR : 0;
  const rDur = state.recSamples ? state.recSamples.length / SR : 0;
  return Math.max(0.1, tDur, rDur);
}

function redrawScope() {
  const hasAny = Boolean(state.targetSamples || state.recSamples);
  els.scopeEmpty.hidden = hasAny;
  els.scopeTracks.hidden = !hasAny;
  if (!hasAny) return;

  const hasTarget = Boolean(state.targetSamples);
  els.trackTarget.hidden = !hasTarget;
  const viewSeconds = getViewSeconds();

  if (hasTarget) {
    els.targetDur.textContent = formatDuration(state.targetSamples);
    drawScopeTrack(els.canvasTarget, {
      specBitmap: state.targetSpecBitmap,
      samples: state.targetSamples,
      viewSeconds,
      playheadSeconds: state.playheadSeconds,
      isPlayheadActive: state.playheadTrack === 'target',
    });
  }

  drawTimeRuler(els.canvasRuler, viewSeconds);

  els.recreationDur.textContent = state.recSamples ? formatDuration(state.recSamples) : '0.00 s';
  drawScopeTrack(els.canvasRecreation, {
    specBitmap: state.recSpecBitmap,
    samples: state.recSamples,
    viewSeconds,
    playheadSeconds: state.playheadSeconds,
    isPlayheadActive: state.playheadTrack === 'recreation',
    placeholderText: state.fitting ? 'Searching for layers...' : '',
  });
}

function updateTransportButtons() {
  const hasTarget = Boolean(state.targetSamples);
  const hasRec = Boolean(state.recSamples);

  els.playOriginalBtn.disabled = !hasTarget || state.recording;
  els.playRecreationBtn.disabled = !hasRec || state.recording;
  els.playAbBtn.disabled = !hasTarget || !hasRec || state.recording;

  els.playOriginalBtn.classList.toggle('is-playing', state.playbackMode === 'target');
  els.playRecreationBtn.classList.toggle('is-playing', state.playbackMode === 'recreation');
  els.playAbBtn.classList.toggle('is-playing', state.playbackMode === 'ab');
  if (state.playbackMode !== 'ab') {
    els.playAbLabel.textContent = 'A / B';
  }
}

function updateFitButtons() {
  els.stopFitBtn.hidden = !state.fitting;
  const showImprove = !state.fitting && Boolean(state.targetSamples) && Boolean(state.patch);
  els.improveBtn.hidden = !showImprove;
  if (showImprove) {
    els.improveBtnLabel.textContent = `Keep improving (${state.nextBudget} s)`;
  }
}

function updateUndoButton() {
  els.undoBtn.disabled = state.undoStack.length === 0;
}

function pushUndoSnapshot() {
  if (!state.patch) return;
  state.undoStack.push(clonePatch(state.patch));
  if (state.undoStack.length > MAX_UNDO) {
    state.undoStack.shift();
  }
  updateUndoButton();
}

function updateResultStrip() {
  if (!state.patch || !state.code) {
    els.resultPanel.hidden = true;
    return;
  }
  els.resultPanel.hidden = false;
  els.patchCode.textContent = state.code;

  const patchBytes = new TextEncoder().encode(state.code).length;
  const refSamples = state.targetSamples || state.recSamples;
  if (refSamples && refSamples.length) {
    const wavBytes = 44 + refSamples.length * 2;
    const ratio = wavBytes / Math.max(1, patchBytes);
    const ratioStr = ratio >= 10 ? `${Math.round(ratio)}x smaller` : `${ratio.toFixed(1)}x smaller`;
    const refLabel = state.targetSamples ? 'source WAV' : 'WAV';
    els.sizeCompare.textContent = `${formatBytes(patchBytes)} vs ${formatBytes(wavBytes)} ${refLabel} (${ratioStr})`;
  } else {
    els.sizeCompare.textContent = formatBytes(patchBytes);
  }
}

function updateUrlHash(code) {
  const nextHash = code ? `#p=${encodeURIComponent(code)}` : '';
  if (window.location.hash === nextHash) return;
  suppressHashChange = true;
  try {
    const url = new URL(window.location.href);
    url.hash = nextHash;
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore restricted history APIs.
  }
  setTimeout(() => {
    suppressHashChange = false;
  }, 0);
}

function applyPatch(patch, { updateVariations = true, updateTweak = true, syncHash = false, codeOverride = '' } = {}) {
  if (!patch || !patch.length) {
    state.patch = null;
    state.code = '';
    state.recSamples = null;
    state.recSpecBitmap = null;
    els.metricLayers.textContent = '0';
    els.resultPanel.hidden = true;
    els.variationsPanel.hidden = true;
    els.tweakPanel.hidden = true;
    updateTransportButtons();
    updateFitButtons();
    redrawScope();
    return;
  }

  const cleanPatch = quantize(patch);
  const code = codeOverride || encode(cleanPatch);
  const samples = render(cleanPatch);
  const spec = melSpectrogram(samples);

  state.patch = cleanPatch;
  state.code = code;
  state.recSamples = samples;
  state.recSpecBitmap = buildSpecBitmap(spec);

  els.metricLayers.textContent = String(cleanPatch.length);
  els.tweakCount.textContent = `${cleanPatch.length} ${cleanPatch.length === 1 ? 'layer' : 'layers'}`;

  updateResultStrip();
  updateTransportButtons();
  updateFitButtons();
  redrawScope();

  if (updateVariations) {
    els.variationsPanel.hidden = false;
    variationsDeck.setPatch(cleanPatch);
  }
  if (updateTweak) {
    els.tweakPanel.hidden = false;
    tweakEditor.render(cleanPatch);
  }
  if (syncHash) {
    updateUrlHash(code);
  }
}

function stopAnyPlayback() {
  stopPlayback();
  state.playbackMode = null;
  state.playheadTrack = null;
  state.playheadSeconds = null;
  variationsDeck.setPlayingIndex(-1);
  updateTransportButtons();
  redrawScope();
}

function playOriginal() {
  if (!state.targetSamples || state.recording) return;
  if (state.playbackMode === 'target') {
    stopAnyPlayback();
    return;
  }
  stopPlayback(); // before the new state is set, because it clears the old one
  variationsDeck.setPlayingIndex(-1);
  state.playbackMode = 'target';
  state.playheadTrack = 'target';
  state.playheadSeconds = 0;
  updateTransportButtons();
  redrawScope();

  playSamples(state.targetSamples, {
    onProgress(t) {
      state.playheadSeconds = t;
      redrawScope();
    },
    onEnd() {
      state.playbackMode = null;
      state.playheadTrack = null;
      state.playheadSeconds = null;
      updateTransportButtons();
      redrawScope();
    },
  });
}

function playRecreation({ isAuto = false } = {}) {
  if (!state.recSamples || state.recording) return;
  if (!isAuto && state.playbackMode === 'recreation') {
    stopAnyPlayback();
    return;
  }
  stopPlayback(); // before the new state is set, because it clears the old one
  variationsDeck.setPlayingIndex(-1);
  state.playbackMode = 'recreation';
  state.playheadTrack = 'recreation';
  state.playheadSeconds = 0;
  updateTransportButtons();
  redrawScope();

  playSamples(state.recSamples, {
    onProgress(t) {
      state.playheadSeconds = t;
      redrawScope();
    },
    onEnd() {
      state.playbackMode = null;
      state.playheadTrack = null;
      state.playheadSeconds = null;
      updateTransportButtons();
      redrawScope();
    },
  });
}

function playQuickAB() {
  if (!state.targetSamples || !state.recSamples || state.recording) return;
  if (state.playbackMode === 'ab') {
    stopAnyPlayback();
    return;
  }
  stopPlayback(); // before the new state is set, because it clears the old one
  variationsDeck.setPlayingIndex(-1);
  state.playbackMode = 'ab';
  state.playheadTrack = 'target';
  state.playheadSeconds = 0;
  els.playAbLabel.textContent = 'A · Original';
  updateTransportButtons();
  redrawScope();

  playAB(state.targetSamples, state.recSamples, {
    onPhase(phase) {
      state.playheadTrack = phase;
      els.playAbLabel.textContent = phase === 'target' ? 'A · Original' : 'B · Recreation';
      redrawScope();
    },
    onProgress(track, t) {
      state.playheadTrack = track;
      state.playheadSeconds = t;
      redrawScope();
    },
    onEnd() {
      state.playbackMode = null;
      state.playheadTrack = null;
      state.playheadSeconds = null;
      els.playAbLabel.textContent = 'A / B';
      updateTransportButtons();
      redrawScope();
    },
  });
}

const variationsDeck = createVariationsDeck({
  gridEl: els.variationGrid,
  amountInput: els.variationAmount,
  amountOut: els.variationAmountOut,
  rerollBtn: els.rerollBtn,
  onPlay(item, index) {
    if (state.recording) return;
    stopPlayback();
    state.playbackMode = 'variation';
    state.playheadTrack = null;
    state.playheadSeconds = null;
    variationsDeck.setPlayingIndex(index);
    updateTransportButtons();
    redrawScope();

    playSamples(item.samples, {
      onEnd() {
        state.playbackMode = null;
        variationsDeck.setPlayingIndex(-1);
        updateTransportButtons();
      },
    });
  },
  onUse(chosenPatch) {
    cancelFit();
    stopAnyPlayback();
    pushUndoSnapshot();
    clearNotice();
    els.fitStage.textContent = 'Variation';
    if (state.targetSamples) els.metricMatch.textContent = '--';
    applyPatch(chosenPatch, { updateVariations: true, updateTweak: true, syncHash: true });
    playRecreation({ isAuto: true });
  },
});

function scheduleTweakRenderAndPlay(shouldPlayNow) {
  if (!tweakRenderRaf) {
    tweakRenderRaf = requestAnimationFrame(() => {
      tweakRenderRaf = 0;
      if (!state.patch) return;
      const quantized = quantize(state.patch);
      const code = encode(quantized);
      const samples = render(quantized);
      state.patch = quantized;
      state.code = code;
      state.recSamples = samples;
      state.recSpecBitmap = buildSpecBitmap(melSpectrogram(samples));
      els.metricLayers.textContent = String(quantized.length);
      if (state.targetSamples && (!state.bestFit || code !== state.bestFit.code)) {
        els.metricMatch.textContent = '--';
      }
      updateResultStrip();
      updateTransportButtons();
      redrawScope();
      updateUrlHash(code);
    });
  }

  clearTimeout(tweakPlayTimer);
  if (shouldPlayNow) {
    tweakPlayTimer = setTimeout(() => {
      if (state.patch) {
        variationsDeck.setPatch(state.patch);
        playRecreation({ isAuto: true });
      }
    }, 30);
  } else {
    tweakPlayTimer = setTimeout(() => {
      if (state.patch) {
        playRecreation({ isAuto: true });
      }
    }, 150);
  }
}

const tweakEditor = createTweakEditor(els.layerList, {
  onBeforeEdit() {
    cancelFit();
    pushUndoSnapshot();
    els.fitStage.textContent = 'Edited';
  },
  onParamChange(layerIndex, paramName, physical) {
    if (!state.patch || !state.patch[layerIndex]) return;
    state.patch[layerIndex][paramName] = physical;
    scheduleTweakRenderAndPlay(false);
  },
  onParamCommit(layerIndex, paramName, physical) {
    if (!state.patch || !state.patch[layerIndex]) return;
    state.patch[layerIndex][paramName] = physical;
    scheduleTweakRenderAndPlay(true);
  },
  onDuplicate(layerIndex) {
    if (!state.patch || state.patch.length >= MAX_LAYERS) return;
    cancelFit();
    pushUndoSnapshot();
    const copy = { ...state.patch[layerIndex] };
    const next = clonePatch(state.patch);
    next.splice(layerIndex + 1, 0, copy);
    els.fitStage.textContent = 'Edited';
    if (state.targetSamples) els.metricMatch.textContent = '--';
    applyPatch(next, { updateVariations: true, updateTweak: true, syncHash: true });
    playRecreation({ isAuto: true });
  },
  onRemove(layerIndex) {
    if (!state.patch || state.patch.length <= 1) return;
    cancelFit();
    pushUndoSnapshot();
    const next = clonePatch(state.patch);
    next.splice(layerIndex, 1);
    els.fitStage.textContent = 'Edited';
    if (state.targetSamples) els.metricMatch.textContent = '--';
    applyPatch(next, { updateVariations: true, updateTweak: true, syncHash: true });
    playRecreation({ isAuto: true });
  },
});

function undoLastEdit() {
  if (!state.undoStack.length) return;
  cancelFit();
  stopAnyPlayback();
  const prev = state.undoStack.pop();
  updateUndoButton();
  const prevCode = encode(quantize(prev));
  if (state.bestFit && prevCode === state.bestFit.code) {
    els.metricMatch.textContent = formatPercent(state.bestFit.match);
    els.fitStage.textContent = 'Done';
  } else if (state.targetSamples) {
    els.metricMatch.textContent = '--';
  }
  applyPatch(prev, { updateVariations: true, updateTweak: true, syncHash: true });
  playRecreation({ isAuto: true });
}

function stopFit() {
  if (state.fitController) {
    state.fitController.abort();
  }
}

function cancelFit() {
  if (state.fitController) {
    state.fitController.abort();
    state.fitController = null;
  }
  if (state.fitting) {
    state.fitting = false;
    setAppStatus('ready', 'Ready');
    updateFitButtons();
  }
}

function detailLayers() {
  return Number(document.querySelector('input[name="detail"]:checked')?.value) || 5;
}

async function runFit({ budgetSeconds, keepBest }) {
  if (!state.targetSamples) return;
  cancelFit();

  // A result with more layers than the chosen detail allows cannot be kept or built on.
  const fits = state.bestFit && state.bestFit.patch.length <= detailLayers();
  const priorBest = keepBest && fits ? { ...state.bestFit, patch: clonePatch(state.bestFit.patch) } : null;
  const controller = new AbortController();
  state.fitController = controller;
  state.fitting = true;
  state.lastAutoPlayCode = state.code;
  state.lastAutoPlayAt = 0;

  setAppStatus('fitting', 'Fitting');
  els.metricTimeLabel.textContent = 'Time left';
  els.metricTime.textContent = `${budgetSeconds.toFixed(1)} s`;
  els.fitStage.textContent = 'Starting';
  updateFitButtons();
  redrawScope();

  let lastDrawnCode = state.code;

  try {
    state.fitAttempt++;
    const result = await fit(state.targetSamples, {
      seconds: budgetSeconds,
      maxLayers: detailLayers(),
      from: priorBest?.patch,
      seed: state.fitAttempt,
      signal: controller.signal,
      onProgress(p) {
        if (controller.signal.aborted) return;
        const left = Math.max(0, (p.seconds || budgetSeconds) - (p.elapsed || 0));
        els.metricTime.textContent = `${left.toFixed(1)} s`;
        els.metricEvals.textContent = (p.evals || 0).toLocaleString();
        els.metricLayers.textContent = String(p.layers || (p.patch ? p.patch.length : 0));
        els.fitStage.textContent = p.stage === 'polish' ? 'Polishing' : 'Sketching';

        const isBetterThanPrior = !priorBest || (typeof p.match === 'number' && p.match > priorBest.match);
        if (p.patch && isBetterThanPrior) {
          els.metricMatch.textContent = formatPercent(p.match);
          if (p.code && p.code !== lastDrawnCode) {
            lastDrawnCode = p.code;
            applyPatch(p.patch, {
              updateVariations: false,
              updateTweak: false,
              syncHash: false,
              codeOverride: p.code,
            });
            if (els.autoplayToggle.checked && !state.recording && state.playbackMode !== 'target' && state.playbackMode !== 'ab') {
              const now = performance.now();
              if (p.code !== state.lastAutoPlayCode && now - state.lastAutoPlayAt >= AUTO_PLAY_MIN_GAP_MS) {
                state.lastAutoPlayCode = p.code;
                state.lastAutoPlayAt = now;
                playRecreation({ isAuto: true });
              }
            }
          }
        }
      },
    });

    if (state.fitController !== controller) return;
    state.fitController = null;
    state.fitting = false;

    const won = result && result.patch && (!priorBest || result.match >= priorBest.match);
    if (won) {
      state.bestFit = {
        patch: clonePatch(result.patch),
        code: result.code || encode(quantize(result.patch)),
        match: result.match,
        evals: result.evals || 0,
        layers: result.layers || result.patch.length,
      };
      els.metricMatch.textContent = formatPercent(state.bestFit.match);
      els.metricEvals.textContent = state.bestFit.evals.toLocaleString();
      els.metricTimeLabel.textContent = 'Elapsed';
      els.metricTime.textContent = `${(result.elapsed || 0).toFixed(1)} s`;
      els.fitStage.textContent = controller.signal.aborted ? 'Stopped' : 'Done';
      state.nextBudget = Math.min(MAX_BUDGET, budgetSeconds + BUDGET_STEP);
      applyPatch(state.bestFit.patch, {
        updateVariations: true,
        updateTweak: true,
        syncHash: true,
        codeOverride: state.bestFit.code,
      });
    } else if (priorBest) {
      state.bestFit = priorBest;
      els.metricMatch.textContent = formatPercent(priorBest.match);
      els.metricTimeLabel.textContent = 'Elapsed';
      els.metricTime.textContent = `${(result && result.elapsed ? result.elapsed : 0).toFixed(1)} s`;
      els.fitStage.textContent = 'Kept best';
      state.nextBudget = Math.min(MAX_BUDGET, budgetSeconds + BUDGET_STEP);
      applyPatch(priorBest.patch, {
        updateVariations: true,
        updateTweak: true,
        syncHash: true,
        codeOverride: priorBest.code,
      });
      showNotice(`Kept the previous best match (${formatPercent(priorBest.match)}).`, 'info');
    } else {
      els.fitStage.textContent = controller.signal.aborted ? 'Stopped' : 'No match';
      els.metricTime.textContent = '0.0 s';
    }

    setAppStatus('ready', 'Ready');
    updateFitButtons();
    updateTransportButtons();
    redrawScope();
  } catch (err) {
    if (state.fitController === controller) {
      state.fitController = null;
      state.fitting = false;
      setAppStatus('idle', 'Ready');
      els.fitStage.textContent = '';
      updateFitButtons();
      showNotice(err && err.message ? err.message : 'Fitting failed.', 'error');
    }
  }
}

function measureNonSilentSpan(samples, sampleRate) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  if (peak < 1e-4) return { peak, activeDuration: 0 };

  const thresh = Math.max(peak * 0.01, 1e-4);
  let first = 0;
  while (first < samples.length && Math.abs(samples[first]) < thresh) first++;
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last]) < thresh) last--;
  return { peak, activeDuration: (last - first + 1) / sampleRate };
}

function loadTargetAudio(rawSamples, sampleRate, sourceName, rawDuration) {
  cancelFit();
  stopAnyPlayback();
  clearNotice();

  const { peak, activeDuration } = measureNonSilentSpan(rawSamples, sampleRate);
  if (peak < 1e-4 || activeDuration < 0.005) {
    showNotice('That sound is silent.', 'error');
    return;
  }

  let prepared;
  try {
    prepared = prepare(rawSamples, sampleRate);
  } catch (err) {
    showNotice(err && err.message ? err.message : 'Could not prepare that sound.', 'error');
    return;
  }

  if (!prepared || prepared.length < 32) {
    showNotice('That sound is silent.', 'error');
    return;
  }

  let prepPeak = 0;
  for (let i = 0; i < prepared.length; i++) {
    const a = Math.abs(prepared[i]);
    if (a > prepPeak) prepPeak = a;
  }
  if (prepPeak < 1e-4) {
    showNotice('That sound is silent.', 'error');
    return;
  }

  const totalDur = rawDuration || rawSamples.length / sampleRate;
  const trimmedLong = activeDuration > MAX_SECONDS + 0.08 || (totalDur > MAX_SECONDS + 0.08 && prepared.length >= Math.floor(MAX_SECONDS * SR) - 64);
  if (trimmedLong) {
    const shownDur = Math.max(activeDuration, totalDur);
    showNotice(`Sound is ${shownDur.toFixed(1)} s long. Only the first ${MAX_SECONDS} s are used.`, 'info');
  }

  state.sourceName = sourceName;
  state.targetSamples = prepared;
  state.targetSpecBitmap = buildSpecBitmap(melSpectrogram(prepared));
  state.bestFit = null;
  state.nextBudget = INITIAL_BUDGET;
  state.undoStack = [];
  updateUndoButton();

  els.sourceMeta.textContent = `${sourceName} (${formatDuration(prepared)})`;
  els.dropzoneTitle.textContent = sourceName;
  els.metricMatch.textContent = '--';
  els.metricEvals.textContent = '0';

  applyPatch(null);
  updateUrlHash(''); // the old link no longer describes what is on screen
  redrawScope();
  updateTransportButtons();
  runFit({ budgetSeconds: INITIAL_BUDGET, keepBest: false });
}

// Files, samples, recordings and links can all finish loading late. Each one claims the
// stage when it starts, and gives up if something newer has claimed it since.
let sourceClaim = 0;

function claimSource() {
  const mine = ++sourceClaim;
  if (state.recorder) state.recorder.cancel();
  resetRecordControls();
  return () => mine !== sourceClaim;
}

function resetRecordControls() {
  state.recording = false;
  state.recorder = null;
  els.recordBtn.disabled = false;
  els.recordBtn.setAttribute('aria-pressed', 'false');
  els.recordBtnLabel.textContent = 'Record mic';
  els.recordMeterFill.style.width = '0%';
  els.recordTime.textContent = `0.0 / ${MAX_RECORD_SECONDS.toFixed(1)} s`;
  if (!state.fitting) setAppStatus('ready', 'Ready');
  updateTransportButtons();
}

async function handleAudioFile(file) {
  if (!file) return;
  const isStale = claimSource();
  clearActiveSample();
  clearNotice();
  let buf;
  try {
    buf = await file.arrayBuffer();
  } catch {
    if (isStale()) return;
    showNotice('Could not read that file.', 'error');
    return;
  }
  let decoded;
  try {
    decoded = await decodeAudioArrayBuffer(buf);
  } catch {
    if (isStale()) return;
    showNotice('Could not decode that audio file. Try WAV, MP3, OGG, or M4A.', 'error');
    return;
  }
  if (isStale()) return;
  loadTargetAudio(decoded.samples, decoded.sampleRate, file.name || 'Audio file', decoded.duration);
}

async function toggleRecording() {
  if (state.recording) {
    if (state.recorder) state.recorder.stop();
    return;
  }

  const isStale = claimSource();
  cancelFit();
  clearActiveSample();
  clearNotice();
  els.recordBtn.disabled = true;

  const rec = await startMicRecording({
    maxSeconds: MAX_RECORD_SECONDS,
    isCancelled: isStale,
    onLevel(level) {
      els.recordMeterFill.style.width = `${Math.round(level * 100)}%`;
    },
    onTime(sec) {
      els.recordTime.textContent = `${sec.toFixed(1)} / ${MAX_RECORD_SECONDS.toFixed(1)} s`;
    },
    onComplete({ samples, sampleRate, duration }) {
      if (isStale()) return;
      resetRecordControls();
      loadTargetAudio(samples, sampleRate, 'Microphone recording', duration);
    },
    onError(message) {
      if (isStale()) return;
      resetRecordControls();
      showNotice(message, 'error');
    },
  });

  if (rec && !isStale()) {
    state.recording = true;
    state.recorder = rec;
    els.recordBtn.disabled = false;
    els.recordBtn.setAttribute('aria-pressed', 'true');
    els.recordBtnLabel.textContent = 'Stop recording';
    setAppStatus('recording', 'Recording');
    updateTransportButtons();
  }
}

function clearActiveSample() {
  state.activeSampleFile = '';
  els.sampleCredit.textContent = '';
  els.sampleList.querySelectorAll('.sample-btn').forEach((btn) => {
    btn.classList.remove('is-active');
    btn.setAttribute('aria-pressed', 'false');
  });
}

function isSafeRelativeFile(file) {
  if (typeof file !== 'string' || !file.length) return false;
  if (file.includes('..') || file.startsWith('/') || file.includes('\\') || /^[a-zA-Z]+:/.test(file)) {
    return false;
  }
  return true;
}

async function loadSamplesIndex() {
  try {
    const res = await fetch('./samples/index.json');
    if (!res.ok) return;
    const data = await res.json();
    if (!Array.isArray(data) || !data.length) return;

    const valid = data.filter(
      (item) => item && typeof item === 'object' && isSafeRelativeFile(item.file) && typeof item.name === 'string' && item.name.trim().length > 0
    );
    if (!valid.length) return;

    els.sampleList.replaceChildren();
    valid.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sample-btn';
      btn.setAttribute('aria-pressed', 'false');
      if (typeof item.credit === 'string' && item.credit.trim()) {
        btn.title = item.credit.trim();
      }

      const nameSpan = document.createElement('span');
      nameSpan.textContent = item.name.trim();
      btn.append(nameSpan);

      if (item.kind === 'recorded' || item.kind === 'synthetic') {
        const kindSpan = document.createElement('span');
        kindSpan.className = 'sample-kind';
        kindSpan.textContent = item.kind === 'recorded' ? 'real' : 'synth';
        btn.append(kindSpan);
      }

      btn.addEventListener('click', async () => {
        const isStale = claimSource();
        clearNotice();
        clearActiveSample();
        state.activeSampleFile = item.file;
        btn.classList.add('is-active');
        btn.setAttribute('aria-pressed', 'true');
        els.sampleCredit.textContent = typeof item.credit === 'string' ? item.credit.trim() : '';

        try {
          const sampleUrl = `./samples/${item.file.split('/').map(encodeURIComponent).join('/')}`;
          const audioRes = await fetch(sampleUrl);
          if (!audioRes.ok) throw new Error('Sample file could not be loaded.');
          const buf = await audioRes.arrayBuffer();
          const decoded = await decodeAudioArrayBuffer(buf);
          if (isStale()) return;
          loadTargetAudio(decoded.samples, decoded.sampleRate, item.name.trim(), decoded.duration);
        } catch {
          if (isStale()) return;
          showNotice(`Could not load sample "${item.name.trim()}".`, 'error');
        }
      });

      els.sampleList.append(btn);
    });

    els.samplesWrap.hidden = false;
  } catch {
    // Missing or unreadable samples/index.json: leave sample list hidden.
  }
}

function loadFromHash() {
  const hash = window.location.hash || '';
  if (!hash.startsWith('#p=')) return false;

  let rawCode;
  try {
    rawCode = decodeURIComponent(hash.slice(3));
  } catch {
    showNotice('This share link is damaged.', 'error');
    return true;
  }

  let patch;
  try {
    patch = decode(rawCode);
  } catch (err) {
    showNotice(err && err.message ? err.message : 'This patch is damaged.', 'error');
    return true;
  }

  claimSource();
  cancelFit();
  stopAnyPlayback();
  clearActiveSample();
  clearNotice();

  state.sourceName = 'Shared patch';
  state.targetSamples = null;
  state.targetSpecBitmap = null;
  state.bestFit = null;
  state.undoStack = [];
  updateUndoButton();

  els.sourceMeta.textContent = 'Shared patch (no target)';
  els.dropzoneTitle.textContent = 'Drop audio file or browse';
  els.metricMatch.textContent = '--';
  els.metricEvals.textContent = '--';
  els.metricTimeLabel.textContent = 'Mode';
  els.metricTime.textContent = 'Shared';
  els.fitStage.textContent = '';

  applyPatch(patch, { updateVariations: true, updateTweak: true, syncHash: false });
  setAppStatus('ready', 'Ready');
  return true;
}

async function copyTextWithFeedback(text, button, doneLabel = 'Copied') {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      throw new Error('Clipboard API unavailable');
    }
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    try {
      if (!document.execCommand('copy')) {
        showNotice('Your browser blocked copying. Select the text and copy it yourself.', 'error');
        return;
      }
    } finally {
      ta.remove();
    }
  }

  const labelEl = button.querySelector('span');
  if (!labelEl) return;
  if (!button.dataset.origLabel) {
    button.dataset.origLabel = labelEl.textContent;
  }
  labelEl.textContent = doneLabel;
  button.classList.add('btn-copied');

  const prevTimer = copyTimers.get(button);
  if (prevTimer) clearTimeout(prevTimer);
  copyTimers.set(
    button,
    setTimeout(() => {
      labelEl.textContent = button.dataset.origLabel;
      button.classList.remove('btn-copied');
    }, 1500)
  );
}

function makeJsSnippet(code) {
  return `import { squawk } from './player/squawkbox.js';\n\nsquawk(${JSON.stringify(code)});`;
}

function makeShareUrl(code) {
  const url = new URL(window.location.href);
  url.hash = `#p=${encodeURIComponent(code)}`;
  return url.toString();
}

function safeDownloadBaseName(name) {
  const cleaned = (name || 'squawkbox')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return cleaned || 'squawkbox';
}

function downloadCurrentWav() {
  if (!state.recSamples || !state.recSamples.length) return;
  const wavBytes = encodeWav(state.recSamples, SR);
  const blob = new Blob([wavBytes], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeDownloadBaseName(state.sourceName)}.wav`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Event wiring
els.dropzone.addEventListener('click', () => {
  els.fileInput.value = '';
  els.fileInput.click();
});

els.dropzone.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' || ev.key === ' ') {
    ev.preventDefault();
    els.fileInput.value = '';
    els.fileInput.click();
  }
});

els.fileInput.addEventListener('change', () => {
  const file = els.fileInput.files && els.fileInput.files[0];
  if (file) handleAudioFile(file);
});

els.dropzone.addEventListener('dragover', (ev) => {
  ev.preventDefault();
  els.dropzone.classList.add('is-dragover');
});

els.dropzone.addEventListener('dragleave', () => {
  els.dropzone.classList.remove('is-dragover');
});

els.dropzone.addEventListener('drop', (ev) => {
  ev.preventDefault();
  els.dropzone.classList.remove('is-dragover');
  const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
  if (file) handleAudioFile(file);
});

// Prevent accidental file navigation when dropping slightly outside the dropzone.
window.addEventListener('dragover', (ev) => {
  if (ev.dataTransfer && Array.from(ev.dataTransfer.types).includes('Files')) {
    ev.preventDefault();
  }
});

window.addEventListener('drop', (ev) => {
  if (ev.target === els.dropzone || els.dropzone.contains(ev.target)) return;
  if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length) {
    ev.preventDefault();
    handleAudioFile(ev.dataTransfer.files[0]);
  }
});

els.recordBtn.addEventListener('click', toggleRecording);
els.noticeDismiss.addEventListener('click', clearNotice);

els.stopFitBtn.addEventListener('click', () => {
  stopFit();
});

els.improveBtn.addEventListener('click', () => {
  if (!state.targetSamples || state.fitting) return;
  clearNotice();
  runFit({ budgetSeconds: state.nextBudget, keepBest: true });
});

els.playOriginalBtn.addEventListener('click', playOriginal);
els.playRecreationBtn.addEventListener('click', () => playRecreation());
els.playAbBtn.addEventListener('click', playQuickAB);

els.copyPatchBtn.addEventListener('click', () => {
  if (!state.code) return;
  copyTextWithFeedback(state.code, els.copyPatchBtn);
});

els.copyJsBtn.addEventListener('click', () => {
  if (!state.code) return;
  copyTextWithFeedback(makeJsSnippet(state.code), els.copyJsBtn);
});

els.downloadWavBtn.addEventListener('click', downloadCurrentWav);

els.copyLinkBtn.addEventListener('click', () => {
  if (!state.code) return;
  const link = makeShareUrl(state.code);
  updateUrlHash(state.code);
  copyTextWithFeedback(link, els.copyLinkBtn);
});

els.tweakToggle.addEventListener('click', () => {
  const expanded = els.tweakToggle.getAttribute('aria-expanded') === 'true';
  els.tweakToggle.setAttribute('aria-expanded', String(!expanded));
  els.tweakBody.hidden = expanded;
});

els.undoBtn.addEventListener('click', undoLastEdit);

window.addEventListener('keydown', (ev) => {
  const tag = ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : '';
  const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || (ev.target && ev.target.isContentEditable);

  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z' && !ev.shiftKey && !isTyping) {
    if (state.undoStack.length) {
      ev.preventDefault();
      undoLastEdit();
    }
    return;
  }

  if (isTyping || ev.ctrlKey || ev.metaKey || ev.altKey) return;

  if (ev.key === '1') {
    playOriginal();
  } else if (ev.key === '2') {
    playRecreation();
  } else if (ev.key.toLowerCase() === 'a') {
    playQuickAB();
  } else if (ev.key === 'Escape') {
    if (state.recording && state.recorder) state.recorder.stop();
    else if (state.fitting) stopFit();
    else stopAnyPlayback();
  }
});

window.addEventListener('hashchange', () => {
  if (suppressHashChange) return;
  loadFromHash();
});

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    redrawScope();
    variationsDeck.redrawPreviews();
  }, 60);
});

// Boot
loadSamplesIndex();
loadFromHash();
updateTransportButtons();
updateFitButtons();
updateUndoButton();
