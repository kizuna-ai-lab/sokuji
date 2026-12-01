import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import Modal from './Modal';

afterEach(() => cleanup());

describe('Modal', () => {
  it('names its close button, and the button closes it', () => {
    const onClose = vi.fn();
    render(<Modal isOpen onClose={onClose} title="A title">body</Modal>);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
