import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

import {
  MissingTipParticipantsDialog,
  TipAutoAddedBanner,
  TipExclusionReasonDialog,
  TipExclusionsErrorAlert,
  TipLeftOutList,
} from '@/components/tips/TipParticipantNotices';

describe('TipAutoAddedBanner', () => {
  it('renders nothing with no names', () => {
    const { container } = render(<TipAutoAddedBanner names={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the banner as a status message', () => {
    render(<TipAutoAddedBanner names={['Alfredo Dominguez', 'Susannah Norris']} />);
    expect(screen.getByRole('status')).toHaveTextContent(
      '2 people worked this period and were added to tips: Alfredo Dominguez, Susannah Norris. Review before saving.',
    );
  });
});

describe('TipExclusionReasonDialog', () => {
  it('keeps "Leave out" disabled until the reason has text', () => {
    const onConfirm = vi.fn();
    render(<TipExclusionReasonDialog employeeName="Alfredo Dominguez" onCancel={vi.fn()} onConfirm={onConfirm} />);

    const leaveOut = screen.getByRole('button', { name: 'Leave out' });
    expect(leaveOut).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: '   ' } });
    expect(leaveOut).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: ' Trainee shift ' } });
    fireEvent.click(leaveOut);
    expect(onConfirm).toHaveBeenCalledWith('Trainee shift');
  });

  it('calls onCancel from Cancel', () => {
    const onCancel = vi.fn();
    render(<TipExclusionReasonDialog employeeName="A" onCancel={onCancel} onConfirm={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });
});

describe('MissingTipParticipantsDialog', () => {
  const missing = [
    { id: 'a', name: 'Alfredo Dominguez', hours: 6.6 },
    { id: 'b', name: 'Susannah Norris', hours: 3.68 },
  ];

  it('lists the people and puts focus on "Add them"', async () => {
    render(
      <MissingTipParticipantsDialog missing={missing} onAddThem={vi.fn()} onExcludeAnyway={vi.fn()} onCancel={vi.fn()} />,
    );

    expect(screen.getByRole('alertdialog')).toHaveTextContent('2 people worked and get no tips');
    expect(screen.getByText('Alfredo Dominguez')).toBeInTheDocument();
    expect(screen.getByText('3.68 h')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add them' })).toHaveFocus());
  });

  it('needs a reason for "Exclude anyway"', () => {
    const onExcludeAnyway = vi.fn();
    render(
      <MissingTipParticipantsDialog
        missing={missing}
        onAddThem={vi.fn()}
        onExcludeAnyway={onExcludeAnyway}
        onCancel={vi.fn()}
      />,
    );

    const exclude = screen.getByRole('button', { name: 'Exclude anyway' });
    expect(exclude).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Reason to leave them out'), { target: { value: 'Paid in cash' } });
    fireEvent.click(exclude);
    expect(onExcludeAnyway).toHaveBeenCalledWith('Paid in cash');
  });

  it('is closed when nobody is missing', () => {
    render(
      <MissingTipParticipantsDialog missing={[]} onAddThem={vi.fn()} onExcludeAnyway={vi.fn()} onCancel={vi.fn()} />,
    );
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('TipExclusionsErrorAlert', () => {
  it('reads the exclusions again from the Try again button', () => {
    const onRetry = vi.fn();
    render(<TipExclusionsErrorAlert onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('You cannot save until they load.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('TipLeftOutList', () => {
  it('renders nothing with nobody left out', () => {
    const { container } = render(<TipLeftOutList people={[]} onPutBack={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows each reason and puts a person back', () => {
    const onPutBack = vi.fn();
    render(<TipLeftOutList people={[{ id: 'a', name: 'Al', reason: 'trainee' }]} onPutBack={onPutBack} />);
    expect(screen.getByRole('region', { name: 'Left out of this split' })).toHaveTextContent('trainee');
    fireEvent.click(screen.getByRole('button', { name: 'Put Al back in tips' }));
    expect(onPutBack).toHaveBeenCalledWith('a');
  });
});
