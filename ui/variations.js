import { render } from '../src/synth.js';
import { quantize } from '../src/codec.js';
import { mutate } from '../src/mutate.js';
import { drawMiniPreview } from './scope.js';

const VARIATION_COUNT = 8;

export function createVariationsDeck({ gridEl, amountInput, amountOut, rerollBtn, onPlay, onUse }) {
  let basePatch = null;
  let amount = Number(amountInput.value) || 0.25;
  let seedBatch = 1;
  let items = [];
  let playingIndex = -1;
  let amountTimer = 0;

  function setPlayingIndex(idx) {
    playingIndex = idx;
    const cards = gridEl.querySelectorAll('.var-card');
    cards.forEach((card, i) => {
      const active = i === playingIndex;
      card.classList.toggle('is-playing', active);
      const audition = card.querySelector('.var-audition');
      if (audition) {
        audition.setAttribute('aria-pressed', String(active));
        const hint = audition.querySelector('.var-play-hint');
        if (hint) hint.textContent = active ? 'Playing' : 'Play';
      }
    });
  }

  function buildCards() {
    gridEl.replaceChildren();
    items.forEach((item, i) => {
      const card = document.createElement('div');
      card.className = 'var-card';

      const audition = document.createElement('button');
      audition.type = 'button';
      audition.className = 'var-audition';
      audition.setAttribute('aria-pressed', 'false');

      const top = document.createElement('div');
      top.className = 'var-top';

      const num = document.createElement('span');
      num.textContent = String(i + 1).padStart(2, '0');

      const playHint = document.createElement('span');
      playHint.className = 'var-play-hint';
      playHint.textContent = 'Play';

      top.append(num, playHint);

      const canvas = document.createElement('canvas');
      canvas.className = 'var-canvas';
      canvas.setAttribute('aria-hidden', 'true');

      audition.append(top, canvas);
      audition.addEventListener('click', () => {
        onPlay(item, i);
      });

      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'var-use-btn';
      useBtn.textContent = 'Use this one';
      useBtn.setAttribute('aria-label', `Use this one: variation ${i + 1}`);
      useBtn.addEventListener('click', () => {
        onUse(item.patch);
      });

      card.append(audition, useBtn);
      gridEl.append(card);
      item.canvas = canvas;
    });

    requestAnimationFrame(() => {
      items.forEach((item) => {
        if (item.canvas) drawMiniPreview(item.canvas, item.samples);
      });
    });
  }

  function generate() {
    if (!basePatch || !basePatch.length) {
      items = [];
      gridEl.replaceChildren();
      return;
    }
    const nextItems = [];
    for (let i = 0; i < VARIATION_COUNT; i++) {
      const seed = seedBatch * 101 + i * 13 + 7;
      const mutated = quantize(mutate(basePatch, amount, seed));
      const samples = render(mutated);
      nextItems.push({ patch: mutated, samples, canvas: null });
    }
    items = nextItems;
    playingIndex = -1;
    buildCards();
  }

  function redrawPreviews() {
    items.forEach((item) => {
      if (item.canvas) drawMiniPreview(item.canvas, item.samples);
    });
  }

  amountInput.addEventListener('input', () => {
    amount = Number(amountInput.value);
    amountOut.textContent = `${Math.round(amount * 100)}%`;
    clearTimeout(amountTimer);
    amountTimer = setTimeout(() => {
      generate();
    }, 45);
  });

  rerollBtn.addEventListener('click', () => {
    seedBatch++;
    generate();
  });

  return {
    setPatch(patch) {
      basePatch = patch;
      generate();
    },
    setPlayingIndex,
    redrawPreviews,
  };
}
