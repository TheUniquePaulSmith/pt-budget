'use client';

/**
 * The text field for money: groups thousands while the user types and shows
 * the currency symbol. The form keeps a plain decimal string ("123456.12")
 * whatever the language, so `Number(value)` reads it. A text input, not
 * `type="number"`, which cannot show grouping.
 */

import React, { useLayoutEffect, useReducer, useRef } from 'react';
import { InputAdornment, TextField, type TextFieldProps } from '@mui/material';

import { useFormatters } from '@/contexts/useFormatters';
import {
  amountSeparators,
  caretAfterSignificant,
  formatAmountInput,
  parseAmountInput,
  parsePastedAmount,
  significantBefore,
} from '@/lib/amountInput';

export interface AmountFieldProps
  extends Omit<TextFieldProps, 'value' | 'defaultValue' | 'onChange' | 'type' | 'inputRef' | 'inputProps' | 'InputProps' | 'multiline' | 'select' | 'slotProps'> {
  /** Plain decimal string: '' | '1234.5'. */
  value: string;
  onValueChange: (value: string) => void;
  /** The currency of the amount; the default currency when empty. */
  currency?: string | null;
  allowNegative?: boolean;
  slotProps?: Pick<NonNullable<TextFieldProps['slotProps']>, 'inputLabel' | 'htmlInput'>;
}

export default function AmountField({
  value,
  onValueChange,
  currency,
  allowNegative = false,
  slotProps,
  onBlur,
  onKeyDown,
  onPaste,
  ...rest
}: AmountFieldProps) {
  const { locale, symbol } = useFormatters();
  const inputRef = useRef<HTMLInputElement | null>(null);
  /** The last value this field reported: shown as typed, while any other value is padded to cents. */
  const typed = useRef<string | null>(null);
  const caret = useRef<number | null>(null);
  const [, rerender] = useReducer((count: number) => count + 1, 0);

  const shown = formatAmountInput(value, locale, { pad: value !== typed.current });

  useLayoutEffect(() => {
    if (caret.current === null) return;
    const input = inputRef.current;
    if (input && input.ownerDocument.activeElement === input) {
      const position = caretAfterSignificant(input.value, caret.current, locale);
      input.setSelectionRange(position, position);
    }
    caret.current = null;
  });

  const accept = (text: string, position: number) => {
    const next = parseAmountInput(text, locale, { allowNegative });
    typed.current = next;
    caret.current = significantBefore(text, position, locale);
    // An ignored key leaves the value as it was; render anyway to put the caret back.
    rerender();
    if (next !== value) onValueChange(next);
  };

  return (
    <TextField
      {...rest}
      type="text"
      autoComplete="off"
      value={shown}
      inputRef={inputRef}
      onChange={(event) => accept(event.target.value, event.target.selectionStart ?? event.target.value.length)}
      onPaste={(event) => {
        onPaste?.(event);
        const input = inputRef.current;
        const pasted = parsePastedAmount(event.clipboardData.getData('text'), locale, { allowNegative });
        if (!input || input.readOnly || pasted === null) return;
        event.preventDefault();
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? start;
        const text = formatAmountInput(pasted, locale);
        accept(input.value.slice(0, start) + text + input.value.slice(end), start + text.length);
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        const input = inputRef.current;
        // Delete in front of a separator would only remove what formatting puts back: step over it.
        if (event.key === 'Delete' && input && input.selectionStart === input.selectionEnd) {
          const at = input.selectionStart ?? 0;
          const { group } = amountSeparators(locale);
          if (group && input.value[at] === group) input.setSelectionRange(at + 1, at + 1);
        }
      }}
      onBlur={(event) => {
        typed.current = null;
        rerender();
        // A lone sign or decimal mark is not an amount.
        if (value !== '' && !/\d/.test(value)) onValueChange('');
        onBlur?.(event);
      }}
      slotProps={{
        inputLabel: slotProps?.inputLabel,
        htmlInput: { inputMode: allowNegative ? 'text' : 'decimal', ...slotProps?.htmlInput },
        input: { startAdornment: <InputAdornment position="start">{symbol(currency)}</InputAdornment> },
      }}
    />
  );
}
