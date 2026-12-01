'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';

import TransactionSummaryDialog from '@/components/transactions/TransactionSummaryDialog';
import TripSummaryDialog from '@/components/trips/TripSummaryDialog';
import { useTransactionSummarySlice } from '@/contexts/useDatabaseSlices';
import { collectReferences, type AiReference } from '@/lib/aiReferences';
import { logger } from '@/lib/logging';
import type { AiChatMessage } from '@/types/ai';
import type { Transaction } from '@/types/database';

import { AiReferencesContext, type AiReferencesValue } from './AiReferenceLink';

const log = logger.child({ component: 'AiReferences' });

/** Transactions looked up for one conversation; the newest references win when there are more. */
export const MAX_RESOLVED_TRANSACTIONS = 500;
/** How long the ids a conversation names must stay the same before they are looked up. */
export const REFERENCE_LOOKUP_DELAY_MS = 250;

// A reply that is not being written any more keeps its message object, so its references are read once.
const referencesByMessage = new WeakMap<AiChatMessage, { content: string; references: AiReference[] }>();

function referencesOf(message: AiChatMessage): AiReference[] {
  const cached = referencesByMessage.get(message);
  if (cached && cached.content === message.content) {
    return cached.references;
  }
  const references = collectReferences(message.content);
  referencesByMessage.set(message, { content: message.content, references });
  return references;
}

/**
 * Looks up the items the assistant's replies refer to (`#123`, links to
 * `trip:4`) and opens one in its summary dialog when it is clicked. Only an
 * item that exists becomes a link: a number the model made up stays text.
 */
export function AiReferencesProvider({ messages, children }: { messages: AiChatMessage[]; children: React.ReactNode }) {
  const { transactionVersion, trips, getTransactionsByIds } = useTransactionSummarySlice();
  const [transactions, setTransactions] = useState<Map<number, Transaction>>(() => new Map());
  const [opened, setOpened] = useState<AiReference | null>(null);

  // The ids as one string: it only changes when a reply names a transaction it had not named before.
  const wantedIds = useMemo(() => {
    const ids = new Set<number>();
    for (const message of messages) {
      if (message.role !== 'assistant' || !message.content) {
        continue;
      }
      for (const reference of referencesOf(message)) {
        if (reference.type === 'transaction') {
          ids.add(reference.id);
        }
      }
    }
    return [...ids].slice(-MAX_RESOLVED_TRANSACTIONS).join(',');
  }, [messages]);

  useEffect(() => {
    if (!wantedIds) {
      return undefined;
    }
    let cancelled = false;
    // While a reply streams, "#3296" arrives as "#3", "#32", "#329": wait until the ids
    // have stopped changing, so a partly written id is neither looked up nor linked.
    const timer = window.setTimeout(() => {
      getTransactionsByIds(wantedIds.split(',').map(Number))
        .then((rows) => {
          if (!cancelled) {
            setTransactions(new Map(rows.map((row) => [row.id, row])));
          }
        })
        .catch((error) => {
          // Without the lookup the references simply stay text.
          log.warn('Could not look up the transactions a reply refers to', { operation: 'resolveReferences', error });
        });
    }, REFERENCE_LOOKUP_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [getTransactionsByIds, transactionVersion, wantedIds]);

  const transaction = useCallback((id: number) => transactions.get(id) ?? null, [transactions]);
  const trip = useCallback((id: number) => trips.find((candidate) => candidate.id === id) ?? null, [trips]);
  const value = useMemo<AiReferencesValue>(() => ({ transaction, trip, open: setOpened }), [transaction, trip]);
  const close = useCallback(() => setOpened(null), []);

  return (
    <AiReferencesContext.Provider value={value}>
      {children}
      <TransactionSummaryDialog
        open={opened?.type === 'transaction'}
        transactionId={opened?.type === 'transaction' ? opened.id : null}
        onClose={close}
        onOpenTrip={(id) => setOpened({ type: 'trip', id })}
      />
      <TripSummaryDialog
        open={opened?.type === 'trip'}
        tripId={opened?.type === 'trip' ? opened.id : null}
        onClose={close}
        onOpenTransaction={(id) => setOpened({ type: 'transaction', id })}
      />
    </AiReferencesContext.Provider>
  );
}
