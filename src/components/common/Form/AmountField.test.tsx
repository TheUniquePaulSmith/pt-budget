// @vitest-environment jsdom

import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import AmountField from './AmountField';

function Host({ initial = '', onValue, allowNegative }: { initial?: string; onValue?: (value: string) => void; allowNegative?: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <AmountField
      label="Amount"
      value={value}
      allowNegative={allowNegative}
      onValueChange={(next) => {
        setValue(next);
        onValue?.(next);
      }}
    />
  );
}

const field = () => screen.getByLabelText('Amount') as HTMLInputElement;

describe('AmountField', () => {
  it('groups while typing and reports a plain number', async () => {
    const onValue = vi.fn();
    render(<Host onValue={onValue} />);
    await userEvent.type(field(), '123456.12');
    expect(field()).toHaveValue('123,456.12');
    expect(onValue).toHaveBeenLastCalledWith('123456.12');
    expect(screen.getByText('$')).toBeInTheDocument();
  });

  it('shows a stored amount grouped with its cents, without reporting a change', async () => {
    const onValue = vi.fn();
    render(<Host initial="1234.5" onValue={onValue} />);
    expect(field()).toHaveValue('1,234.50');
    await userEvent.click(field());
    await userEvent.tab();
    expect(onValue).not.toHaveBeenCalled();
  });

  it('keeps the caret behind the digit just typed or deleted', async () => {
    render(<Host initial="1234" />);
    await userEvent.type(field(), '9', { initialSelectionStart: 1, initialSelectionEnd: 1 });
    expect(field()).toHaveValue('19,234');
    expect(field().selectionStart).toBe(2);
    await userEvent.type(field(), '{Backspace}', { initialSelectionStart: 2, initialSelectionEnd: 2 });
    expect(field()).toHaveValue('1,234');
    expect(field().selectionStart).toBe(1);
  });

  it('deletes the digit behind a separator with Delete', async () => {
    render(<Host initial="1234" />);
    await userEvent.type(field(), '{Delete}', { initialSelectionStart: 1, initialSelectionEnd: 1 });
    expect(field()).toHaveValue('134');
  });

  it('ignores letters, and a minus unless negative amounts are allowed', async () => {
    const { unmount } = render(<Host />);
    await userEvent.type(field(), '-5x0');
    expect(field()).toHaveValue('50');
    unmount();
    render(<Host allowNegative />);
    await userEvent.type(field(), '-5000');
    expect(field()).toHaveValue('-5,000');
  });

  it('reads a pasted amount with its symbol', () => {
    render(<Host />);
    fireEvent.paste(field(), { clipboardData: { getData: () => ' $1,234.56 ' } });
    expect(field()).toHaveValue('1,234.56');
  });

  it('clears a lone sign on leaving the field', async () => {
    const onValue = vi.fn();
    render(<Host allowNegative onValue={onValue} />);
    await userEvent.type(field(), '-');
    await userEvent.tab();
    expect(onValue).toHaveBeenLastCalledWith('');
  });
});
