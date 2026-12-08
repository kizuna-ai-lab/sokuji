// src/components/SettingsPage/useWideForm.ts
//
// Whether a full page (Settings, History) has room for its navigation beside its content: at least 768 px wide on
// the desktop. The extension always uses the narrow form.
import type { RefObject } from 'react';
import { useMinWidth } from './useMinWidth';

export const WIDE_MIN = 768;

export const useWideForm = (root: RefObject<HTMLElement | null>): boolean => useMinWidth(root, WIDE_MIN);
