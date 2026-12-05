import { describe, expect, it } from 'vitest';
import { defaultLayout, panelFrame, readLayout } from '@/dashboard/windows/windowLayout';

describe('dashboard windows', () => {
  it('restores valid user positions and view state', () => {
    const layout = defaultLayout();
    layout.run = { x: 25, y: 40, collapsed: true, closed: false, w: 0, h: 0 };
    layout.audit = { x: 0, y: 0, collapsed: false, closed: true, w: 0, h: 0 };
    expect(readLayout(JSON.stringify(layout))).toEqual(layout);
    expect(readLayout('{')).toEqual(defaultLayout());
    expect(readLayout(JSON.stringify({ run: { x: 'bad' } }))).toEqual(defaultLayout());
  });

  it('preserves known panels when saved layouts are missing new panels or include retired ones', () => {
    const run = { x: 25, y: 40, collapsed: true, closed: false };
    const saved = { run, overview: { x: 'bad' }, retired: run };
    // Layouts saved before resizing existed restore at the default size.
    expect(readLayout(JSON.stringify(saved))).toEqual({
      ...defaultLayout(),
      run: { ...run, w: 0, h: 0 },
    });
  });

  it('keeps moved headers reachable after viewport changes', () => {
    const offscreen = { x: 9000, y: 9000, collapsed: false, closed: false, w: 0, h: 0 };
    const position = panelFrame('run', 1200, 800, offscreen);
    expect(position.left).toBe(1100);
    expect(position.top).toBe(744);
    const left = panelFrame('run', 1200, 800, { ...offscreen, x: -9000, y: -9000 });
    expect(left.left + left.width).toBe(100);
    expect(left.top).toBe(0);
  });

  it('resizes windows within a minimum size and the stage', () => {
    const base = defaultLayout().run;
    const frame = panelFrame('run', 1200, 800, base);
    expect(panelFrame('run', 1200, 800, { ...base, w: 50, h: 30 })).toMatchObject({
      width: frame.width + 50,
      height: frame.height + 30,
    });
    expect(panelFrame('run', 1200, 800, { ...base, w: -9000, h: -9000 })).toMatchObject({ width: 260, height: 140 });
    expect(panelFrame('run', 1200, 800, { ...base, w: 9000, h: 9000 }, 60)).toMatchObject({ width: 1200, height: 860 });
  });

  it('lets a dragged window rise over the page title only by the given lift', () => {
    const up = { x: 0, y: -9000, collapsed: false, closed: false, w: 0, h: 0 };
    expect(panelFrame('run', 1200, 800, up, 80).top).toBe(-80);
    expect(panelFrame('run', 1200, 800, defaultLayout().run, 80).top).toBe(0);
  });

  it('gives the CRT, timeline and forecast distinct regions at the desktop breakpoint', () => {
    const layout = defaultLayout();
    const terminal = panelFrame('run', 1040, 750, layout.run);
    const timeline = panelFrame('history', 1040, 750, layout.history);
    const forecast = panelFrame('forecast', 1040, 750, layout.forecast);
    expect(terminal.top + terminal.height).toBeLessThan(timeline.top);
    expect(forecast.top).toBe(timeline.top);
    expect(timeline.left + timeline.width).toBeLessThan(forecast.left);
    expect(forecast.left + forecast.width).toBe(1040);
  });
});
