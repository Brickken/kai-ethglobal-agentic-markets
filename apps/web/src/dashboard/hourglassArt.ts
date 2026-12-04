// ASCII hourglass renderer: pure function of (sand left on top, animation frame).
// Top sand rests on the neck; bottom sand piles from the base; a grain falls through the neck while flowing.

const TOP_ROWS = [11, 9, 7, 5, 3, 1] as const; // inner widths from the rim down to the neck
const BOTTOM_ROWS = [1, 3, 5, 7, 9, 11] as const; // inner widths from the neck down to the base
const CAPACITY = TOP_ROWS.reduce((sum, width) => sum + width, 0);
const OUTER = 13;
export const TOP_SAND = '█';
export const BOTTOM_SAND = '▓';

const centered = (width: number, filled: number, sand: string) => {
  const sandCells = Math.max(0, Math.min(width, filled));
  const left = Math.floor((width - sandCells) / 2);
  return ' '.repeat(left) + sand.repeat(sandCells) + ' '.repeat(width - sandCells - left);
};

/** Distributes `cells` of sand into rows, filling the given order of row indexes first. */
const distribute = (rows: readonly number[], cells: number, order: number[]) => {
  const filled = rows.map(() => 0);
  let left = cells;
  for (const index of order) {
    const take = Math.min(rows[index] ?? 0, left);
    filled[index] = take;
    left -= take;
  }
  return filled;
};

const pad = (text: string) => {
  const total = OUTER + 2 - text.length;
  const left = Math.floor(total / 2);
  return ' '.repeat(Math.max(0, left)) + text + ' '.repeat(Math.max(0, total - left));
};

export interface IHourglassOptions {
  /** Fraction of sand still in the top chamber, 0..1. */
  top: number;
  frame: number;
  flowing: boolean;
}

export const renderHourglass = ({ top, frame, flowing }: IHourglassOptions): string[] => {
  const fraction = Math.min(1, Math.max(0, top));
  const topCells = Math.round(fraction * CAPACITY);
  const bottomCells = CAPACITY - topCells;
  const topFill = distribute(TOP_ROWS, topCells, [5, 4, 3, 2, 1, 0]);
  const bottomFill = distribute(BOTTOM_ROWS, bottomCells, [5, 4, 3, 2, 1, 0]);
  const fallRow = flowing && topCells > 0 ? frame % 4 : -1; // grain position in the empty part of the bottom

  const lines = [pad(`╔${'═'.repeat(OUTER - 2)}╗`)];
  TOP_ROWS.forEach((width, index) => {
    lines.push(pad(`╲${centered(width, topFill[index] ?? 0, TOP_SAND)}╱`));
  });
  lines.push(pad(flowing && topCells > 0 ? (frame % 2 === 0 ? '╱:╲' : '╱.╲') : '╱ ╲'));
  BOTTOM_ROWS.forEach((width, index) => {
    const filled = bottomFill[index] ?? 0;
    let row = centered(width, filled, BOTTOM_SAND);
    const sandCanFall = index === fallRow && filled === 0;
    if (sandCanFall && width >= 1) {
      const mid = Math.floor(width / 2);
      row = row.slice(0, mid) + '·' + row.slice(mid + 1);
    }
    lines.push(pad(`╱${row}╲`));
  });
  lines.push(pad(`╚${'═'.repeat(OUTER - 2)}╝`));
  return lines;
};
