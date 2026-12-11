// frontend/qr-svg.js – Self-contained ISO-18004 QR Code SVG generator (Byte mode, ECC Level L, Versions 1–6)
(() => {
  const VERSIONS = [
    null,
    { version: 1, size: 21, totalCodewords: 26, ecPerBlock: 7, blocks: [19], align: [] },
    { version: 2, size: 25, totalCodewords: 44, ecPerBlock: 10, blocks: [34], align: [6, 18] },
    { version: 3, size: 29, totalCodewords: 70, ecPerBlock: 15, blocks: [55], align: [6, 22] },
    { version: 4, size: 33, totalCodewords: 100, ecPerBlock: 20, blocks: [80], align: [6, 26] },
    { version: 5, size: 37, totalCodewords: 134, ecPerBlock: 26, blocks: [108], align: [6, 30] },
    { version: 6, size: 41, totalCodewords: 172, ecPerBlock: 18, blocks: [68, 68], align: [6, 34] },
  ];

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (() => {
    let x = 1;
    for (let i = 0; i < 255; i += 1) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i += 1) {
      GF_EXP[i] = GF_EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i += 1) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j += 1) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsRemainder(data, ecCount) {
    const gen = rsGenerator(ecCount);
    const work = new Array(data.length + ecCount).fill(0);
    for (let i = 0; i < data.length; i += 1) work[i] = data[i];
    for (let i = 0; i < data.length; i += 1) {
      const coef = work[i];
      if (coef === 0) continue;
      for (let j = 0; j < gen.length; j += 1) {
        work[i + j] ^= gfMul(gen[j], coef);
      }
    }
    return work.slice(data.length);
  }

  function utf8Bytes(str) {
    if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(String(str)));
    if (typeof Buffer !== 'undefined') return Array.from(Buffer.from(String(str), 'utf8'));
    const encoded = unescape(encodeURIComponent(String(str)));
    const out = [];
    for (let i = 0; i < encoded.length; i += 1) out.push(encoded.charCodeAt(i));
    return out;
  }

  function chooseVersion(byteCount) {
    for (let v = 1; v < VERSIONS.length; v += 1) {
      const spec = VERSIONS[v];
      const totalDataBytes = spec.blocks.reduce((a, b) => a + b, 0);
      if (byteCount + 2 <= totalDataBytes) return spec;
    }
    throw new Error('QR payload exceeds supported length.');
  }

  function buildCodewords(bytes, spec) {
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
    };
    const totalData = spec.blocks.reduce((a, b) => a + b, 0);
    pushBits(0b0100, 4); // Byte mode
    pushBits(bytes.length, 8);
    bytes.forEach((b) => pushBits(b, 8));

    const maxBits = totalData * 8;
    const term = Math.min(4, maxBits - bits.length);
    for (let i = 0; i < term; i += 1) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
      data.push(byte);
    }
    let padIdx = 0;
    while (data.length < totalData) {
      data.push(padIdx % 2 === 0 ? 0xec : 0x11);
      padIdx += 1;
    }

    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const len of spec.blocks) {
      const slice = data.slice(offset, offset + len);
      offset += len;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    }

    const interleaved = [];
    const maxDataLen = Math.max(...spec.blocks);
    for (let i = 0; i < maxDataLen; i += 1) {
      for (const blk of dataBlocks) {
        if (i < blk.length) interleaved.push(blk[i]);
      }
    }
    for (let i = 0; i < spec.ecPerBlock; i += 1) {
      for (const ec of ecBlocks) interleaved.push(ec[i]);
    }
    return interleaved;
  }

  function createEmptyMatrix(size) {
    return Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  }

  function placeFinder(grid, reserved, row, col) {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = row + r;
        const cc = col + c;
        if (rr < 0 || rr >= grid.length || cc < 0 || cc >= grid.length) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inOuter && (
          r === 0 || r === 6 || c === 0 || c === 6 ||
          (r >= 2 && r <= 4 && c >= 2 && c <= 4)
        );
        grid[rr][cc] = dark ? 1 : 0;
        reserved[rr][cc] = 1;
      }
    }
  }

  function placeAlignment(grid, reserved, row, col) {
    for (let r = -2; r <= 2; r += 1) {
      for (let c = -2; c <= 2; c += 1) {
        const rr = row + r;
        const cc = col + c;
        const dark = Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0);
        grid[rr][cc] = dark ? 1 : 0;
        reserved[rr][cc] = 1;
      }
    }
  }

  function setupBaseMatrix(spec) {
    const n = spec.size;
    const grid = createEmptyMatrix(n);
    const reserved = Array.from({ length: n }, () => new Uint8Array(n));

    placeFinder(grid, reserved, 0, 0);
    placeFinder(grid, reserved, 0, n - 7);
    placeFinder(grid, reserved, n - 7, 0);

    for (let i = 8; i < n - 8; i += 1) {
      const bit = i % 2 === 0 ? 1 : 0;
      if (!reserved[6][i]) { grid[6][i] = bit; reserved[6][i] = 1; }
      if (!reserved[i][6]) { grid[i][6] = bit; reserved[i][6] = 1; }
    }

    for (const r of spec.align) {
      for (const c of spec.align) {
        if (reserved[r][c]) continue;
        placeAlignment(grid, reserved, r, c);
      }
    }

    grid[4 * spec.version + 9][8] = 1;
    reserved[4 * spec.version + 9][8] = 1;

    // Reserve format info cells
    for (let i = 0; i < 9; i += 1) {
      if (!reserved[8][i]) reserved[8][i] = 1;
      if (!reserved[i][8]) reserved[i][8] = 1;
    }
    for (let i = n - 8; i < n; i += 1) {
      reserved[8][i] = 1;
    }
    for (let i = n - 7; i < n; i += 1) {
      reserved[i][8] = 1;
    }
    return { grid, reserved };
  }

  function placeDataBits(grid, reserved, codewords) {
    const n = grid.length;
    const bits = [];
    for (const cw of codewords) {
      for (let i = 7; i >= 0; i -= 1) bits.push((cw >>> i) & 1);
    }
    let idx = 0;
    let dir = -1;
    for (let col = n - 1; col > 0; col -= 2) {
      if (col === 6) col -= 1;
      for (let rowOffset = 0; rowOffset < n; rowOffset += 1) {
        const row = dir === -1 ? n - 1 - rowOffset : rowOffset;
        for (let dx = 0; dx < 2; dx += 1) {
          const c = col - dx;
          if (reserved[row][c]) continue;
          grid[row][c] = idx < bits.length ? bits[idx] : 0;
          idx += 1;
        }
      }
      dir = -dir;
    }
  }

  function formatBits(maskId) {
    // ECC level L = 01
    const data = (0b01 << 3) | maskId;
    let rem = data << 10;
    const gen = 0x537;
    for (let bit = 14; bit >= 10; bit -= 1) {
      if ((rem >>> bit) & 1) rem ^= gen << (bit - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function applyMaskAndFormat(baseGrid, reserved, maskId) {
    const n = baseGrid.length;
    const grid = baseGrid.map((row) => Int8Array.from(row));
    const maskFn = [
      (r, c) => (r + c) % 2 === 0,
      (r) => r % 2 === 0,
      (_, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
    ][maskId];

    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (!reserved[r][c] && maskFn(r, c)) {
          grid[r][c] ^= 1;
        }
      }
    }

    const fmt = formatBits(maskId);
    const topLeftCoords = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    for (let i = 0; i < 15; i += 1) {
      const bit = (fmt >>> (14 - i)) & 1;
      const [r1, c1] = topLeftCoords[i];
      grid[r1][c1] = bit;
      if (i < 7) {
        grid[n - 1 - i][8] = bit;
      } else {
        grid[8][n - 15 + i] = bit;
      }
    }
    return grid;
  }

  function penaltyScore(grid) {
    const n = grid.length;
    let score = 0;
    for (let r = 0; r < n; r += 1) {
      let runLen = 1;
      for (let c = 1; c < n; c += 1) {
        if (grid[r][c] === grid[r][c - 1]) runLen += 1;
        else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
    for (let c = 0; c < n; c += 1) {
      let runLen = 1;
      for (let r = 1; r < n; r += 1) {
        if (grid[r][c] === grid[r - 1][c]) runLen += 1;
        else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
    for (let r = 0; r < n - 1; r += 1) {
      for (let c = 0; c < n - 1; c += 1) {
        const v = grid[r][c];
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
      }
    }
    let dark = 0;
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) if (grid[r][c]) dark += 1;
    }
    const pct = (dark * 100) / (n * n);
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return score;
  }

  function encodeMatrix(text) {
    const bytes = utf8Bytes(text);
    const spec = chooseVersion(bytes.length);
    const codewords = buildCodewords(bytes, spec);
    const { grid, reserved } = setupBaseMatrix(spec);
    placeDataBits(grid, reserved, codewords);

    let bestGrid = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask += 1) {
      const candidate = applyMaskAndFormat(grid, reserved, mask);
      const score = penaltyScore(candidate);
      if (score < bestScore) {
        bestScore = score;
        bestGrid = candidate;
      }
    }
    return bestGrid;
  }

  function generateSvg(text, size = 220) {
    const matrix = encodeMatrix(text);
    const n = matrix.length;
    const quiet = 4;
    const total = n + quiet * 2;
    const rects = [];
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (matrix[r][c]) {
          rects.push(`<rect x="${c + quiet}" y="${r + quiet}" width="1" height="1"/>`);
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${total} ${total}" role="img" aria-label="Classroom QR code"><rect width="${total}" height="${total}" fill="#ffffff"/><g fill="#111827">${rects.join('')}</g></svg>`;
  }

  if (typeof window !== 'undefined') {
    window.CampusQr = { encodeMatrix, generateSvg };
  }
  if (typeof globalThis !== 'undefined') {
    globalThis.__CampusQrTest = { encodeMatrix, generateSvg };
  }
})();
