import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, fb?: string) => fb ?? k }),
}));

import type { NativeModelInfo } from '../../lib/local-inference/native/nativeProtocol';
import { useNativeModelStore } from '../../stores/nativeModelStore';
import { SpeakerLabels } from './SpeakerLabels';
import { LOCAL_NATIVE_DEFAULTS, type LocalNativeSettings } from './settings';

const card = (over: Partial<NativeModelInfo> = {}) => ({
  id: 'diar', name: 'Diar', kind: 'speakers', languages: [], recommended: true, tiers: [], order: 0, repo: 'r', device: 'gpu', sizeBytes: 109 * 1_048_576, ...over,
}) as unknown as NativeModelInfo;
const refresh = vi.fn(async () => {});
const download = vi.fn(async () => {});
const cancelDownload = vi.fn(async () => {});
const deleteModel = vi.fn(async () => {});
const update = vi.fn();

function show(state: Record<string, unknown> = {}, over: Partial<LocalNativeSettings> = {}, disabled = false) {
  useNativeModelStore.setState({ catalog: { diar: card() }, statuses: {}, progress: {}, errors: {}, refresh, download, cancelDownload, deleteModel, ...state } as never);
  return render(<SpeakerLabels settings={{ ...LOCAL_NATIVE_DEFAULTS, ...over }} update={update} source="ja" target="en" disabled={disabled} />);
}
const NEEDS_GPU = 'This computer cannot number speakers: it needs a GPU.';

beforeEach(() => { vi.clearAllMocks(); });

describe('SpeakerLabels', () => {
  it('draws nothing before the engine has said what this machine can run', () => {
    expect(show({ catalog: {} }).container.innerHTML).toBe('');
  });

  it('offers the model, and downloads it only when asked', () => {
    show();
    expect(refresh).toHaveBeenCalledWith(['diar']);
    expect(download).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Download'));
    expect(download).toHaveBeenCalledWith('diar');
  });

  it('shows the download, which can be cancelled', () => {
    show({ statuses: { diar: 'downloading' }, progress: { diar: { downloaded: 1, total: 4 } } });
    expect(screen.getByText('25%')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Cancel'));
    expect(cancelDownload).toHaveBeenCalledWith('diar');
  });

  it('a downloaded model can be deleted, but not during a session', () => {
    const { unmount } = show({ statuses: { diar: 'ready' } });
    fireEvent.click(screen.getByLabelText('Delete'));
    expect(deleteModel).toHaveBeenCalledWith('diar');
    unmount();
    show({ statuses: { diar: 'ready' } }, {}, true);
    expect((screen.getByLabelText('Delete') as HTMLButtonElement).disabled).toBe(true);
  });

  it('says why a download failed', () => {
    show({ statuses: { diar: 'error' }, errors: { diar: 'disk full' } });
    expect(screen.getByRole('alert').textContent).toBe('disk full');
  });

  it("each switch turns its own side", () => {
    show();
    const [other, mine] = screen.getAllByRole('switch');
    fireEvent.click(other);
    expect(update).toHaveBeenLastCalledWith({ speakerLabelsOther: false });
    fireEvent.click(mine);
    expect(update).toHaveBeenLastCalledWith({ speakerLabelsMine: true });
  });

  it('a machine that cannot run it is told why once, and is offered no download', () => {
    show({ catalog: { diar: card({ device: undefined }) } });
    expect(screen.getAllByText(NEEDS_GPU)).toHaveLength(1);
    expect(screen.queryByText('Download')).toBeNull();
  });

  it('says that a CPU numbers one side at a time, when both are asked for', () => {
    const note = /only one side at a time/;
    const both = { speakerLabelsMine: true };
    const cpu = { catalog: { diar: card({ device: 'cpu' }) } };
    const first = show(cpu, both);
    expect(screen.getByText(note)).toBeTruthy();
    first.unmount();
    const second = show(cpu);
    expect(screen.queryByText(note)).toBeNull();
    second.unmount();
    show({}, both);
    expect(screen.queryByText(note)).toBeNull();
  });
});
