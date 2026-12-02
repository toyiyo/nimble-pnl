import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { WelcomeModal } from '@/components/subscription/WelcomeModal';

describe('WelcomeModal', () => {
  it('shows the first month free banner and no 14 day copy', () => {
    render(<WelcomeModal open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent(/first month is free/i);
    expect(dialog.textContent ?? '').not.toMatch(/14[- ]day|14 days/i);
  });

  it('shows no dialog when closed', () => {
    render(<WelcomeModal open={false} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('calls onClose when Get Started is clicked', () => {
    const onClose = vi.fn();
    render(<WelcomeModal open onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: /get started/i }));
    expect(onClose).toHaveBeenCalled();
  });
});
