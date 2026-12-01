'use client';

import React, { createContext, useContext } from 'react';
import { Link, Tooltip } from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import { referenceKey, type AiReference } from '@/lib/aiReferences';
import type { Transaction, Trip } from '@/types/database';

export interface AiReferencesValue {
  /** The item a reference names, or `null` while it is not known to exist. */
  transaction: (id: number) => Transaction | null;
  trip: (id: number) => Trip | null;
  open: (reference: AiReference) => void;
}

/** Filled by `AiReferencesProvider` (AiReferences.tsx), which also owns the dialogs a reference opens. */
export const AiReferencesContext = createContext<AiReferencesValue | null>(null);

/** `null` outside a provider: references are then shown as the text they are. */
export function useOptionalAiReferences(): AiReferencesValue | null {
  return useContext(AiReferencesContext);
}

interface ResolvedReferenceLinkProps {
  reference: AiReference;
  transaction: Transaction | null;
  trip: Trip | null;
  onOpen: (reference: AiReference) => void;
  children: React.ReactNode;
}

function ResolvedReferenceLink({ reference, transaction, trip, onOpen, children }: ResolvedReferenceLinkProps) {
  const { t } = useTranslation('ai');
  const { money, date } = useFormatters();

  const hint = transaction
    ? [date(transaction.date), transaction.description, money(transaction.amount, transaction.account_currency)].join(' · ')
    : [trip?.name, [trip?.start_date, trip?.end_date].filter(Boolean).map((day) => date(day as string)).join(' – ')]
        .filter(Boolean)
        .join(' · ');
  const label = transaction
    ? t('reference.openTransaction', { id: reference.id })
    : t('reference.openTrip', { name: trip?.name ?? '' });

  return (
    <Tooltip title={hint}>
      <Link
        component="button"
        type="button"
        underline="always"
        onClick={() => onOpen(reference)}
        aria-label={label}
        data-testid={`ai-reference-${referenceKey(reference).replace(':', '-')}`}
        sx={{ verticalAlign: 'baseline', font: 'inherit', fontWeight: 600, textAlign: 'left' }}
      >
        {children}
      </Link>
    </Tooltip>
  );
}

/**
 * A reference inside a reply. When the item exists it is a link that opens its
 * summary, with what it is on hover; otherwise (a number the model made up, or
 * no provider around the text) it is just its text.
 */
export function AiReferenceLink({ reference, children }: { reference: AiReference; children: React.ReactNode }) {
  const references = useOptionalAiReferences();
  const transaction = reference.type === 'transaction' ? references?.transaction(reference.id) ?? null : null;
  const trip = reference.type === 'trip' ? references?.trip(reference.id) ?? null : null;

  if (!references || (!transaction && !trip)) {
    return <>{children}</>;
  }
  return (
    <ResolvedReferenceLink reference={reference} transaction={transaction} trip={trip} onOpen={references.open}>
      {children}
    </ResolvedReferenceLink>
  );
}
