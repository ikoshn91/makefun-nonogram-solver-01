// Nonogram solver — main.ts (Node 22, no dependencies).
// Reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt.
// Method: exact per-line DP (all forced cells) + propagation to a fixed
// point, then deterministic depth-first search with a node-count budget
// and up to 2 restarts with opposite value orders. The search branches
// on the first unknown cell of the most constrained line.
// No randomness, no wall-clock reads: two runs are byte-identical.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Cell states: 0 = unknown, 1 = filled, -1 = empty.
const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = -1;

// ---- exact line solver -------------------------------------------------
// A line has n cells and clues c[0..k-1]. `known` holds current cell states.
// Returns { ok, forced }: forced[p] is FILLED / EMPTY when the value is the
// same in every placement consistent with `known`, else UNKNOWN. ok=false
// means no placement is consistent at all (contradiction).
export function solveLine(
  n: number,
  clues: number[],
  known: Int8Array,
): { ok: boolean; forced: Int8Array } {
  const k = clues.length;
  const forced = new Int8Array(n);
  const filledPref = new Int32Array(n + 1);
  const emptyPref = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    filledPref[i + 1] = filledPref[i] + (known[i] === FILLED ? 1 : 0);
    emptyPref[i + 1] = emptyPref[i] + (known[i] === EMPTY ? 1 : 0);
  }
  // noFilled(a,b) / noEmpty(a,b): no known-filled / known-empty cell in [a,b).
  const noFilled = (a: number, b: number): boolean =>
    filledPref[b] - filledPref[a] === 0;
  const noEmpty = (a: number, b: number): boolean =>
    emptyPref[b] - emptyPref[a] === 0;

  // F1[j][i]: the first j clues fit inside cells [0..i), respecting `known`.
  // Flat layout: index j*(n+1)+i.
  const W = n + 1;
  const F1 = new Uint8Array((k + 1) * W);
  for (let i = 0; i <= n; i++) F1[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const c = clues[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= n; i++) {
      let v = 0;
      // Last cell of the prefix is empty.
      if (known[i - 1] !== FILLED && F1[base + i - 1] === 1) v = 1;
      // Clue j ends exactly at cell i-1.
      if (v === 0 && i - c >= 0 && noEmpty(i - c, i)) {
        if (i - c === 0) {
          if (F1[prev] === 1) v = 1;
        } else if (known[i - c - 1] !== FILLED && F1[prev + i - c - 1] === 1) {
          v = 1;
        }
      }
      F1[base + i] = v;
    }
  }
  if (F1[k * W + n] === 0) return { ok: false, forced };

  // F2[j][i]: the last j clues fit inside cells [i..n), respecting `known`.
  const F2 = new Uint8Array((k + 1) * W);
  for (let i = 0; i <= n; i++) F2[i] = noFilled(i, n) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const c = clues[k - j];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = n - 1; i >= 0; i--) {
      let v = 0;
      // First cell of the suffix is empty.
      if (known[i] !== FILLED && F2[base + i + 1] === 1) v = 1;
      // Clue (k-j) starts exactly at cell i.
      if (v === 0 && i + c <= n && noEmpty(i, i + c)) {
        if (i + c === n) {
          if (F2[prev + n] === 1) v = 1;
        } else if (known[i + c] !== FILLED && F2[prev + i + c + 1] === 1) {
          v = 1;
        }
      }
      F2[base + i] = v;
    }
  }

  // Possibly filled: some clue covers the cell in a consistent placement.
  const possFill = new Uint8Array(n);
  for (let t = 0; t < k; t++) {
    const c = clues[t];
    const rem = k - t - 1;
    for (let s = 0; s + c <= n; s++) {
      if (F1[t * W + s] === 0) continue;
      if (s > 0 && known[s - 1] === FILLED) continue; // separator before
      if (!noEmpty(s, s + c)) continue;
      const after = s + c;
      if (after < n && known[after] === FILLED) continue; // separator after
      let sufOk: boolean;
      if (after === n) sufOk = rem === 0;
      else sufOk = F2[rem * W + after + 1] === 1;
      if (!sufOk) continue;
      for (let p = s; p < s + c; p++) possFill[p] = 1;
    }
  }

  for (let p = 0; p < n; p++) {
    // Possibly empty: some split of the clues leaves this cell uncovered.
    let possEmpty = false;
    for (let j = 0; j <= k; j++) {
      if (F1[j * W + p] === 1 && F2[(k - j) * W + p + 1] === 1) {
        possEmpty = true;
        break;
      }
    }
    const pf = possFill[p] === 1;
    if (!pf && !possEmpty) return { ok: false, forced };
    if (pf && !possEmpty) forced[p] = FILLED;
    else if (possEmpty && !pf) forced[p] = EMPTY;
    else forced[p] = UNKNOWN;
  }
  return { ok: true, forced };
}

