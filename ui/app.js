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
import { createRegionPicker } from './trimmer.js';
import { createSoundBank } from './bank.js';
import { DEFAULT_EXAMPLE } from './example.js';
import {
  clonePatch,
  formatBytes,
  formatDuration,
  formatPercent,
  isSafeRelativeFile,
  safeDownloadBaseName,
  makeJsSnippet,
  makeShareUrl,
  copyText,
  measureNonSilentSpan,
} from './format.js';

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
  srLive: $('sr-live'),
  sourceMeta: $('source-meta'),
  changeRegionBtn: $('change-region-btn'),
  dropzone: $('dropzone'),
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

  regionPicker: {
    root: $('region-picker'),
    title: $('region-title'),
    readout: $('region-readout'),
    stage: $('region-stage'),
    canvas: $('region-canvas'),
    selectionBand: $('region-selection'),
    handleStart: $('region-handle-start'),
    handleEnd: $('region-handle-end'),
    playBtn: $('region-play-btn'),
    playLabel: $('region-play-label'),
    matchBtn: $('region-match-btn'),
    cancelBtn: $('region-cancel-btn'),
  },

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
  snippetVary: $('snippet-vary'),
  snippetVaryOut: $('snippet-vary-out'),
  saveBankForm: $('save-bank-form'),
  saveBankName: $('save-bank-name'),
  saveBankBtn: $('save-bank-btn'),

  bank: {
    count: $('bank-count'),
    status: $('bank-status'),
    undoBar: $('bank-undo-bar'),
    undoText: $('bank-undo-text'),
    undoBtn: $('bank-undo-btn'),
    empty: $('bank-empty'),
    list: $('bank-list'),
    exportJsBtn: $('bank-export-js-btn'),
    exportJsonBtn: $('bank-export-json-btn'),
    importBtn: $('bank-import-btn'),
    importInput: $('bank-import-input'),
  },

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
  isExample: false,
  targetSamples: null,
  targetSpecBitmap: null,
  longSource: null, // { samples, sampleRate, duration, sourceName, selection }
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
  playbackMode: null, // 'target' | 'recreation' | 'ab' | 'variation' | 'region' | 'bank' | null
  playheadTrack: null, // 'target' | 'recreation' | null
  playheadSeconds: null,
  playingBankId: null,
  lastAutoPlayAt: 0,
  lastAutoPlayCode: '',
  undoStack: [],
  activeSampleFile: '',
};

let tweakRenderRaf = 0;
let tweakPlayTimer = 0;
let suppressHashChange = false;
const copyTimers = new WeakMap();

function cancelPendingTweakWork() {
  if (tweakRenderRaf) {
    cancelAnimationFrame(tweakRenderRaf);
    tweakRenderRaf = 0;
  }
  if (tweakPlayTimer) {
    clearTimeout(tweakPlayTimer);
    tweakPlayTimer = 0;
  }
}

