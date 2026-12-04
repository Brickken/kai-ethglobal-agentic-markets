import { z } from 'zod';

export const panelLabels = {
  run: 'Terminal',
  overview: 'Overview',
  mandate: 'Mandate',
  schedule: 'Schedule',
  history: 'Timeline',
  audit: 'Audit',
} as const;

export type PanelId = keyof typeof panelLabels;
export const panelIds = Object.keys(panelLabels) as PanelId[];
const positionSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  collapsed: z.boolean(),
  closed: z.boolean(),
});
export type PanelState = z.infer<typeof positionSchema>;
export type Layout = Record<PanelId, PanelState>;
const layoutSchema = z.record(z.enum(panelIds), positionSchema);
const defaultState: PanelState = { x: 0, y: 0, collapsed: false, closed: false };

export function defaultLayout(): Layout {
  return layoutSchema.parse(Object.fromEntries(panelIds.map((id) => [id, defaultState])));
}

export function readLayout(value: string | null): Layout {
  try {
    return layoutSchema.parse(JSON.parse(value ?? 'null'));
  } catch {
    return defaultLayout();
  }
}

export const floatingMinWidth = 1040;
const gap = 14;
const minimumVisibleHeader = 100;

export function panelFrame(id: PanelId, width: number, height: number, state: PanelState) {
  const side = Math.floor((width - gap * 2) * 0.225);
  const center = width - side * 2 - gap * 2;
  const right = width - side;
  const upperHeight = Math.round(height * 0.72);
  const frames = {
    overview: { left: 0, top: 0, width: side, height: 306 },
    audit: { left: 0, top: 306 + gap, width: side, height: upperHeight - 306 - gap },
    run: { left: side + gap, top: 0, width: center, height: upperHeight },
    mandate: { left: right, top: 0, width: side, height: 362 },
    schedule: { left: right, top: 362 + gap, width: side, height: upperHeight - 362 - gap },
    history: { left: 0, top: upperHeight + gap, width, height: height - upperHeight - gap },
  };
  const frame = frames[id];
  return {
    ...frame,
    left: Math.min(width - minimumVisibleHeader, Math.max(minimumVisibleHeader - frame.width, frame.left + state.x)),
    top: Math.min(height - 56, Math.max(0, frame.top + state.y)),
  };
}
