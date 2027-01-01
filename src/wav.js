export function encodeWav(samples, sampleRate) {
  if (!Number.isInteger(sampleRate) || sampleRate <= 0 || sampleRate > 0x7fffffff)
    throw new Error('Invalid WAV sample rate.');
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const tag = (at, s) => bytes.set([...s].map(c => c.charCodeAt(0)), at);
  const word = (at, x) => view.setUint16(at, x, true);
  const size = (at, x) => view.setUint32(at, x, true);
  tag(0, 'RIFF');
  size(4, bytes.length - 8);
  tag(8, 'WAVEfmt ');
  size(16, 16);
  word(20, 1);
  word(22, 1);
  size(24, sampleRate);
  size(28, sampleRate * 2);
  word(32, 2);
  word(34, 16);
  tag(36, 'data');
  size(40, bytes.length - 44);
  for (let i = 0; i < samples.length; i++)
    word(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768))));
  return bytes;
}

export function decodeWav(bytes) {
  const b = ArrayBuffer.isView(bytes)
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : new Uint8Array();
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  const tag = p => String.fromCharCode(...b.subarray(p, p + 4));
  const word = p => v.getUint16(p, true);
  const size = p => v.getUint32(p, true);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a RIFF WAV file.');
  let format, channels, sampleRate, stride, bits, start, length;
  // Programs that stream a WAV cannot know its size in advance and may leave it at 0.
  const end = size(4) ? Math.min(b.length, 8 + size(4)) : b.length;
  for (let p = 12; p + 8 <= end;) {
    const id = tag(p), n = size(p + 4) || (id === 'data' && !size(4) ? end - p - 8 : 0);
    p += 8;
    if (id === 'fmt ') {
      if (n < 16 || p + n > end) throw new Error('Incomplete WAV format.');
      format = word(p);
      channels = word(p + 2);
      sampleRate = size(p + 4);
      stride = word(p + 12);
      bits = word(p + 14);
      if (format === 0xfffe) {
        const suffix = [0,0,16,0,128,0,0,170,0,56,155,113];
        if (n < 40 || word(p + 16) < 22 || suffix.some((x,i) => b[p+28+i] !== x))
          throw new Error('Invalid extended WAV format.');
        format = size(p + 24);
      }
    } else if (id === 'data' && start === undefined) {
      start = p;
      length = Math.min(n, end - p);
    }
    p += n + (n & 1);
  }
  if (!channels || !sampleRate || !stride || stride !== channels * bits / 8)
    throw new Error('Missing or invalid WAV format.');
  if (start === undefined) throw new Error('Missing WAV data.');
  const read = format === 3 && bits === 32 ? p => v.getFloat32(p, true)
    : format === 3 && bits === 64 ? p => v.getFloat64(p, true)
    : format === 1 && ({
      8: p => (b[p] - 128) / 128,
      16: p => v.getInt16(p, true) / 32768,
      24: p => (v.getInt16(p + 1, true) * 256 + b[p]) / 8388608,
      32: p => v.getInt32(p, true) / 2147483648,
    })[bits];
  if (!read) throw new Error('Unsupported WAV encoding or bit depth.');
  const samples = new Float32Array(Math.floor(length / stride));
  let p = start;
  for (let i = 0; i < samples.length; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++, p += bits / 8) {
      const x = read(p);
      if (Number.isFinite(x)) sum += x;
    }
    samples[i] = sum / channels;
  }
  return { samples, sampleRate };
}
