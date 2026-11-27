// diff-speed-01: a faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns make.fun's own patch of { old, new } as one JSON string:
//   makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I
//   then one "@ os ol ns nl" line per hunk and one "=/- /+" line per covered line.
// The edit script is the one makefun-diff 1.0.0 picks: common prefix, then common
// suffix, then Myers's greedy search over what is left, deletion preferred on a
// tie, no edge pruning, every equal run followed to its end.
//
// Speed comes from doing the search over small integer line ids instead of
// strings (lines are hashed once, up front), from typed arrays instead of the
// linked path objects the reference builds per diagonal, and from keeping the
// search's furthest-reach table as flat Int32Array rows so the exact script can
// be rebuilt afterwards by walking the same choices backwards.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** No path on a diagonal yet (a furthest reach is never below -1). */
const NONE = -2;

/** A text's lines: cut after every "\n", the only separator; a last line with no "\n" is a line too. */
function splitLines(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(last + (parts[last] !== '' ? 1 : 0));
  for (let i = 0; i < last; i++) lines[i] = parts[i] + '\n';
  if (parts[last] !== '') lines[last] = parts[last];
  return lines;
}

/** The ids of lines, shared across both texts so equal lines share an id. */
function idsOf(lines, table) {
  const ids = new Int32Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    let id = table.get(lines[i]);
    if (id === undefined) {
      id = table.size;
      table.set(lines[i], id);
    }
    ids[i] = id;
  }
  return ids;
}

/**
 * A cheap upper bound on the edit distance of the two id slices: the cost of a
 * greedy left-to-right alignment. The scan only ever matches equal lines, deletes
 * a line of the first slice or inserts a line of the second, so its cost is the
 * cost of a real edit script and never below the true distance. A candidate
 * re-alignment is accepted only when the lines after it match too, so one
 * repeated line cannot throw the scan off on its own.
 */
function greedyUpperBound(a, b) {
  const N = a.length;
  const M = b.length;
  const W = 96;
  const CONF = 2;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < N && j < M) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    let bestT = -1;
    let bestRun = -1;
    const limB = Math.min(M, j + W);
    for (let q = j + 1; q < limB; q++) {
      if (b[q] === a[i]) {
        let r = 0;
        const cap = Math.min(CONF + 1, N - i, M - q);
        while (r < cap && a[i + r] === b[q + r]) r++;
        if (r >= CONF + 1 && r > bestRun) {
          bestRun = r;
          bestT = q;
        }
      }
    }
    let bestS = -1;
    let bestRun2 = -1;
    const limA = Math.min(N, i + W);
    for (let q = i + 1; q < limA; q++) {
      if (a[q] === b[j]) {
        let r = 0;
        const cap = Math.min(CONF + 1, N - q, M - j);
        while (r < cap && a[q + r] === b[j + r]) r++;
        if (r >= CONF + 1 && r > bestRun2) {
          bestRun2 = r;
          bestS = q;
        }
      }
    }
    if (bestT !== -1 && (bestS === -1 || bestT - j <= bestS - i)) {
      edits += bestT - j;
      j = bestT;
    } else if (bestS !== -1) {
      edits += bestS - i;
      i = bestS;
    } else {
      edits += 1;
      j++;
    }
  }
  return edits + (N - i) + (M - j);
}

/**
 * The edit script of the middle slices as [{ kind, count }] in order.
 * a and b are the line-id arrays, the slices [a0, a1) and [b0, b1).
 * The search keeps, for every depth d, the furthest old-line index reached on
 * each diagonal k (rows[d][k + d + 2]); the script is rebuilt by walking those
 * rows backwards and re-applying the same deletion-on-tie choice at every step.
 *
 * A diagonal k at depth d can only sit on a shortest script when d + |K - k|
 * stays within the greedy upper bound U of the distance (K = N - M is the
 * diagonal the ends sit on, and every edit moves the diagonal by at most one),
 * so the search only walks the diagonals inside that band. A point of the
 * reference's own script always satisfies the bound, so the band never cuts
 * it; if the bound ever failed, the search is repeated with no band at all.
 */
