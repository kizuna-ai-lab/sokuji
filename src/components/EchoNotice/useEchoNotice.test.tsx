import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useEchoNotice } from './useEchoNotice';
import type { EchoNoticeState } from '../../lib/modern-audio/EchoMonitor';
import type { EchoSource } from './useEchoNotice';

const state = (cause: EchoNoticeState['cause']): EchoNoticeState => ({ cause, lagMs: 120, rho: 0.8, probeDb: -30, echoDb: -32 });

describe('useEchoNotice', () => {
  function fakeService() {
    let cb: ((s: EchoNoticeState | null) => void) | null = null;
    const service: EchoSource = {
      onEchoNotice: (c: typeof cb) => { cb = c; },
      setEchoDiagnostics: vi.fn(),
    };
    return { service, emit: (s: EchoNoticeState | null) => act(() => cb?.(s)) };
  }

  it('surfaces notices and resets dismissal on all-clear', () => {
    const { service, emit } = fakeService();
    const { result } = renderHook(() => useEchoNotice(service));

    expect(result.current.notice).toBeNull();
    emit(state('tts-echo'));
    expect(result.current.notice?.cause).toBe('tts-echo');

    act(() => result.current.dismiss());
    expect(result.current.notice).toBeNull();

    // Same cause stays hidden while it persists...
    emit(state('tts-echo'));
    expect(result.current.notice).toBeNull();

    // ...a different cause is a different problem and shows through.
    emit(state('routing-loop'));
    expect(result.current.notice?.cause).toBe('routing-loop');

    // All-clear re-arms the dismissed cause.
    emit(null);
    emit(state('tts-echo'));
    expect(result.current.notice?.cause).toBe('tts-echo');
  });

  it('reports detections to onDetected', () => {
    const { service, emit } = fakeService();
    const onDetected = vi.fn();
    renderHook(() => useEchoNotice(service, onDetected));
    emit(state('self-capture'));
    emit(null);
    expect(onDetected).toHaveBeenCalledTimes(1);
    expect(onDetected.mock.calls[0][0].cause).toBe('self-capture');
  });
});
