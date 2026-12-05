import { z } from 'zod';

export const panelLabels = {
  run: 'Terminal',
  overview: 'Overview',
  mandate: 'Mandate',
  schedule: 'Schedule',
  history: 'Timeline',
  forecast: 'Forecast',
  audit: 'Audit',
} as const;

export type PanelId = keyof typeof panelLabels;
export const panelIds = Object.keys(panelLabels) as PanelId[];
const positionSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  collapsed: z.boolean(),
  closed: z.boolean(),
  /** Size change from the default frame, set by resizing. */
  w: z.number().finite().default(0),
  h: z.number().finite().default(0),
});
export type PanelState = z.infer<typeof positionSchema>;
export type Layout = Record<PanelId, PanelState>;
const layoutSchema = z.record(z.enum(panelIds), positionSchema);
const savedLayoutSchema = z.record(z.string(), z.unknown());
const defaultState: PanelState = { x: 0, y: 0, collapsed: false, closed: false, w: 0, h: 0 };

export function defaultLayout(): Layout {
  return layoutSchema.parse(Object.fromEntries(panelIds.map((id) => [id, defaultState])));
}

export function readLayout(value: string | null): Layout {
  const layout = defaultLayout();
  try {
    const saved = savedLayoutSchema.parse(JSON.parse(value ?? '{}'));
    for (const id of panelIds) {
      const panel = positionSchema.safeParse(saved[id]);
      if (panel.success) layout[id] = panel.data;
    }
  } catch {
    // Invalid storage falls back to the default arrangement.
  }
  return layout;
}

export const floatingMinWidth = 1040;
const gap = 14;
const minimumVisibleHeader = 100;
const minimumWindow = { width: 260, height: 140 };

/** `lift` lets a dragged window rise above the stage (over the page title) by that many pixels. */
export function panelFrame(id: PanelId, width: number, height: number, state: PanelState, lift = 0) {
  const side = Math.floor((width - gap * 2) * 0.225);
  const center = width - side * 2 - gap * 2;
  const right = width - side;
  const upperHeight = Math.round(height * 0.66);
  const timelineWidth = Math.floor((width - gap) * 0.5);
  const frames = {
    overview: { left: 0, top: 0, width: side, height: 306 },
    audit: { left: 0, top: 306 + gap, width: side, height: upperHeight - 306 - gap },
    run: { left: side + gap, top: 0, width: center, height: upperHeight },
    mandate: { left: right, top: 0, width: side, height: 362 },
    schedule: { left: right, top: 362 + gap, width: side, height: upperHeight - 362 - gap },
    history: { left: 0, top: upperHeight + gap, width: timelineWidth, height: height - upperHeight - gap },
    forecast: {
      left: timelineWidth + gap,
      top: upperHeight + gap,
      width: width - timelineWidth - gap,
      height: height - upperHeight - gap,
    },
  };
  const frame = frames[id];
  const sizedWidth = Math.round(Math.min(width, Math.max(minimumWindow.width, frame.width + state.w)));
  const sizedHeight = Math.round(Math.min(height + lift, Math.max(minimumWindow.height, frame.height + state.h)));
  return {
    width: sizedWidth,
    height: sizedHeight,
    left: Math.min(width - minimumVisibleHeader, Math.max(minimumVisibleHeader - sizedWidth, frame.left + state.x)),
    top: Math.min(height - 56, Math.max(0 - lift, frame.top + state.y)),
  };
}