function myersRuns(a, b, a0, a1, b0, b1) {
  const N = a1 - a0;
  const M = b1 - b0;
  const as = a.subarray(a0, a1);
  const bs = b.subarray(b0, b1);

  // Depth 0: the snake from (-1, -1) along diagonal 0.
  let x = -1;
  let y = -1;
  while (x + 1 < N && y + 1 < M && as[x + 1] === bs[y + 1]) {
    x++;
    y++;
  }
  if (x + 1 >= N && y + 1 >= M) {
    return x + 1 > 0 ? [{ kind: KEEP, count: x + 1 }] : [];
  }

  const U = greedyUpperBound(as, bs);
  const K = N - M;
  const x0 = x;
  const runs = search(U) ?? search(Infinity);
  if (runs === null) throw new Error('diff-speed: the search ended without reaching both ends');
  return runs;

  /** One search, banded by U (Infinity: every diagonal). The runs, or null when no path reached both ends. */
  function search(U) {
    // Rows are padded by two NONE slots on each side, diagonal k of depth d at
    // index k + d + 2, so a step's two parents sit at i - 2 and i, no range
    // check needed: out-of-band slots stay NONE from the fill.
    const rows = [new Int32Array(5).fill(NONE)];
    rows[0][2] = x0;
    const maxEdit = N + M;
    let D = -1;
    let Kf = 0;
    for (let d = 1; d <= maxEdit; d++) {
      const row = new Int32Array(2 * d + 5).fill(NONE);
      const prev = rows[d - 1];
      const rem = U - d;
      let klo = K - rem;
      if (klo < -d) klo = -d;
      let khi = K + rem;
      if (khi > d) khi = d;
      let k = klo;
      if (((k - d) & 1) !== 0) k++;
      let done = false;
      for (; k <= khi; k += 2) {
        const i = k + d + 2;
        // The deletion's parent is the (d-1) path on diagonal k-1, the insertion's
        // the (d-1) path on diagonal k+1; in the previous row those sit at i-2 and i.
        const delP = prev[i - 2];
        const insP = prev[i];
        const canDel = delP !== NONE && delP + 1 < N;
        const canIns = insP !== NONE && insP - k < M;
        if (!canDel && !canIns) continue;
        const byDel = canDel ? delP + 1 : -2;
        const byIns = canIns ? insP : -2;
        let xx;
        if (byDel >= byIns) xx = delP + 1;
        else xx = insP;
        let yy = xx - k;
        while (xx + 1 < N && yy + 1 < M && as[xx + 1] === bs[yy + 1]) {
          xx++;
          yy++;
        }
        row[i] = xx;
        if (xx + 1 >= N && yy + 1 >= M) {
          D = d;
          Kf = k;
          done = true;
          break;
        }
      }
      rows.push(row);
      if (done) break;
    }
    if (D < 0) return null;

    // Walk the same choices backwards: each step contributes one edit and the
    // snake that followed it; the depth-0 snake closes the walk.
    const rev = [];
    let d = D;
    let k = Kf;
    let bx = rows[D][Kf + D + 2];
    while (d > 0) {
      const prev = rows[d - 1];
      const i = k + d + 2;
      const delP = prev[i - 2];
      const insP = prev[i];
      const canDel = delP !== NONE && delP + 1 < N;
      const canIns = insP !== NONE && insP - k < M;
      const byDel = canDel ? delP + 1 : -2;
      const byIns = canIns ? insP : -2;
      let afterEdit;
      let parentK;
      let parentX;
      let kind;
      if (byDel >= byIns) {
        afterEdit = delP + 1;
        parentK = k - 1;
        parentX = delP;
        kind = DELETE;
      } else {
        afterEdit = insP;
        parentK = k + 1;
        parentX = insP;
        kind = INSERT;
      }
      const snake = bx - afterEdit;
      if (snake > 0) rev.push({ kind: KEEP, count: snake });
      rev.push({ kind, count: 1 });
      d--;
      k = parentK;
      bx = parentX;
    }
    if (bx + 1 > 0) rev.push({ kind: KEEP, count: bx + 1 });
    rev.reverse();

    const runs = [];
    for (const r of rev) {
      const last = runs[runs.length - 1];
      if (last !== undefined && last.kind === r.kind) last.count += r.count;
      else runs.push({ kind: r.kind, count: r.count });
    }
    return runs;
  }
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff-speed: the input is { old, new }, two strings');
  }
  const aLines = splitLines(input.old);
  const bLines = splitLines(input.new);
  const n = aLines.length;
  const m = bLines.length;

  const table = new Map();
  const a = idsOf(aLines, table);
  const b = idsOf(bLines, table);

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of myersRuns(a, b, prefix, n - suffix, prefix, m - suffix)) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * 3 kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aLines[at]));
  }
  return out.join('');
}
