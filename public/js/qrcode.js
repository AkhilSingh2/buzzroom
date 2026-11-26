/* Compact QR Code encoder — byte mode, ECC Level L, versions 1–10.
   Offline-safe; no CDN. Sufficient for LAN join URLs. */
(function (global) {
  'use strict';

  // Capacity (bytes) for versions 1-10, ECC L
  const CAP_L = [0, 17, 32, 53, 78, 106, 134, 154, 192, 230, 271];
  // ECC codewords per block, versions 1-10 L (single block group for these)
  const ECC_L = [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18];
  // Number of blocks for L versions 1-10
  const BLOCKS_L = [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4];

  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();

  function gfMul(a, b) {
    if (!a || !b) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGenerator(ecLen) {
    let poly = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecLen) {
    const gen = rsGenerator(ecLen);
    const msg = data.concat(new Array(ecLen).fill(0));
    for (let i = 0; i < data.length; i++) {
      const coef = msg[i];
      if (!coef) continue;
      for (let j = 0; j < gen.length; j++) {
        msg[i + j] ^= gfMul(gen[j], coef);
      }
    }
    return msg.slice(data.length);
  }

  function bitBuffer() {
    const bytes = [];
    let bitLen = 0;
    return {
      put(val, len) {
        for (let i = len - 1; i >= 0; i--) {
          const bit = (val >>> i) & 1;
          const bi = bitLen >> 3;
          if (bytes.length <= bi) bytes.push(0);
          if (bit) bytes[bi] |= 0x80 >> (bitLen & 7);
          bitLen++;
        }
      },
      bytes() {
        return bytes;
      },
      length() {
        return bitLen;
      }
    };
  }

  function chooseVersion(dataLen) {
    for (let v = 1; v <= 10; v++) {
      if (CAP_L[v] >= dataLen) return v;
    }
    throw new Error('Data too long for QR versions 1–10');
  }

  function totalDataCodewords(version) {
    const size = version * 4 + 17;
    // Approximate from capacity: CAP is data bytes; total data cw = CAP + some? 
    // Better: compute from known tables
    const TOTAL_CW = [
      0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346
    ];
    return TOTAL_CW[version] - ECC_L[version] * BLOCKS_L[version];
  }

  function encodeData(str, version) {
    const utf8 = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c < 0x80) utf8.push(c);
      else if (c < 0x800) {
        utf8.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else {
        utf8.push(
          0xe0 | (c >> 12),
          0x80 | ((c >> 6) & 0x3f),
          0x80 | (c & 0x3f)
        );
      }
    }

    const bb = bitBuffer();
    bb.put(0b0100, 4); // byte mode
    const ccBits = version < 10 ? 8 : 16;
    bb.put(utf8.length, ccBits);
    for (const b of utf8) bb.put(b, 8);

    // terminator
    const capacityBits = totalDataCodewords(version) * 8;
    const term = Math.min(4, capacityBits - bb.length());
    if (term > 0) bb.put(0, term);
    // pad to byte
    while (bb.length() % 8 !== 0) bb.put(0, 1);
    // pad bytes
    const padBytes = [0xec, 0x11];
    let pi = 0;
    const dataBytes = bb.bytes();
    while (dataBytes.length < totalDataCodewords(version)) {
      dataBytes.push(padBytes[pi % 2]);
      pi++;
    }
    return dataBytes;
  }

  function interleave(version, data) {
    const nBlocks = BLOCKS_L[version];
    const ecPerBlock = ECC_L[version];
    const totalCW = [0, 26, 44, 70, 100, 134, 172, 196, 242, 292, 346][version];
    const dataCW = totalCW - ecPerBlock * nBlocks;
    const shortBlocks = nBlocks - (dataCW % nBlocks);
    const shortLen = Math.floor(dataCW / nBlocks);
    const blocks = [];
    let offset = 0;
    for (let i = 0; i < nBlocks; i++) {
      const len = shortLen + (i < shortBlocks ? 0 : 1);
      const blockData = data.slice(offset, offset + len);
      offset += len;
      const ecc = rsEncode(blockData, ecPerBlock);
      blocks.push({ data: blockData, ecc });
    }
    const out = [];
    const maxData = Math.max(...blocks.map((b) => b.data.length));
    for (let i = 0; i < maxData; i++) {
      for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (const b of blocks) out.push(b.ecc[i]);
    }
    return out;
  }

  function moduleSize(version) {
    return version * 4 + 17;
  }

  function makeMatrix(version) {
    const n = moduleSize(version);
    const m = Array.from({ length: n }, () => new Array(n).fill(null));

    function fillFinder(x, y) {
      for (let dy = -1; dy <= 7; dy++) {
        for (let dx = -1; dx <= 7; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= n || yy >= n) continue;
          const on =
            (dx >= 0 && dx <= 6 && (dy === 0 || dy === 6)) ||
            (dy >= 0 && dy <= 6 && (dx === 0 || dx === 6)) ||
            (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4);
          if (dx >= -1 && dx <= 7 && dy >= -1 && dy <= 7) {
            if (dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6) m[yy][xx] = on;
            else m[yy][xx] = false; // separator
          }
        }
      }
    }

    fillFinder(0, 0);
    fillFinder(n - 7, 0);
    fillFinder(0, n - 7);

    // timing
    for (let i = 8; i < n - 8; i++) {
      if (m[6][i] === null) m[6][i] = i % 2 === 0;
      if (m[i][6] === null) m[i][6] = i % 2 === 0;
    }

    // alignment patterns for v>=2
    if (version >= 2) {
      const positions = alignmentPositions(version);
      for (const y of positions) {
        for (const x of positions) {
          if (m[y][x] !== null) continue;
          for (let dy = -2; dy <= 2; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
              const on =
                Math.abs(dx) === 2 ||
                Math.abs(dy) === 2 ||
                (dx === 0 && dy === 0);
              m[y + dy][x + dx] = on;
            }
          }
        }
      }
    }

    // dark module
    m[n - 8][8] = true;

    // reserve format info
    for (let i = 0; i < 9; i++) {
      if (m[8][i] === null) m[8][i] = false;
      if (m[i][8] === null) m[i][8] = false;
    }
    for (let i = 0; i < 8; i++) {
      if (m[8][n - 1 - i] === null) m[8][n - 1 - i] = false;
      if (m[n - 1 - i][8] === null) m[n - 1 - i][8] = false;
    }

    return m;
  }

  function alignmentPositions(version) {
    // Simplified table for versions 2-10
    const table = {
      2: [6, 18],
      3: [6, 22],
      4: [6, 26],
      5: [6, 30],
      6: [6, 34],
      7: [6, 22, 38],
      8: [6, 24, 42],
      9: [6, 26, 46],
      10: [6, 28, 50]
    };
    return table[version] || [6];
  }

  function maskFn(id) {
    return [
      (r, c) => (r + c) % 2 === 0,
      (r, c) => r % 2 === 0,
      (r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    ][id];
  }

  function placeData(matrix, codewords, maskId) {
    const n = matrix.length;
    const bits = [];
    for (const b of codewords) {
      for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
    }
    let bi = 0;
    const mask = maskFn(maskId);
    let upward = true;
    for (let col = n - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < n; i++) {
        const row = upward ? n - 1 - i : i;
        for (let dc = 0; dc < 2; dc++) {
          const c = col - dc;
          if (matrix[row][c] !== null) continue;
          let bit = bi < bits.length ? bits[bi++] : 0;
          if (mask(row, c)) bit ^= 1;
          matrix[row][c] = !!bit;
        }
      }
      upward = !upward;
    }
  }

  // Format info for ECC L (01) + mask 0-7
  const FORMAT_INFO = [
    0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976
  ];

  function drawFormat(matrix, maskId) {
    const n = matrix.length;
    const bits = FORMAT_INFO[maskId];
    const seq = [];
    for (let i = 14; i >= 0; i--) seq.push((bits >> i) & 1);

    // horizontal around finder
    const positions1 = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
    ];
    for (let i = 0; i < 15; i++) {
      const [r, c] = positions1[i];
      matrix[r][c] = !!seq[i];
    }
    // other copy
    const positions2 = [];
    for (let i = 0; i < 8; i++) positions2.push([n - 1 - i, 8]);
    for (let i = 0; i < 7; i++) positions2.push([8, n - 7 + i]);
    // Actually standard order for second copy:
    // vertical: n-1..n-7 on col 8, then horizontal row 8 on n-8..n-1
    let idx = 0;
    for (let r = n - 1; r >= n - 7; r--) matrix[r][8] = !!seq[idx++];
    for (let c = n - 8; c < n; c++) matrix[8][c] = !!seq[idx++];
  }

  function penalty(matrix) {
    const n = matrix.length;
    let score = 0;
    // adjacent modules in row/col
    for (let r = 0; r < n; r++) {
      let run = 1;
      for (let c = 1; c < n; c++) {
        if (matrix[r][c] === matrix[r][c - 1]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
    }
    for (let c = 0; c < n; c++) {
      let run = 1;
      for (let r = 1; r < n; r++) {
        if (matrix[r][c] === matrix[r - 1][c]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
    }
    // 2x2 blocks
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const v = matrix[r][c];
        if (
          v === matrix[r][c + 1] &&
          v === matrix[r + 1][c] &&
          v === matrix[r + 1][c + 1]
        )
          score += 3;
      }
    }
    // dark ratio
    let dark = 0;
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) if (matrix[r][c]) dark++;
    const pct = (dark * 100) / (n * n);
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return score;
  }

  function encode(text) {
    const utf8Len = unescape(encodeURIComponent(text)).length;
    const version = chooseVersion(utf8Len);
    const data = encodeData(text, version);
    const codewords = interleave(version, data);

    let best = null;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const matrix = makeMatrix(version);
      placeData(matrix, codewords, mask);
      drawFormat(matrix, mask);
      const score = penalty(matrix);
      if (score < bestScore) {
        bestScore = score;
        best = matrix;
      }
    }
    return best;
  }

  function drawToCanvas(canvas, text, opts) {
    opts = opts || {};
    const matrix = encode(text);
    const n = matrix.length;
    const margin = opts.margin == null ? 2 : opts.margin;
    const size = opts.size || canvas.width || 128;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = opts.background || '#ffffff';
    ctx.fillRect(0, 0, size, size);
    const cell = size / (n + margin * 2);
    ctx.fillStyle = opts.color || '#000000';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (matrix[r][c]) {
          ctx.fillRect(
            (c + margin) * cell,
            (r + margin) * cell,
            cell + 0.5,
            cell + 0.5
          );
        }
      }
    }
    return matrix;
  }

  global.BuzzQR = { encode, drawToCanvas };
})(window);
