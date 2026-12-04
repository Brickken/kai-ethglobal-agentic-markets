import { describe, expect, it } from 'vitest';
import { defaultLayout, panelFrame, readLayout } from '@/dashboard/windows/windowLayout';

describe('dashboard windows', () => {
  it('restores valid user positions and view state', () => {
    const layout = defaultLayout();
    layout.run = { x: 25, y: 40, collapsed: true, closed: false };
    expect(readLayout(JSON.stringify(layout))).toEqual(layout);
    expect(readLayout('{')).toEqual(defaultLayout());
    expect(readLayout(JSON.stringify({ run: { x: 'bad' } }))).toEqual(defaultLayout());
  });

  it('preserves known panels when saved layouts are missing new panels or include retired ones', () => {
    const run = { x: 25, y: 40, collapsed: true, closed: false };
    const saved = { run, overview: { x: 'bad' }, retired: run };
    expect(readLayout(JSON.stringify(saved))).toEqual({ ...defaultLayout(), run });
  });

  it('keeps moved headers reachable after viewport changes', () => {
    const offscreen = { x: 9000, y: 9000, collapsed: false, closed: false };
    const position = panelFrame('run', 1200, 800, offscreen);
    expect(position.left).toBe(1100);
    expect(position.top).toBe(744);
    const left = panelFrame('run', 1200, 800, { ...offscreen, x: -9000, y: -9000 });
    expect(left.left + left.width).toBe(100);
    expect(left.top).toBe(0);
  });

  it('gives the CRT and timeline distinct regions at the desktop breakpoint', () => {
    const layout = defaultLayout();
    const terminal = panelFrame('run', 1040, 750, layout.run);
    const timeline = panelFrame('history', 1040, 750, layout.history);
    expect(terminal.top + terminal.height).toBeLessThan(timeline.top);
    expect(timeline.width).toBe(1040);
  });
});
