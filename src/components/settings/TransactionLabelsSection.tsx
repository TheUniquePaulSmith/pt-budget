'use client';

import React, { useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material';
import { Download, Upload } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { useLabelsBackupSlice } from '@/contexts/useDatabaseSlices';
import { LabelsFileError } from '@/lib/labelsBackup';
import type { LabelsImportPreview } from '@/types/labelsBackup';
import TransactionLabelsImportDialog from './TransactionLabelsImportDialog';

/** Saves a JSON value as a file download. */
export function downloadJson(value: unknown, fileName: string): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

const today = () => new Date().toISOString().split('T')[0];

/**
 * Settings → Data & Backup → Transaction labels: export what the user decided
 * about their transactions, and put it back on the same transactions after
 * the database was wiped and the statements imported again.
 */
export default function TransactionLabelsSection() {
  const { t } = useTranslation(['settings', 'common']);
  const slice = useLabelsBackupSlice();
  const inputRef = useRef<HTMLInputElement>(null);
  const [exporting, setExporting] = useState(false);
  const [reading, setReading] = useState(false);
  const [exportedCount, setExportedCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<(LabelsImportPreview & { rejected: number }) | null>(null);

  const handleExport = async () => {
    setExporting(true);
    setError(null);
    setExportedCount(null);
    try {
      const file = await slice.exportTransactionLabels();
      downloadJson(file, `transaction-labels-${today()}.json`);
      setExportedCount(file.transactions.length);
    } catch {
      setError(t('labelsBackup.errors.exportFailed'));
    } finally {
      setExporting(false);
    }
  };

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    event.target.value = '';
    if (!picked) return;
    setReading(true);
    setError(null);
    setExportedCount(null);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await picked.text());
      } catch {
        throw new LabelsFileError('LABELS_FILE_INVALID');
      }
      setPreview(await slice.previewTransactionLabels(parsed));
    } catch (caught) {
      if (caught instanceof LabelsFileError) {
        setError(caught.code === 'LABELS_FILE_NEWER' ? t('labelsBackup.errors.newer') : t('labelsBackup.errors.invalid'));
      } else {
        setError(t('labelsBackup.errors.readFailed'));
      }
    } finally {
      setReading(false);
    }
  };

  return (
    <Box data-testid="labels-backup-section">
      <Typography variant="h6" gutterBottom>
        {t('labelsBackup.title')}
      </Typography>
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          {t('labelsBackup.help')}
        </Typography>
        <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
          <Button
            variant="outlined"
            startIcon={exporting ? <CircularProgress size={18} color="inherit" /> : <Download />}
            onClick={handleExport}
            disabled={!slice.isDatabaseLoaded || exporting}
            data-testid="labels-backup-export"
          >
            {exporting ? t('labelsBackup.exporting') : t('labelsBackup.export')}
          </Button>
          <input
            ref={inputRef}
            accept="application/json,.json"
            style={{ display: 'none' }}
            type="file"
            onChange={handleFile}
            data-testid="labels-backup-file-input"
          />
          <Button
            variant="outlined"
            startIcon={reading ? <CircularProgress size={18} color="inherit" /> : <Upload />}
            onClick={() => inputRef.current?.click()}
            disabled={!slice.isDatabaseLoaded || reading}
            data-testid="labels-backup-import"
          >
            {reading ? t('labelsBackup.reading') : t('labelsBackup.import')}
          </Button>
        </Box>
        {exportedCount != null && (
          <Alert severity="success" data-testid="labels-backup-exported">
            {t('labelsBackup.exported', { count: exportedCount })}
          </Alert>
        )}
        {error && (
          <Alert severity="error" data-testid="labels-backup-error">
            {error}
          </Alert>
        )}
      </Stack>
      {preview && (
        <TransactionLabelsImportDialog
          preview={preview}
          accounts={slice.accounts}
          users={slice.users}
          countMatches={slice.countTransactionLabelMatches}
          onImport={slice.importTransactionLabels}
          onDownloadUnmatched={(entries) => downloadJson(entries, `transaction-labels-unmatched-${today()}.json`)}
          onClose={() => setPreview(null)}
        />
      )}
    </Box>
  );
}