function announce(text) {
  if (!els.srLive) return;
  els.srLive.textContent = '';
  requestAnimationFrame(() => {
    els.srLive.textContent = text;
  });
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

function getSnippetVary() {
  const v = Number(els.snippetVary ? els.snippetVary.value : 0);
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

function updateVaryOutput() {
  if (!els.snippetVaryOut) return;
  const v = getSnippetVary();
  els.snippetVaryOut.textContent = v <= 0 ? 'Off' : `${Math.round(v * 100)}%`;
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
  els.playOriginalBtn.setAttribute('aria-pressed', String(state.playbackMode === 'target'));
  els.playRecreationBtn.setAttribute('aria-pressed', String(state.playbackMode === 'recreation'));
  els.playAbBtn.setAttribute('aria-pressed', String(state.playbackMode === 'ab'));

  if (state.playbackMode !== 'ab') {
    els.playAbLabel.textContent = 'A / B';
  }
}

function updateFitButtons() {
  els.stopFitBtn.hidden = !state.fitting;
  const showImprove = !state.fitting && Boolean(state.targetSamples) && Boolean(state.patch);
  els.improveBtn.hidden = !showImprove;
  if (showImprove) {
    const budget = state.bestFit && state.bestFit.patch.length <= detailLayers()
      ? state.nextBudget
      : INITIAL_BUDGET;
    els.improveBtnLabel.textContent = `Keep improving (${budget} s)`;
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

  if (els.saveBankName && document.activeElement !== els.saveBankName) {
    els.saveBankName.value = soundBank.suggestName(state.sourceName || 'Sound');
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
  cancelPendingTweakWork();
  if (!patch || !patch.length) {
    state.patch = null;
    state.code = '';
    state.recSamples = null;
    state.recSpecBitmap = null;
    els.patchCode.textContent = '';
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

function clearSecondaryPlayStates() {
  variationsDeck.setPlayingIndex(-1);
  if (state.playingBankId) {
    state.playingBankId = null;
    soundBank.setPlayingId(null);
  }
  if (regionPicker.isOpen()) {
    regionPicker.setPreviewState({ playing: false, playheadSec: null });
  }
}

function stopAnyPlayback() {
  stopPlayback();
  state.playbackMode = null;
  state.playheadTrack = null;
  state.playheadSeconds = null;
  clearSecondaryPlayStates();
  updateTransportButtons();
  redrawScope();
}

function playOriginal() {
  if (!state.targetSamples || state.recording) return;
  if (state.playbackMode === 'target') {
    stopAnyPlayback();
    return;
  }
  stopPlayback();
  clearSecondaryPlayStates();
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
  stopPlayback();
  clearSecondaryPlayStates();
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
  stopPlayback();
  clearSecondaryPlayStates();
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

const regionPicker = createRegionPicker(els.regionPicker, {
  maxSeconds: MAX_SECONDS,
  onPreview(slice) {
    if (state.recording) return;
    stopPlayback();
    clearSecondaryPlayStates();
    state.playbackMode = 'region';
    state.playheadTrack = null;
    state.playheadSeconds = null;
    updateTransportButtons();
    regionPicker.setPreviewState({ playing: true, playheadSec: 0 });

    playSamples(slice.samples, {
      sampleRate: slice.sampleRate,
      onProgress(t) {
        regionPicker.setPreviewState({ playing: true, playheadSec: t });
      },
      onEnd() {
        state.playbackMode = null;
        regionPicker.setPreviewState({ playing: false, playheadSec: null });
        updateTransportButtons();
      },
    });
  },
  onStopPreview() {
    if (state.playbackMode === 'region') {
      stopAnyPlayback();
    }
  },
  onMatch(slice) {
    stopAnyPlayback();
    if (state.longSource) {
      state.longSource.selection = { startSec: slice.startSec, endSec: slice.endSec };
    }
    regionPicker.close();
    els.changeRegionBtn.hidden = !state.longSource;
    loadTargetAudio(slice.samples, slice.sampleRate, slice.sourceName, slice.duration, { keepLongSource: true });
  },
  onCancel: cancelRegion,
});

const soundBank = createSoundBank(els.bank, {
  getVary: getSnippetVary,
  onPlay(entry, samples) {
    if (state.recording) return;
    if (state.playbackMode === 'bank' && state.playingBankId === entry.id) {
      stopAnyPlayback();
      return;
    }
    stopPlayback();
    clearSecondaryPlayStates();
    state.playbackMode = 'bank';
    state.playingBankId = entry.id;
    state.playheadTrack = null;
    state.playheadSeconds = null;
    soundBank.setPlayingId(entry.id);
    updateTransportButtons();
    redrawScope();

    playSamples(samples, {
      onEnd() {
        state.playbackMode = null;
        state.playingBankId = null;
        soundBank.setPlayingId(null);
        updateTransportButtons();
      },
    });
  },
  onLoad(entry) {
    let patch;
    try {
      patch = decode(entry.code);
    } catch {
      showNotice(`Could not load "${entry.name}" — patch is damaged.`, 'error');
      return;
    }
    claimSource();
    cancelFit();
    stopAnyPlayback();
    clearActiveSample();
    clearNotice();
    state.longSource = null;
    regionPicker.close();
    els.changeRegionBtn.hidden = true;

    state.sourceName = entry.name;
    state.isExample = false;
    state.targetSamples = null;
    state.targetSpecBitmap = null;
    state.bestFit = null;
    state.undoStack = [];
    updateUndoButton();

    els.sourceMeta.textContent = `${entry.name} (from bank)`;
    els.metricMatch.textContent = '--';
    els.metricEvals.textContent = '--';
    els.metricTimeLabel.textContent = 'Source';
    els.metricTime.textContent = 'Bank';
    els.fitStage.textContent = '';

    applyPatch(patch, { updateVariations: true, updateTweak: true, syncHash: true, codeOverride: entry.code });
    setAppStatus('ready', 'Ready');
    announce(`Loaded ${entry.name} from sound bank.`);
  },
  onNotify(msg, kind) {
    showNotice(msg, kind);
  },
});

const variationsDeck = createVariationsDeck({
  gridEl: els.variationGrid,
  amountInput: els.variationAmount,
  amountOut: els.variationAmountOut,
  rerollBtn: els.rerollBtn,
  onPlay(item, index) {
    if (state.recording) return;
    stopPlayback();
    clearSecondaryPlayStates();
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
  if (typeof Worker === 'undefined') {
    showNotice('Web Workers are unavailable in this browser, so matching cannot run.', 'error');
    return;
  }

  cancelFit();

  const limit = detailLayers();
  // A result with more layers than the chosen detail allows cannot be kept or built on.
  const fits = state.bestFit && state.bestFit.patch.length <= limit;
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
  announce(`Matching ${state.sourceName || 'sound'} with up to ${limit} layers.`);

  let lastDrawnCode = state.code;

  try {
    state.fitAttempt++;
    const result = await fit(state.targetSamples, {
      seconds: budgetSeconds,
      maxLayers: limit,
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

        const withinLimit = !p.patch || p.patch.length <= limit;
        const isBetterThanPrior = !priorBest || (typeof p.match === 'number' && p.match > priorBest.match);
        if (p.patch && withinLimit && isBetterThanPrior) {
          els.metricMatch.textContent = formatPercent(p.match);
          if (p.code && p.code !== lastDrawnCode) {
            lastDrawnCode = p.code;
            applyPatch(p.patch, {
              updateVariations: false,
              updateTweak: false,
              syncHash: false,
              codeOverride: p.code,
            });
            if (
              els.autoplayToggle.checked &&
              !state.recording &&
              state.playbackMode !== 'target' &&
              state.playbackMode !== 'ab'
            ) {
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

    const resultValid = result && result.patch && result.patch.length <= limit;
    const won = resultValid && (!priorBest || result.match >= priorBest.match);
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
      announce(`Match finished at ${formatPercent(state.bestFit.match)}.`);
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

function loadTargetAudio(rawSamples, sampleRate, sourceName, rawDuration, { keepLongSource = false } = {}) {
  cancelFit();
  stopAnyPlayback();
  clearNotice();

  if (!keepLongSource) {
    state.longSource = null;
    regionPicker.close();
    els.changeRegionBtn.hidden = true;
  }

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

  state.sourceName = sourceName;
  state.isExample = false;
  state.targetSamples = prepared;
  state.targetSpecBitmap = buildSpecBitmap(melSpectrogram(prepared));
  state.bestFit = null;
  state.nextBudget = INITIAL_BUDGET;
  state.undoStack = [];
  updateUndoButton();

  els.sourceMeta.textContent = `${sourceName} (${formatDuration(prepared)})`;
  els.metricMatch.textContent = '--';
  els.metricEvals.textContent = '0';

  applyPatch(null);
  updateUrlHash('');
  redrawScope();
  updateTransportButtons();
  runFit({ budgetSeconds: INITIAL_BUDGET, keepBest: false });
}

// Files, samples, recordings, examples and links can all finish loading late.
// Each claims the stage when it starts, and gives up if something newer has claimed it since.
let sourceClaim = 0;

// Leaves the region picker. If nothing from the new file was matched, the sound before it is still loaded.
function cancelRegion() {
  stopAnyPlayback();
  regionPicker.close();
  const before = state.longSource?.before;
  if (before && !state.longSource.selection) {
    state.longSource = before.longSource;
    els.sourceMeta.textContent = before.meta;
    if (before.sampleFile) highlightSampleByFile(before.sampleFile, before.credit);
  }
  els.changeRegionBtn.hidden = !state.longSource;
}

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
  const before = {
    longSource: regionPicker.isOpen() && !state.longSource?.selection ? null : state.longSource,
    meta: els.sourceMeta.textContent,
    sampleFile: state.activeSampleFile,
    credit: els.sampleCredit.textContent,
  };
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

  const sourceName = file.name || 'Audio file';
  const totalDuration = decoded.duration || decoded.samples.length / decoded.sampleRate;

  // Files longer than MAX_SECONDS open the interactive region picker so the user chooses which slice to match.
  if (totalDuration > MAX_SECONDS + 0.05) {
    const { peak, activeDuration } = measureNonSilentSpan(decoded.samples, decoded.sampleRate);
    if (peak < 1e-4 || activeDuration < 0.005) {
      showNotice('That sound is silent.', 'error');
      return;
    }
    cancelFit();
    stopAnyPlayback();
    state.longSource = {
      samples: decoded.samples,
      sampleRate: decoded.sampleRate,
      duration: totalDuration,
      sourceName,
      selection: null,
      before: regionPicker.isOpen() && state.longSource?.before ? state.longSource.before : before,
    };
    els.sourceMeta.textContent = `${sourceName} (${totalDuration.toFixed(1)} s — pick up to ${MAX_SECONDS} s)`;
    els.changeRegionBtn.hidden = true;
    regionPicker.open(state.longSource);
    announce(`Loaded ${sourceName}, ${totalDuration.toFixed(1)} seconds. Choose up to ${MAX_SECONDS} seconds to match.`);
    return;
  }

  loadTargetAudio(decoded.samples, decoded.sampleRate, sourceName, totalDuration);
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
  regionPicker.close();
  state.longSource = null;
  els.changeRegionBtn.hidden = true;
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

function highlightSampleByFile(file, credit = '') {
  state.activeSampleFile = file;
  els.sampleCredit.textContent = credit;
  els.sampleList.querySelectorAll('.sample-btn').forEach((btn) => {
    const active = btn.dataset.sampleFile === file;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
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
      btn.dataset.sampleFile = item.file;
      const isCurrent = state.activeSampleFile === item.file;
      btn.classList.toggle('is-active', isCurrent);
      btn.setAttribute('aria-pressed', String(isCurrent));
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
        highlightSampleByFile(item.file, typeof item.credit === 'string' ? item.credit.trim() : '');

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

    if (state.activeSampleFile) {
      const match = valid.find((v) => v.file === state.activeSampleFile);
      if (match && typeof match.credit === 'string') {
        els.sampleCredit.textContent = match.credit.trim();
      }
    }

    els.samplesWrap.hidden = false;
  } catch {
    // Missing or unreadable samples/index.json: leave sample list hidden.
  }
}

async function loadDefaultExample() {
  const isStale = claimSource();
  let patch;
  try {
    patch = decode(DEFAULT_EXAMPLE.code);
  } catch {
    return;
  }
  if (isStale()) return;

  state.sourceName = DEFAULT_EXAMPLE.name;
  state.isExample = true;
  state.targetSamples = null;
  state.targetSpecBitmap = null;
  state.bestFit = {
    patch: clonePatch(patch),
    code: DEFAULT_EXAMPLE.code,
    match: DEFAULT_EXAMPLE.match,
    evals: DEFAULT_EXAMPLE.evals,
    layers: patch.length,
  };
  state.nextBudget = Math.min(MAX_BUDGET, INITIAL_BUDGET + BUDGET_STEP);
  state.undoStack = [];
  updateUndoButton();

  highlightSampleByFile(DEFAULT_EXAMPLE.file, DEFAULT_EXAMPLE.credit);
  els.sourceMeta.textContent = `Example · ${DEFAULT_EXAMPLE.name}`;
  els.metricMatch.textContent = formatPercent(DEFAULT_EXAMPLE.match);
  els.metricEvals.textContent = DEFAULT_EXAMPLE.evals.toLocaleString();
  els.metricTimeLabel.textContent = 'Elapsed';
  els.metricTime.textContent = `${DEFAULT_EXAMPLE.elapsed.toFixed(1)} s`;
  els.fitStage.textContent = 'Example';

  applyPatch(patch, {
    updateVariations: true,
    updateTweak: true,
    syncHash: false,
    codeOverride: DEFAULT_EXAMPLE.code,
  });
  setAppStatus('ready', 'Ready');

  try {
    const res = await fetch(`./samples/${encodeURIComponent(DEFAULT_EXAMPLE.file)}`);
    if (!res.ok) return;
    const buf = await res.arrayBuffer();
    const decoded = await decodeAudioArrayBuffer(buf);
    if (isStale()) return;

    const prepared = prepare(decoded.samples, decoded.sampleRate);
    if (!prepared || prepared.length < 32 || isStale()) return;

    state.targetSamples = prepared;
    state.targetSpecBitmap = buildSpecBitmap(melSpectrogram(prepared));
    els.sourceMeta.textContent = `Example · ${DEFAULT_EXAMPLE.name} (${formatDuration(prepared)})`;
    updateResultStrip();
    updateTransportButtons();
    updateFitButtons();
    redrawScope();
  } catch {
    // Even if sample fetch fails offline, the synth patch remains playable and editable.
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
  state.longSource = null;
  regionPicker.close();
  els.changeRegionBtn.hidden = true;

  state.sourceName = 'Shared patch';
  state.isExample = false;
  state.targetSamples = null;
  state.targetSpecBitmap = null;
  state.bestFit = null;
  state.undoStack = [];
  updateUndoButton();

  els.sourceMeta.textContent = 'Shared patch (no target)';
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
  const ok = await copyText(text);
  if (!ok) {
    showNotice('Your browser blocked copying. Select the text and copy it yourself.', 'error');
    return;
  }

  const labelEl = button.querySelector('span');
  if (!labelEl) return;
  if (!button.dataset.origLabel) {
    button.dataset.origLabel = labelEl.textContent;
  }
  labelEl.textContent = doneLabel;
  button.classList.add('btn-copied');
  announce(`${doneLabel} to clipboard.`);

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

els.changeRegionBtn.addEventListener('click', () => {
  if (!state.longSource) return;
  cancelFit();
  stopAnyPlayback();
  els.changeRegionBtn.hidden = true;
  regionPicker.open(state.longSource, state.longSource.selection);
});

els.recordBtn.addEventListener('click', toggleRecording);
els.noticeDismiss.addEventListener('click', clearNotice);

els.stopFitBtn.addEventListener('click', stopFit);

els.improveBtn.addEventListener('click', () => {
  if (!state.targetSamples || state.fitting) return;
  clearNotice();
  const fits = state.bestFit && state.bestFit.patch.length <= detailLayers();
  const budget = fits ? state.nextBudget : INITIAL_BUDGET;
  runFit({ budgetSeconds: budget, keepBest: fits });
});

document.querySelectorAll('input[name="detail"]').forEach((radio) => {
  radio.addEventListener('change', () => {
    updateFitButtons();
  });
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
  copyTextWithFeedback(makeJsSnippet(state.code, getSnippetVary()), els.copyJsBtn);
});

els.snippetVary.addEventListener('input', updateVaryOutput);

els.downloadWavBtn.addEventListener('click', downloadCurrentWav);

els.copyLinkBtn.addEventListener('click', () => {
  if (!state.code) return;
  const link = makeShareUrl(state.code);
  updateUrlHash(state.code);
  copyTextWithFeedback(link, els.copyLinkBtn);
});

els.saveBankForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  if (!state.code) return;
  const saved = soundBank.save({
    name: els.saveBankName.value,
    code: state.code,
  });
  if (saved) {
    els.saveBankName.value = soundBank.suggestName(state.sourceName || 'Sound');
    announce(`Saved ${saved.name} to sound bank.`);
  }
});

els.tweakToggle.addEventListener('click', () => {
  const expanded = els.tweakToggle.getAttribute('aria-expanded') === 'true';
  els.tweakToggle.setAttribute('aria-expanded', String(!expanded));
  els.tweakBody.hidden = expanded;
});

els.undoBtn.addEventListener('click', undoLastEdit);

window.addEventListener('keydown', (ev) => {
  const target = ev.target;
  const tag = target && target.tagName ? target.tagName.toLowerCase() : '';
  const isTyping =
    (tag === 'input' && !['range', 'radio', 'checkbox'].includes(target.type)) ||
    tag === 'textarea' ||
    tag === 'select' ||
    Boolean(target && target.isContentEditable);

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
    else if (regionPicker.isOpen()) cancelRegion();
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
    regionPicker.redraw();
  }, 60);
});

// Boot: share link in URL always wins over bundled example.
updateVaryOutput();
loadSamplesIndex();
if (!loadFromHash()) {
  loadDefaultExample();
}
updateTransportButtons();
updateFitButtons();
updateUndoButton();