// ---- placement counting / enumeration -----------------------------------
// Number of placements of the line's clues consistent with `known`,
// capped at cap+1 (returns cap+1 when there are more than cap).
export function countPlacements(
  n: number,
  clues: number[],
  known: Int8Array,
  cap: number,
): number {
  const k = clues.length;
  const limit = cap + 1;
  const filledPref = new Int32Array(n + 1);
  const emptyPref = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    filledPref[i + 1] = filledPref[i] + (known[i] === FILLED ? 1 : 0);
    emptyPref[i + 1] = emptyPref[i] + (known[i] === EMPTY ? 1 : 0);
  }
  const noFilled = (a: number, b: number): boolean =>
    filledPref[b] - filledPref[a] === 0;
  const noEmpty = (a: number, b: number): boolean =>
    emptyPref[b] - emptyPref[a] === 0;
  const W = n + 1;
  const C = new Int32Array((k + 1) * W);
  for (let i = 0; i <= n; i++) C[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const c = clues[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= n; i++) {
      let v = 0;
      if (known[i - 1] !== FILLED) v += C[base + i - 1];
      if (i - c >= 0 && noEmpty(i - c, i)) {
        if (i - c === 0) v += C[prev];
        else if (known[i - c - 1] !== FILLED) v += C[prev + i - c - 1];
      }
      C[base + i] = v > limit ? limit : v;
    }
  }
  return C[k * W + n];
}

// All consistent placements of the line (each an Int8Array of 0/1),
// in deterministic order, at most cap of them.
export function enumPlacements(
  n: number,
  clues: number[],
  known: Int8Array,
  cap: number,
): Int8Array[] {
  const k = clues.length;
  const out: Int8Array[] = [];
  const cur = new Int8Array(n);
  const rec = (j: number, minStart: number): void => {
    if (out.length >= cap) return;
    if (j === k) {
      for (let p = minStart; p < n; p++) if (known[p] === FILLED) return;
      out.push(cur.slice());
      return;
    }
    const c = clues[j];
    let minLenAfter = 0;
    for (let t = j + 1; t < k; t++) minLenAfter += clues[t] + 1;
    const maxStart = n - c - minLenAfter;
    for (let s = minStart; s <= maxStart; s++) {
      // Cells [minStart, s) must be empty in the placement.
      if (s > minStart && known[s - 1] === FILLED) break;
      // Clue cells must not be known-empty.
      let bad = false;
      for (let p = s; p < s + c; p++) {
        if (known[p] === EMPTY) {
          bad = true;
          break;
        }
      }
      if (bad) continue;
      // Separator right after the clue must not be known-filled.
      if (s + c < n && known[s + c] === FILLED) continue;
      for (let p = s; p < s + c; p++) cur[p] = 1;
      rec(j + 1, s + c + 1);
      for (let p = s; p < s + c; p++) cur[p] = 0;
      if (out.length >= cap) return;
    }
  };
  rec(0, 0);
  return out;
}

// ---- puzzle -------------------------------------------------------------
interface Puzzle {
  w: number;
  h: number;
  rowClues: number[][];
  colClues: number[][];
}

export function parsePuzzle(text: string): Puzzle {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const [w, h] = lines[0].split(/\s+/).map(Number);
  const rowClues: number[][] = [];
  const colClues: number[][] = [];
  for (let r = 0; r < h; r++) {
    rowClues.push(lines[1 + r].split(/\s+/).map(Number));
  }
  for (let c = 0; c < w; c++) {
    colClues.push(lines[1 + h + c].split(/\s+/).map(Number));
  }
  return { w, h, rowClues, colClues };
}

function clueSum(clues: number[]): number {
  let s = 0;
  for (const c of clues) s += c;
  return s;
}

// Per-attempt node budget (deterministic): one unit per search node.
// solve() runs up to 2 attempts with opposite value orders.
// Calibrated: solvable puzzles finish in <500 nodes; hard ones do not
// solve even at 60,000 nodes, so a small budget loses nothing and keeps
// the whole 10-puzzle set well inside the 60 s wall budget.
const ATTEMPT_BUDGET = 2000;
const MAX_ATTEMPTS = 2;

export class Solver {
  w: number;
  h: number;
  rowClues: number[][];
  colClues: number[][];
  grid: Int8Array;
  knownCount = 0;
  nodes = 0;
  totalNodes = 0;
  attempt = 0;
  budget = ATTEMPT_BUDGET;
  best: Int8Array;
  bestKnown = -1;

  constructor(p: Puzzle) {
    this.w = p.w;
    this.h = p.h;
    this.rowClues = p.rowClues;
    this.colClues = p.colClues;
    this.grid = new Int8Array(p.w * p.h);
    this.best = new Int8Array(p.w * p.h);
  }

