// src/components/SettingsPage/useFlowFits.ts
//
// Whether the sound drawing has room: its place at least 640 px wide, and not in the extension (owner, 2026-12-08).
// The width is the drawing's place, measured, not the window's form (a narrow-form window wider than about 700 px can
// show it); where it does not fit, the switch list takes its place.
import type { RefObject } from 'react';
import { useMinWidth } from './useMinWidth';

export const FLOW_MIN = 640;

export const useFlowFits = (place: RefObject<HTMLElement | null>): boolean => useMinWidth(place, FLOW_MIN);