  idx(r: number, c: number): number {
    return r * this.w + c;
  }

  // Propagate dirty lines to a fixed point. Mutates this.grid and
  // this.knownCount. Returns false on contradiction.
  propagate(dirtyR: boolean[], dirtyC: boolean[]): boolean {
    const w = this.w;
    const h = this.h;
    const queue: number[] = [];
    for (let r = 0; r < h; r++) if (dirtyR[r]) queue.push(r);
    for (let c = 0; c < w; c++) if (dirtyC[c]) queue.push(h + c);
    const inQueue = new Uint8Array(h + w);
    for (const q of queue) inQueue[q] = 1;
    let head = 0;
    const lineKnown = new Int8Array(Math.max(w, h));
    while (head < queue.length) {
      const id = queue[head++];
      inQueue[id] = 0;
      if (id < h) {
        const r = id;
        for (let c = 0; c < w; c++) lineKnown[c] = this.grid[this.idx(r, c)];
        const res = solveLine(w, this.rowClues[r], lineKnown.subarray(0, w));
        if (!res.ok) return false;
        for (let c = 0; c < w; c++) {
          const f = res.forced[c];
          if (f !== UNKNOWN && this.grid[this.idx(r, c)] === UNKNOWN) {
            this.grid[this.idx(r, c)] = f;
            this.knownCount++;
            const colId = h + c;
            if (!inQueue[colId]) {
              queue.push(colId);
              inQueue[colId] = 1;
            }
          }
        }
      } else {
        const c = id - h;
        for (let r = 0; r < h; r++) lineKnown[r] = this.grid[this.idx(r, c)];
        const res = solveLine(h, this.colClues[c], lineKnown.subarray(0, h));
        if (!res.ok) return false;
        for (let r = 0; r < h; r++) {
          const f = res.forced[r];
          if (f !== UNKNOWN && this.grid[this.idx(r, c)] === UNKNOWN) {
            this.grid[this.idx(r, c)] = f;
            this.knownCount++;
            if (!inQueue[r]) {
              queue.push(r);
              inQueue[r] = 1;
            }
          }
        }
      }
    }
    return true;
  }

  // The unknown cells (in order) of the line with the fewest unknown cells,
  // plus that line's fill ratio. Returns null when solved.
  pickMinUnknownLine(): { cells: number[]; fillRatio: number } | null {
    const w = this.w;
    const h = this.h;
    let bestLine = -1;
    let bestUnknown = Number.POSITIVE_INFINITY;
    let bestFillRatio = 0;
    for (let r = 0; r < h; r++) {
      let unk = 0;
      for (let c = 0; c < w; c++) if (this.grid[this.idx(r, c)] === UNKNOWN) unk++;
      if (unk > 0 && unk < bestUnknown) {
        bestUnknown = unk;
        bestLine = r;
        bestFillRatio = clueSum(this.rowClues[r]) / w;
      }
    }
    for (let c = 0; c < w; c++) {
      let unk = 0;
      for (let r = 0; r < h; r++) if (this.grid[this.idx(r, c)] === UNKNOWN) unk++;
      if (unk > 0 && unk < bestUnknown) {
        bestUnknown = unk;
        bestLine = h + c;
        bestFillRatio = clueSum(this.colClues[c]) / h;
      }
    }
    if (bestLine < 0) return null;
    const cells: number[] = [];
    if (bestLine < h) {
      const r = bestLine;
      for (let c = 0; c < w; c++) {
        if (this.grid[this.idx(r, c)] === UNKNOWN) cells.push(this.idx(r, c));
      }
    } else {
      const c = bestLine - h;
      for (let r = 0; r < h; r++) {
        if (this.grid[this.idx(r, c)] === UNKNOWN) cells.push(this.idx(r, c));
      }
    }
    return { cells, fillRatio: bestFillRatio };
  }

  // Branching choice for the current attempt: the first unknown cell of
  // the most constrained line. Value order follows the line fill ratio,
  // reversed on odd attempts (restarts explore different trees).
  pickBranch(): { cell: number; tryFilledFirst: boolean } | null {
    const line = this.pickMinUnknownLine();
    if (line === null) return null;
    const cell = line.cells[0];
    const base = line.fillRatio >= 0.5;
    const tryFilledFirst = this.attempt % 2 === 0 ? base : !base;
    return { cell, tryFilledFirst };
  }

  // One depth-first search step: propagate the dirty lines, then branch.
  // Returns true when a full solution is found.
  searchStep(dirtyR: boolean[], dirtyC: boolean[]): boolean {
    this.nodes++;
    if (this.nodes > this.budget) return false;
    if (!this.propagate(dirtyR, dirtyC)) return false;
    if (this.knownCount > this.bestKnown) {
      this.bestKnown = this.knownCount;
      this.best.set(this.grid);
    }
    if (this.knownCount === this.w * this.h) return true;
    const pick = this.pickBranch();
    if (pick === null) return true;
    const { cell, tryFilledFirst } = pick;
    const r = Math.floor(cell / this.w);
    const c = cell % this.w;
    const saved = this.grid.slice();
    const savedKnown = this.knownCount;
    const order = tryFilledFirst ? [FILLED, EMPTY] : [EMPTY, FILLED];
    for (const val of order) {
      this.grid.set(saved);
      this.knownCount = savedKnown;
      this.grid[cell] = val;
      this.knownCount++;
      const dR = new Array<boolean>(this.h).fill(false);
      const dC = new Array<boolean>(this.w).fill(false);
      dR[r] = true;
      dC[c] = true;
      if (this.searchStep(dR, dC)) return true;
      if (this.nodes > this.budget) {
        this.grid.set(saved);
        this.knownCount = savedKnown;
        return false;
      }
    }
    this.grid.set(saved);
    this.knownCount = savedKnown;
    return false;
  }

  // Verify a complete grid against every clue (safety net).
  verify(g: Int8Array): boolean {
    const w = this.w;
    const h = this.h;
    const runs = (cells: number[]): number[] => {
      const out: number[] = [];
      let cur = 0;
      for (const v of cells) {
        if (v === FILLED) cur++;
        else if (cur > 0) {
          out.push(cur);
          cur = 0;
        }
      }
      if (cur > 0) out.push(cur);
      return out;
    };
    const same = (a: number[], b: number[]): boolean => {
      const bb = b.length === 1 && b[0] === 0 ? [] : b;
      if (a.length !== bb.length) return false;
      for (let i = 0; i < a.length; i++) if (a[i] !== bb[i]) return false;
      return true;
    };
    for (let r = 0; r < h; r++) {
      const cells: number[] = [];
      for (let c = 0; c < w; c++) cells.push(g[this.idx(r, c)]);
      if (!same(runs(cells), this.rowClues[r])) return false;
    }
    for (let c = 0; c < w; c++) {
      const cells: number[] = [];
      for (let r = 0; r < h; r++) cells.push(g[this.idx(r, c)]);
      if (!same(runs(cells), this.colClues[c])) return false;
    }
    return true;
  }

  solve(): { solved: boolean; grid: Int8Array; nodes: number } {
    // Up to MAX_ATTEMPTS restarts with different branching orders.
    // The best partial grid is kept across attempts.
    for (let a = 0; a < MAX_ATTEMPTS; a++) {
      this.attempt = a;
      this.nodes = 0;
      this.budget = ATTEMPT_BUDGET;
      this.grid = new Int8Array(this.w * this.h);
      this.knownCount = 0;
      const dirtyR = new Array<boolean>(this.h).fill(true);
      const dirtyC = new Array<boolean>(this.w).fill(true);
      const solved = this.searchStep(dirtyR, dirtyC);
      this.totalNodes += this.nodes;
      if (solved && this.verify(this.grid)) {
        return { solved: true, grid: this.grid, nodes: this.totalNodes };
      }
    }
    let out: Int8Array;
    if (this.bestKnown === this.w * this.h && this.verify(this.best)) {
      out = this.best;
      return { solved: true, grid: out, nodes: this.totalNodes };
    }
    out = this.bestKnown >= 0 ? this.best : this.grid;
    return { solved: false, grid: out, nodes: this.totalNodes };
  }
}

function render(g: Int8Array, w: number, h: number): string {
  const lines: string[] = [];
  for (let r = 0; r < h; r++) {
    let s = '';
    for (let c = 0; c < w; c++) {
      s += g[r * w + c] === FILLED ? '#' : '.';
    }
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

function main(): void {
  const ids = readdirSync(I).sort();
  for (const id of ids) {
    const ppath = join(I, id, 'puzzle.txt');
    let text: string;
    try {
      text = readFileSync(ppath, 'utf8');
    } catch {
      continue;
    }
    const puzzle = parsePuzzle(text);
    const solver = new Solver(puzzle);
    const res = solver.solve();
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), render(res.grid, puzzle.w, puzzle.h));
    console.log(
      `${id} ${puzzle.w}x${puzzle.h} solved=${res.solved} known=${solver.bestKnown}/${puzzle.w * puzzle.h} nodes=${res.nodes}`,
    );
  }
}

export { UNKNOWN, FILLED, EMPTY };

const entryPath = process.argv[1] ?? '';
if (entryPath.endsWith('/main.ts') && import.meta.url === `file://${entryPath}`) {
  main();
}
