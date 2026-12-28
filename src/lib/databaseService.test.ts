import { afterEach, describe, expect, it, vi } from 'vitest';

import { databaseWorkerService } from './databaseWorkerService';
import { DatabaseService, type DatabaseWorkerTransport } from './databaseService';
import {
  buildDatabaseStatusFile,
  createDatabaseArchive,
  parseDatabaseArchive,
} from './databaseArchive';
// The worker-side modules build real v2 envelopes for the tests below.
import * as workerEncryption from '../../public/database-encryption.js';
import * as keySlots from '../../public/database-key-slots.js';
import {
  ACCOUNT_CARD_QUERIES,
  ACCOUNT_QUERIES,
  ANALYTICS_QUERIES,
  BUDGET_FUND_QUERIES,
  BUDGET_PLAN_QUERIES,
  CATEGORY_QUERIES,
  CLASSIFICATION_QUERIES,
  COMPANY_QUERIES,
  IMPORT_BATCH_QUERIES,
  INCOME_SOURCE_QUERIES,
  PROJECT_QUERIES,
  SUBSCRIPTION_QUERIES,
  TRANSACTION_QUERIES,
  TRANSACTION_DETAIL_QUERIES,
  TRIP_EXPENSE_QUERIES,
  TRIP_QUERIES,
  USER_QUERIES,
} from './sqlQueries';
import type {
  Account,
  AccountCard,
  Category,
  Company,
  Project,
  Transaction,
  Trip,
  User,
} from '../types/database';

type TransactionInput = Omit<Transaction, 'id' | 'created_at' | 'updated_at'>;

const baseTransaction: TransactionInput = {
  date: '2026-04-25',
  amount: -42.5,
  description: 'Hardware store purchase',
  account_id: 7,
  card_id: null,
  category_id: null,
  company_id: 12,
  project_id: null,
  trip_id: null,
  type: 'expense',
};

const existingProject: Project = {
  id: 9,
  name: 'Kitchen Remodel',
  company_name: 'Acme Plumbing',
  contact_details: 'joe@acme.example',
  project_category: 'plumbing',
  status: 'planning',
  start_date: '2026-03-01',
  end_date: null,
  estimated_cost: 5000,
  actual_cost: 1000,
  notes: 'Initial scope',
  budget_category_id: null,
  monthly_contribution: null,
  contribution_start_month: null,
  created_at: '2026-03-01T00:00:00.000Z',
  updated_at: '2026-03-01T00:00:00.000Z',
};

const existingTrip: Trip = {
  id: 12,
  name: 'Seattle Client Visit',
  destination: 'Seattle',
  purpose: 'Implementation workshop',
  trip_category: 'business',
  status: 'planning',
  start_date: '2026-05-10',
  end_date: '2026-05-12',
  estimated_cost: 1400,
  actual_cost: 250,
  notes: 'Book hotel near office',
  budget_category_id: null,
  monthly_contribution: null,
  contribution_start_month: null,
  expense_mode: 'business',
  reimburser: 'Acme Corp',
  created_at: '2026-04-01T00:00:00.000Z',
  updated_at: '2026-04-01T00:00:00.000Z',
};

const transactionRow = {
  id: 31,
  date: '2026-04-20',
  amount: -25.75,
  description: 'Fuel stop',
  comment: null,
  account_id: 3,
  card_id: null,
  category_id: 4,
  company_id: null,
  project_id: 8,
  trip_id: 0,
  type: 'expense',
  transaction_hash: 'fuel-123',
  created_at: '2026-04-20T10:00:00.000Z',
  updated_at: '2026-04-20T10:00:00.000Z',
  category_name: 'Travel',
  category_color: '#ffaa00',
  category_type: 'expense',
  company_name: null,
  account_name: 'Credit Card',
  account_type: 'credit',
  card_last_four: undefined,
  card_nickname: null,
  effective_user_id: null,
  effective_user_name: undefined,
  account_owner_name: undefined,
  series_id: null,
  series_name: undefined,
  service_name: undefined,
  project_name: 'Kitchen Remodel',
  trip_name: null,
};

const expectedMappedTransaction: Transaction = {
  id: 31,
  date: '2026-04-20',
  amount: -25.75,
  description: 'Fuel stop',
  comment: null,
  account_id: 3,
  card_id: null,
  category_id: 4,
  company_id: null,
  project_id: 8,
  trip_id: null,
  type: 'expense',
  transaction_hash: 'fuel-123',
  hash_variation_seed: 0,
  external_id: null,
  transfer_group_id: null,
  type_locked: 0,
  is_excluded: 0,
  is_flagged: 0,
  import_batch_id: null,
  created_at: '2026-04-20T10:00:00.000Z',
  updated_at: '2026-04-20T10:00:00.000Z',
  category_name: 'Travel',
  category_color: '#ffaa00',
  category_type: 'expense',
  company_name: undefined,
  account_name: 'Credit Card',
  account_type: 'credit',
  card_last_four: undefined,
  card_nickname: null,
  effective_user_id: null,
  effective_user_name: undefined,
  account_owner_name: undefined,
  series_id: null,
  series_name: undefined,
  service_name: undefined,
  project_name: 'Kitchen Remodel',
  trip_name: undefined,
  type_source: 'sign',
  type_confidence: null,
  transfer_counterpart_id: null,
  transfer_counterpart_account_name: undefined,
  detail_count: 0,
};

const categoryRow: Category = {
  id: 4,
  name: 'Travel',
  color: '#ffaa00',
  type: 'expense',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const companyRow: Company = {
  id: 12,
  name: 'Acme Plumbing',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const accountRow: Account = {
  id: 3,
  name: 'Credit Card',
  type: 'credit',
  ownership: 'individual',
  owner_user_id: 7,
  institution: null,
  opening_balance: 0,
  opening_balance_date: null,
  credit_limit: null,
  is_active: 1,
  include_in_net_worth: 1,
  import_sign_inverted: 0,
  currency: 'USD',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  owner_display_name: 'Pat Doe',
};

const accountCardRow = {
  id: 22,
  account_id: 3,
  last_four: '4242',
  full_number: null,
  nickname: 'Daily card',
  user_id: 7,
  created_at: '2026-02-02T00:00:00.000Z',
};

const userRow: User = {
  id: 7,
  display_name: 'Pat Doe',
  is_primary: 0,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

function createWorkerTransportStub(
  overrides: Partial<DatabaseWorkerTransport> = {}
): DatabaseWorkerTransport {
  return {
    initialize: vi.fn(),
    createTables: vi.fn(),
    ensureIndexes: vi.fn(),
    query: vi.fn(),
    batchQueryReturning: vi.fn().mockResolvedValue([]),
    exec: vi.fn(),
    exportDatabaseSnapshot: vi.fn(),
    importDatabaseSnapshot: vi.fn(),
    createNewDatabase: vi.fn().mockResolvedValue(undefined),
    unlockDatabase: vi.fn().mockResolvedValue(undefined),
    lockDatabase: vi.fn().mockResolvedValue(undefined),
    getUnlockMethods: vi.fn().mockResolvedValue({ exists: true, legacyHeader: false, keyId: 'ab'.repeat(16), blockSize: 8192, isUnlocked: true, methods: [] }),
    replaceMaster: vi.fn().mockResolvedValue({ slotId: 'cd'.repeat(8), type: 'password', label: 'Password', createdAt: '', lastUsedAt: null, isMaster: true }),
    addSlot: vi.fn().mockResolvedValue({ slotId: 'ef'.repeat(8), type: 'passkey', label: 'Passkey', createdAt: '', lastUsedAt: null, isMaster: false }),
    removeSlot: vi.fn().mockResolvedValue(undefined),
    renameSlot: vi.fn().mockResolvedValue(undefined),
    recreateDatabase: vi.fn().mockResolvedValue(undefined),
    isEncryptionReady: vi.fn().mockResolvedValue(true),
    verifyMaster: vi.fn().mockResolvedValue(true),
    encryptArchive: vi.fn().mockResolvedValue(new Uint8Array([0xaa, 0xbb])),
    decryptArchive: vi.fn().mockResolvedValue(new Uint8Array()),
    onStatusChange: vi.fn(() => () => undefined),
    ...overrides,
  } as DatabaseWorkerTransport;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('DatabaseService transaction helpers', () => {
  it('creates a deterministic SHA-256 hash from the numeric account id and content fields', async () => {
    const hash = await DatabaseService.generateTransactionHashFromFields(
      baseTransaction.account_id,
      baseTransaction.date,
      baseTransaction.amount,
      baseTransaction.description
    );

    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    // Manual entry and CSV import both key on the numeric account id, so the
    // string form of the same id must hash identically.
    expect(hash).toBe(
      await DatabaseService.generateTransactionHashFromFields(
        String(baseTransaction.account_id),
        baseTransaction.date,
        baseTransaction.amount,
        baseTransaction.description
      )
    );
  });

  it('changes the hash when a variation seed is provided', async () => {
    const baseHash = await DatabaseService.generateTransactionHashFromFields(
      7,
      '2026-04-25',
      -42.5,
      'Hardware store purchase'
    );
    const variantHash = await DatabaseService.generateTransactionHashFromFields(
      7,
      '2026-04-25',
      -42.5,
      'Hardware store purchase',
      1
    );

    expect(variantHash).not.toBe(baseHash);
  });
});

describe('DatabaseService.addTransaction', () => {
  it('checks duplicates before inserting and returns the inserted id', async () => {
    const querySpy = vi.fn()
      .mockResolvedValueOnce([{ count: 0 }])
      .mockResolvedValueOnce([{ id: 42 }]);
    const service = new DatabaseService(
      createWorkerTransportStub({ query: querySpy })
    );

    const insertedId = await service.addTransaction(baseTransaction);
    const expectedHash = await DatabaseService.generateTransactionHashFromFields(
      baseTransaction.account_id,
      baseTransaction.date,
      baseTransaction.amount,
      baseTransaction.description
    );

    expect(insertedId).toBe('42');
    expect(querySpy).toHaveBeenNthCalledWith(
      1,
      TRANSACTION_QUERIES.CHECK_HASH_EXISTS,
      [expectedHash]
    );
    expect(querySpy).toHaveBeenNthCalledWith(
      2,
      TRANSACTION_QUERIES.CREATE,
      [
        baseTransaction.date,
        baseTransaction.amount,
        baseTransaction.description,
        null,
        baseTransaction.account_id,
        null,
        null,
        baseTransaction.company_id,
        null,
        null,
        baseTransaction.type,
        expectedHash,
      ]
    );
  });

  it('rejects duplicate transactions before insert', async () => {
    const querySpy = vi.fn().mockResolvedValueOnce([{ count: 1 }]);
    const service = new DatabaseService(
      createWorkerTransportStub({ query: querySpy })
    );

    await expect(service.addTransaction(baseTransaction)).rejects.toThrow(
      'Duplicate transaction detected'
    );
    expect(querySpy).toHaveBeenCalledTimes(1);
  });

  it('propagates worker query failures from the insert step', async () => {
    const querySpy = vi.fn()
      .mockResolvedValueOnce([{ count: 0 }])
      .mockRejectedValueOnce(new Error('Database operation timed out after 10000ms: query'));
    const service = new DatabaseService(
      createWorkerTransportStub({ query: querySpy })
    );

    await expect(service.addTransaction(baseTransaction)).rejects.toThrow(
      'Database operation timed out after 10000ms: query'
    );
  });
  
    it('updates a transaction comment without changing the imported description', async () => {
      const querySpy = vi.fn().mockResolvedValue([]);
      const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));
  
      await service.setTransactionComment(31, '  Needs receipt follow-up  ');
  
      expect(querySpy).toHaveBeenCalledWith(TRANSACTION_QUERIES.SET_COMMENT, ['Needs receipt follow-up', 31]);
    });
  

});

describe('DatabaseService lifecycle helpers', () => {
  it('tracks whether the database existed before initialization and only initializes once', async () => {
    const worker = createWorkerTransportStub();
    const service = new DatabaseService(worker);
    const databaseExistsSpy = vi
      .spyOn(service, 'databaseAlreadyExists')
      .mockResolvedValue(true);

    await service.initialize();
    await service.initialize();

    expect(service.dbExistsBeforeInit).toBe(true);
    expect(databaseExistsSpy).toHaveBeenCalledTimes(1);
    expect(worker.initialize).toHaveBeenCalledTimes(1);
  });

  it('delegates new database creation to the worker with the password and options', async () => {
    const worker = createWorkerTransportStub();
    const service = new DatabaseService(worker);
    vi.spyOn(service, 'initialize').mockResolvedValue(undefined);

    await service.createNewDatabase({ type: 'password', secret: 'hunter22!' }, { deferIndexes: true });

    expect(worker.createNewDatabase).toHaveBeenCalledWith(
      { master: { type: 'password', secret: 'hunter22!' }, restoreFrom: undefined },
      undefined,
      { deferIndexes: true }
    );
  });

  it('passes the archive root key and master slot through when restoring', async () => {
    const worker = createWorkerTransportStub();
    const service = new DatabaseService(worker);
    vi.spyOn(service, 'initialize').mockResolvedValue(undefined);
    const restoreFrom = { keyId: 'ab'.repeat(16), masterSlot: { type: 'recovery' } } as any;

    await service.createNewDatabase({ type: 'recovery', secret: new Uint8Array(16) }, {}, restoreFrom);

    expect(worker.createNewDatabase).toHaveBeenCalledWith(
      { master: { type: 'recovery', secret: new Uint8Array(16) }, restoreFrom },
      undefined,
      {}
    );
  });

  it('delegates unlocking to the worker with the unlock method', async () => {
    const worker = createWorkerTransportStub();
    const service = new DatabaseService(worker);
    vi.spyOn(service, 'initialize').mockResolvedValue(undefined);

    await service.unlockDatabase({ type: 'password', secret: 'hunter22!' });

    expect(worker.unlockDatabase).toHaveBeenCalledWith({ type: 'password', secret: 'hunter22!' });
  });

  it('propagates a wrong-password rejection from unlockDatabase', async () => {
    const worker = createWorkerTransportStub({
      unlockDatabase: vi.fn().mockRejectedValue(new Error('Incorrect password')),
    });
    const service = new DatabaseService(worker);
    vi.spyOn(service, 'initialize').mockResolvedValue(undefined);

    await expect(service.unlockDatabase({ type: 'password', secret: 'wrong-password' })).rejects.toThrow('Incorrect password');
  });

  it('delegates ensureIndexes to the worker transport', async () => {
    const worker = createWorkerTransportStub();
    const service = new DatabaseService(worker);

    await service.ensureIndexes();

    expect(worker.ensureIndexes).toHaveBeenCalledTimes(1);
  });

  it('delegates lockDatabase to the worker transport', async () => {
    const worker = createWorkerTransportStub();
    const service = new DatabaseService(worker);

    await service.lockDatabase();

    expect(worker.lockDatabase).toHaveBeenCalledTimes(1);
  });

  it('delegates replaceMaster to the worker transport', async () => {
    const worker = createWorkerTransportStub();
    const service = new DatabaseService(worker);
    const current = { type: 'password' as const, secret: 'old-password' };
    const next = { type: 'password' as const, secret: 'new-password' };

    const summary = await service.replaceMaster(current, next, 'Main');

    expect(worker.replaceMaster).toHaveBeenCalledWith(current, next, 'Main');
    expect(summary.isMaster).toBe(true);
  });

  it('delegates the key-slot management calls to the worker transport', async () => {
    const worker = createWorkerTransportStub();
    const service = new DatabaseService(worker);
    vi.spyOn(service, 'initialize').mockResolvedValue(undefined);
    const slot = {
      type: 'passkey' as const,
      secret: new Uint8Array(32),
      label: 'Laptop',
      kdf: { credentialId: 'abc', prfSalt: '00'.repeat(32), rpId: 'localhost' },
    };

    const methods = await service.getUnlockMethods();
    const added = await service.addSlot(slot);
    await service.removeSlot('ef'.repeat(8));
    await service.renameSlot('ef'.repeat(8), 'Desk');

    expect(methods.exists).toBe(true);
    expect(worker.addSlot).toHaveBeenCalledWith(slot);
    expect(added.type).toBe('passkey');
    expect(worker.removeSlot).toHaveBeenCalledWith('ef'.repeat(8));
    expect(worker.renameSlot).toHaveBeenCalledWith('ef'.repeat(8), 'Desk');
  });

  it('verifyMaster reports a worker failure as false', async () => {
    const worker = createWorkerTransportStub({ verifyMaster: vi.fn().mockRejectedValue(new Error('boom')) });
    const service = new DatabaseService(worker);

    expect(await service.verifyMaster({ type: 'password', secret: 'x' })).toBe(false);
    expect(await new DatabaseService(createWorkerTransportStub()).verifyMaster({ type: 'password', secret: 'x' })).toBe(true);
  });

  it('delegates clearAndRecreateDatabase to the worker\'s recreateDatabase', async () => {
    const worker = createWorkerTransportStub();
    const service = new DatabaseService(worker);

    await service.clearAndRecreateDatabase();

    expect(worker.recreateDatabase).toHaveBeenCalledTimes(1);
  });
});

describe('DatabaseService file operations', () => {
  /**
   * Builds a plain inner ZIP archive that can stand-in for the decrypted
   * payload returned by `workerService.decryptArchive` in mocked tests.
   */
  async function buildInnerArchive(data: number[] = [1, 2, 3, 4]) {
    const snapshot = {
      format: 'wa-sqlite-idb-batch-atomic-v1' as const,
      idbName: 'ptbudgetapp',
      exportedAt: '2026-05-27T12:00:00.000Z',
      metadata: [{ name: '/budget-app.db', fileSize: data.length, version: 1 }],
      blocks: [
        {
          path: '/budget-app.db',
          offset: 0,
          version: 1,
          data: Uint8Array.from(data),
        },
      ],
    };
    return createDatabaseArchive({
      snapshot,
      status: buildDatabaseStatusFile({
        exportedAt: snapshot.exportedAt,
        lastWriteTimestamp: snapshot.exportedAt,
        tableStats: { accounts: 1 },
        snapshot,
      }),
    });
  }

  /**
   * Builds a real encrypted envelope around `innerBytes` so that
   * `isEncryptedArchive` returns `true` for the result.
   */
  async function buildEncryptedEnvelope(innerBytes: Uint8Array) {
    const rootKey = keySlots.generateRootKey();
    const masterSlot = await keySlots.createSlot({ type: 'password', secret: 'test-password', kdf: { iterations: 1000 } }, rootKey);
    const archiveKey = await keySlots.deriveArchiveKey(rootKey);
    return workerEncryption.encryptArchive(innerBytes, { archiveKey, keyId: keySlots.generateKeyId(), masterSlot }, '2026-05-27T12:00:00.000Z');
  }

  it('reads the archive header (key id, master slot type) without decrypting', async () => {
    const encryptedBytes = await buildEncryptedEnvelope(await buildInnerArchive());
    const service = new DatabaseService(createWorkerTransportStub());

    const meta = service.getEncryptedArchiveMeta(encryptedBytes);

    expect(meta?.format).toBe('budget-tracker-encrypted-v2');
    expect(meta?.masterSlot.type).toBe('password');
    expect(service.getEncryptedArchiveMeta(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it('decrypts and passes the archive snapshot through to the worker', async () => {
    const innerBytes = await buildInnerArchive();
    const encryptedBytes = await buildEncryptedEnvelope(innerBytes);

    const importDatabaseSnapshot = vi.fn().mockResolvedValue({
      isSuccessful: true,
    });
    const decryptArchive = vi.fn().mockResolvedValue(innerBytes);
    const service = new DatabaseService(
      createWorkerTransportStub({ importDatabaseSnapshot, decryptArchive })
    );
    const file = {
      arrayBuffer: vi.fn().mockResolvedValue(encryptedBytes.buffer),
    } as unknown as File;

    await service.loadDatabaseFromFile(file);

    expect(decryptArchive).toHaveBeenCalled();
    expect(importDatabaseSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({
        format: 'wa-sqlite-idb-batch-atomic-v1',
        idbName: 'ptbudgetapp',
      })
    );
  });

  it('throws when loading a plain (unencrypted) archive file', async () => {
    const innerBytes = await buildInnerArchive([9, 9]);
    const service = new DatabaseService(createWorkerTransportStub());
    const file = {
      arrayBuffer: vi.fn().mockResolvedValue(innerBytes.buffer),
    } as unknown as File;

    await expect(service.loadDatabaseFromFile(file)).rejects.toThrow(
      'Unencrypted archives are no longer supported'
    );
  });

  it('throws the worker import error when loading a file fails', async () => {
    const innerBytes = await buildInnerArchive([9, 9]);
    const encryptedBytes = await buildEncryptedEnvelope(innerBytes);

    const importDatabaseSnapshot = vi.fn().mockResolvedValue({
      isSuccessful: false,
      sqlResponse: { error: 'Import payload is invalid' },
    });
    const decryptArchive = vi.fn().mockResolvedValue(innerBytes);
    const service = new DatabaseService(
      createWorkerTransportStub({ importDatabaseSnapshot, decryptArchive })
    );
    const file = {
      arrayBuffer: vi.fn().mockResolvedValue(encryptedBytes.buffer),
    } as unknown as File;

    await expect(service.loadDatabaseFromFile(file)).rejects.toThrow(
      'Import payload is invalid'
    );
  });

  it('importDatabaseArchiveData decrypts with the given options and imports the snapshot', async () => {
    const innerBytes = await buildInnerArchive();
    const encryptedBytes = await buildEncryptedEnvelope(innerBytes);
    const decryptArchive = vi.fn().mockResolvedValue(innerBytes);
    const importDatabaseSnapshot = vi.fn().mockResolvedValue({ isSuccessful: true });
    const service = new DatabaseService(
      createWorkerTransportStub({ decryptArchive, importDatabaseSnapshot })
    );

    await service.importDatabaseArchiveData(encryptedBytes, { adoptMasterSlot: true });

    expect(decryptArchive).toHaveBeenCalledWith(encryptedBytes, { adoptMasterSlot: true });
    expect(importDatabaseSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ format: 'wa-sqlite-idb-batch-atomic-v1', idbName: 'ptbudgetapp' })
    );
  });

  it('importDatabaseArchiveData refuses an unencrypted archive before reaching the worker', async () => {
    const decryptArchive = vi.fn();
    const importDatabaseSnapshot = vi.fn();
    const service = new DatabaseService(
      createWorkerTransportStub({ decryptArchive, importDatabaseSnapshot })
    );

    await expect(service.importDatabaseArchiveData(await buildInnerArchive())).rejects.toThrow(
      'Unencrypted archives are no longer supported'
    );
    expect(decryptArchive).not.toHaveBeenCalled();
    expect(importDatabaseSnapshot).not.toHaveBeenCalled();
  });

  it('importDatabaseArchiveData falls back to a generic error when the worker gives none', async () => {
    const innerBytes = await buildInnerArchive();
    const encryptedBytes = await buildEncryptedEnvelope(innerBytes);
    const service = new DatabaseService(
      createWorkerTransportStub({
        decryptArchive: vi.fn().mockResolvedValue(innerBytes),
        importDatabaseSnapshot: vi.fn().mockResolvedValue({ isSuccessful: false }),
      })
    );

    await expect(service.importDatabaseArchiveData(encryptedBytes)).rejects.toThrow(
      'Failed to import database archive'
    );
  });

  it('canDecryptArchive is true only when the worker opens the archive with that master', async () => {
    const encryptedBytes = await buildEncryptedEnvelope(await buildInnerArchive());
    const master = { type: 'password', secret: 'test-password' } as const;
    const decryptArchive = vi
      .fn()
      .mockResolvedValueOnce(new Uint8Array([1]))
      .mockRejectedValueOnce(new Error('wrong password'));
    const service = new DatabaseService(createWorkerTransportStub({ decryptArchive }));

    await expect(service.canDecryptArchive(encryptedBytes, master)).resolves.toBe(true);
    expect(decryptArchive).toHaveBeenLastCalledWith(encryptedBytes, { master });
    await expect(service.canDecryptArchive(encryptedBytes, master)).resolves.toBe(false);
  });

  it('canDecryptArchive is false for bytes that are not an encrypted archive, without asking the worker', async () => {
    const decryptArchive = vi.fn();
    const service = new DatabaseService(createWorkerTransportStub({ decryptArchive }));

    await expect(
      service.canDecryptArchive(await buildInnerArchive(), { type: 'password', secret: 'test-password' })
    ).resolves.toBe(false);
    expect(decryptArchive).not.toHaveBeenCalled();
  });

  it('getDatabaseStatus counts rows per table and takes the newest created_at/updated_at', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith('SELECT name FROM sqlite_master')) {
        return [{ name: 'accounts' }, { name: 'app_metadata' }, { name: 'notes' }];
      }
      if (sql.startsWith('SELECT COUNT(*)')) {
        return [{ count: sql.includes('"accounts"') ? 2 : 1 }];
      }
      if (sql === 'PRAGMA table_info("accounts")') {
        return [{ name: 'id' }, { name: 'created_at' }, { name: 'updated_at' }];
      }
      if (sql === 'PRAGMA table_info("app_metadata")') {
        return [{ name: 'key' }, { name: 'updated_at' }];
      }
      if (sql.startsWith('PRAGMA table_info')) {
        return [{ name: 'id' }, { name: 'body' }];
      }
      if (sql.includes('FROM "accounts"')) {
        return [{ created_at: '2026-03-01T00:00:00.000Z', updated_at: '2026-04-02T00:00:00.000Z' }];
      }
      if (sql.includes('FROM "app_metadata"')) {
        return [{ updated_at: '2026-05-03T00:00:00.000Z' }];
      }
      return [];
    });
    const service = new DatabaseService(createWorkerTransportStub({ query }));

    await expect(service.getDatabaseStatus()).resolves.toEqual({
      lastWriteTimestamp: '2026-05-03T00:00:00.000Z',
      tableStats: { accounts: 2, app_metadata: 1, notes: 1 },
    });
    // A table with neither timestamp column is never asked for one.
    expect(query.mock.calls.some(([sql]) => sql.includes('MAX(') && sql.includes('"notes"'))).toBe(false);
  });

  it('exports an encrypted archive whose inner ZIP contains the snapshot and dbstatus', async () => {
    // Capture the inner archive bytes that encryptArchive receives.
    let capturedInnerBytes: Uint8Array | null = null;
    const encryptArchiveMock = vi
      .fn()
      .mockImplementation(async (innerBytes: Uint8Array) => {
        capturedInnerBytes = innerBytes;
        return new Uint8Array([0xfe, 0xed]);
      });

    const service = new DatabaseService(
      createWorkerTransportStub({
        query: vi
          .fn()
          .mockResolvedValueOnce([{ name: 'accounts' }, { name: 'transactions' }])
          .mockResolvedValueOnce([{ count: 2 }])
          .mockResolvedValueOnce([{ count: 7 }]),
        exportDatabaseSnapshot: vi.fn().mockResolvedValue({
          format: 'wa-sqlite-idb-batch-atomic-v1',
          idbName: 'ptbudgetapp',
          exportedAt: '2026-05-27T12:00:00.000Z',
          metadata: [{ name: '/budget-app.db', fileSize: 12, version: 2 }],
          blocks: [
            {
              path: '/budget-app.db',
              offset: 0,
              version: 2,
              data: Uint8Array.from([8, 6, 7, 5, 3, 0, 9]),
            },
          ],
        }),
        encryptArchive: encryptArchiveMock,
      })
    );

    const result = await service.exportDatabase();

    expect(result).toBeInstanceOf(Uint8Array);
    expect(encryptArchiveMock).toHaveBeenCalled();

    // The inner archive (captured before encryption) must be a valid plain ZIP.
    expect(capturedInnerBytes).not.toBeNull();
    const parsed = await parseDatabaseArchive(capturedInnerBytes!);
    expect(parsed.status.tableStats).toEqual({ accounts: 2, transactions: 7 });
    expect(parsed.status.lastWriteTimestamp).toBeTruthy();
  });

  it('invokes onStage with exporting then encrypting, around the corresponding steps', async () => {
    const events: string[] = [];
    const exportDatabaseSnapshot = vi.fn().mockImplementation(async () => {
      events.push('exportDatabaseSnapshot:called');
      return {
        format: 'wa-sqlite-idb-batch-atomic-v1',
        idbName: 'ptbudgetapp',
        exportedAt: '2026-05-27T12:00:00.000Z',
        metadata: [{ name: '/budget-app.db', fileSize: 12, version: 2 }],
        blocks: [],
      };
    });
    const encryptArchive = vi.fn().mockImplementation(async () => {
      events.push('encryptArchive:called');
      return new Uint8Array([0xfe, 0xed]);
    });

    const service = new DatabaseService(
      createWorkerTransportStub({
        query: vi
          .fn()
          .mockResolvedValueOnce([{ name: 'accounts' }, { name: 'transactions' }])
          .mockResolvedValueOnce([{ count: 2 }])
          .mockResolvedValueOnce([{ count: 7 }]),
        exportDatabaseSnapshot,
        encryptArchive,
      })
    );

    const onStage = vi.fn((stage: string) => {
      events.push(`onStage:${stage}`);
    });

    await service.exportDatabase({ onStage });

    expect(onStage).toHaveBeenNthCalledWith(1, 'exporting');
    expect(onStage).toHaveBeenNthCalledWith(2, 'encrypting');
    expect(events).toEqual([
      'onStage:exporting',
      'exportDatabaseSnapshot:called',
      'onStage:encrypting',
      'encryptArchive:called',
    ]);
  });

  it('exports successfully when no onStage callback is provided', async () => {
    const service = new DatabaseService(
      createWorkerTransportStub({
        query: vi
          .fn()
          .mockResolvedValueOnce([{ name: 'accounts' }, { name: 'transactions' }])
          .mockResolvedValueOnce([{ count: 2 }])
          .mockResolvedValueOnce([{ count: 7 }]),
        exportDatabaseSnapshot: vi.fn().mockResolvedValue({
          format: 'wa-sqlite-idb-batch-atomic-v1',
          idbName: 'ptbudgetapp',
          exportedAt: '2026-05-27T12:00:00.000Z',
          metadata: [],
          blocks: [],
        }),
      })
    );

    await expect(service.exportDatabase()).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe('DatabaseService batch and import helpers', () => {
  it('reads transactions through the injected worker transport', async () => {
    const worker = createWorkerTransportStub({
      query: vi.fn().mockResolvedValue([transactionRow]),
    });
    const service = new DatabaseService(worker);

    await expect(service.getTransactions()).resolves.toEqual([
      expectedMappedTransaction,
    ]);
    expect(worker.query).toHaveBeenCalledWith(TRANSACTION_QUERIES.GET_ALL);
  });

  it('aggregates success and failure counts for transaction batches', async () => {
    const service = new DatabaseService(createWorkerTransportStub());
    vi.spyOn(service, 'addTransaction')
      .mockResolvedValueOnce('1')
      .mockRejectedValueOnce(new Error('Duplicate transaction detected'))
      .mockResolvedValueOnce('2');

    const result = await service.addTransactionsBatch([
      baseTransaction,
      { ...baseTransaction, description: 'Duplicate row' },
      { ...baseTransaction, description: 'Successful retry' },
    ]);

    expect(result).toEqual({
      success: 2,
      failed: 1,
      errors: ['Duplicate transaction detected'],
    });
  });

  it('inserts temp transactions in one batch and returns the row ids in order', async () => {
    const batchSpy = vi
      .spyOn(databaseWorkerService, 'batchQueryReturning')
      .mockResolvedValue([{ id: 101 }, { id: 102 }]);
    const service = new DatabaseService();

    const insertedIds = await service.insertIntoTempTable([
      baseTransaction,
      {
        ...baseTransaction,
        description: 'Imported airfare',
        transaction_hash: 'airfare-123',
        hash_variation_seed: 1,
      },
    ]);

    // Ordered ids are the contract: callers map each id back to its input row by position.
    expect(insertedIds).toEqual([101, 102]);
    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(batchSpy).toHaveBeenCalledWith(
      TRANSACTION_QUERIES.INSERT_TEMP_TRANSACTION_RETURNING_ID,
      [
        [
          baseTransaction.date,
          baseTransaction.amount,
          baseTransaction.description,
          null,
          baseTransaction.account_id,
          null,
          null,
          baseTransaction.company_id,
          null,
          null,
          baseTransaction.type,
          null,
          null,
          0,
        ],
        [
          baseTransaction.date,
          baseTransaction.amount,
          'Imported airfare',
          null,
          baseTransaction.account_id,
          null,
          null,
          baseTransaction.company_id,
          null,
          null,
          baseTransaction.type,
          'airfare-123',
          null,
          1,
        ],
      ]
    );
  });

  it('returns an empty id list without hitting the worker for no rows', async () => {
    const batchSpy = vi.spyOn(databaseWorkerService, 'batchQueryReturning');
    const service = new DatabaseService();

    await expect(service.insertIntoTempTable([])).resolves.toEqual([]);
    expect(batchSpy).not.toHaveBeenCalled();
  });

  it('returns the inserted row count after bulk import', async () => {
    vi.spyOn(databaseWorkerService, 'query')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ count: 3 }]);
    const service = new DatabaseService();

    await expect(service.bulkInsertFromTempTable()).resolves.toBe(3);
  });

  it('skips temp-table deletes when no ids are provided', async () => {
    const querySpy = vi
      .spyOn(databaseWorkerService, 'query')
      .mockResolvedValue([]);
    const service = new DatabaseService();

    await service.deleteFromTempTable([]);

    expect(querySpy).not.toHaveBeenCalled();
  });

  it('formats temp-table delete queries with the provided ids', async () => {
    const querySpy = vi
      .spyOn(databaseWorkerService, 'query')
      .mockResolvedValue([]);
    const service = new DatabaseService();

    await service.deleteFromTempTable([5, 7, 9]);

    expect(querySpy).toHaveBeenCalledWith(
      TRANSACTION_QUERIES.DELETE_TEMP_TRANSACTIONS_BY_IDS.replace(
        '__IDS__',
        '5,7,9'
      )
    );
  });

  it('updates temp transaction hashes one row at a time', async () => {
    const worker = createWorkerTransportStub({ query: vi.fn().mockResolvedValue([]) });
    const service = new DatabaseService(worker);

    await service.updateTempTransactionHashes([
      { tempId: 11, newHash: 'hash-a', variationSeed: 1 },
      { tempId: 12, newHash: 'hash-b', variationSeed: 2 },
    ]);

    expect(worker.query).toHaveBeenNthCalledWith(
      1,
      'UPDATE temp_import_transactions SET transaction_hash = ?, hash_variation_seed = ? WHERE id = ?',
      ['hash-a', 1, 11]
    );
    expect(worker.query).toHaveBeenNthCalledWith(
      2,
      'UPDATE temp_import_transactions SET transaction_hash = ?, hash_variation_seed = ? WHERE id = ?',
      ['hash-b', 2, 12]
    );
  });

  it('returns all stored transaction hashes', async () => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query').mockResolvedValue([
      { transaction_hash: 'hash-a' },
      { transaction_hash: 'hash-b' },
    ]);
    const service = new DatabaseService();

    await expect(service.getAllTransactionHashes()).resolves.toEqual([
      'hash-a',
      'hash-b',
    ]);
    expect(querySpy).toHaveBeenCalledWith(TRANSACTION_QUERIES.GET_ALL_HASHES);
  });

  it('checks duplicate transaction hashes from the temp import table', async () => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query').mockResolvedValue([
      { transaction_hash: 'dup-1' },
      { transaction_hash: 'dup-2' },
    ]);
    const service = new DatabaseService();

    await expect(service.checkDuplicateTransactions()).resolves.toEqual([
      'dup-1',
      'dup-2',
    ]);
    expect(querySpy).toHaveBeenCalledWith(
      TRANSACTION_QUERIES.CHECK_DUPLICATES_IN_TEMP
    );
  });

  it.each([
    {
      name: 'truncateImportTable',
      call: (service: DatabaseService) => service.truncateImportTable(),
    },
    {
      name: 'dropTempImportTable',
      call: (service: DatabaseService) => service.dropTempImportTable(),
    },
  ])('uses the temp-table truncate query for %s', async ({ call }) => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query').mockResolvedValue([]);
    const service = new DatabaseService();

    await call(service);

    expect(querySpy).toHaveBeenCalledWith(
      TRANSACTION_QUERIES.TRUNCATE_IMPORT_TABLE
    );
  });

  it('suppresses cleanup failures when dropping the temp import table', async () => {
    vi.spyOn(databaseWorkerService, 'query').mockRejectedValue(
      new Error('cleanup failed')
    );
    const service = new DatabaseService();

    await expect(service.dropTempImportTable()).resolves.toBeUndefined();
  });
});

describe('DatabaseService singleton-backed query wrappers', () => {
  it.each([
    {
      name: 'maps transaction rows from getTransactions',
      call: (service: DatabaseService) => service.getTransactions(),
      query: TRANSACTION_QUERIES.GET_ALL,
      parameters: undefined,
      response: [transactionRow],
      expected: [expectedMappedTransaction],
    },
    {
      name: 'maps transaction rows from getTransactionsByProject',
      call: (service: DatabaseService) => service.getTransactionsByProject(8),
      query: TRANSACTION_QUERIES.GET_BY_PROJECT,
      parameters: [8],
      response: [transactionRow],
      expected: [expectedMappedTransaction],
    },
    {
      name: 'maps transaction rows from getTransactionsByDateRange without type filtering',
      call: (service: DatabaseService) =>
        service.getTransactionsByDateRange('2026-04-01', '2026-04-30'),
      query: TRANSACTION_QUERIES.GET_BY_DATE_RANGE,
      parameters: ['2026-04-01', '2026-04-30'],
      response: [transactionRow],
      expected: [expectedMappedTransaction],
    },
    {
      name: 'maps category rows',
      call: (service: DatabaseService) => service.getCategories(),
      query: CATEGORY_QUERIES.GET_ALL,
      parameters: undefined,
      response: [categoryRow],
      expected: [categoryRow],
    },
    {
      name: 'maps company rows',
      call: (service: DatabaseService) => service.getCompanies(),
      query: COMPANY_QUERIES.GET_ALL,
      parameters: undefined,
      response: [companyRow],
      expected: [companyRow],
    },
    {
      name: 'maps account card rows',
      call: (service: DatabaseService) => service.getAccountCards(3),
      query: ACCOUNT_CARD_QUERIES.GET_BY_ACCOUNT_ID,
      parameters: [3],
      response: [accountCardRow],
      expected: [accountCardRow],
    },
    {
      name: 'maps project rows',
      call: (service: DatabaseService) => service.getProjects(),
      query: PROJECT_QUERIES.GET_ALL,
      parameters: undefined,
      response: [existingProject],
      expected: [existingProject],
    },
    {
      name: 'maps user rows',
      call: (service: DatabaseService) => service.getUsers(),
      query: USER_QUERIES.GET_ALL,
      parameters: undefined,
      response: [userRow],
      expected: [userRow],
    },
    {
      name: 'maps account rows filtered by owner',
      call: (service: DatabaseService) => service.getAccountsByUserId(7),
      query: ACCOUNT_QUERIES.GET_BY_USER_ID,
      parameters: [7],
      response: [accountRow],
      expected: [accountRow],
    },
    {
      name: 'passes custom SQL through unchanged',
      call: (service: DatabaseService) => service.executeCustomQuery('SELECT 42 as answer'),
      query: 'SELECT 42 as answer',
      parameters: undefined,
      response: [{ answer: 42 }],
      expected: [{ answer: 42 }],
    },
    {
      name: 'checks whether a transaction hash exists',
      call: (service: DatabaseService) =>
        service.checkTransactionHashExists('known-hash'),
      query: TRANSACTION_QUERIES.CHECK_HASH_EXISTS,
      parameters: ['known-hash'],
      response: [{ count: 1 }],
      expected: true,
    },
  ])('$name', async ({ call, expected, parameters, query, response }) => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query').mockResolvedValue(response);
    const service = new DatabaseService();

    await expect(call(service)).resolves.toEqual(expected);
    if (parameters === undefined) {
      expect(querySpy).toHaveBeenCalledWith(query);
    } else {
      expect(querySpy).toHaveBeenCalledWith(query, parameters);
    }
  });

  it('maps account rows and attaches each account its cards, without the full number', async () => {
    const otherAccountRow: Account = { ...accountRow, id: 4, name: 'Checking', type: 'checking' };
    const querySpy = vi.spyOn(databaseWorkerService, 'query')
      .mockResolvedValueOnce([accountRow, otherAccountRow])
      .mockResolvedValueOnce([
        { ...accountCardRow, full_number: '4111111111114242', user_display_name: 'Pat Doe' },
        { id: 23, account_id: 3, last_four: '9001', nickname: null, user_id: null, created_at: '2026-03-03T00:00:00.000Z' },
      ]);
    const service = new DatabaseService();

    const accounts = await service.getAccounts();

    expect(querySpy).toHaveBeenNthCalledWith(1, ACCOUNT_QUERIES.GET_ALL);
    expect(querySpy).toHaveBeenNthCalledWith(2, ACCOUNT_CARD_QUERIES.GET_ALL);
    expect(accounts).toEqual([
      {
        ...accountRow,
        cards: [
          {
            id: 22,
            account_id: 3,
            last_four: '4242',
            nickname: 'Daily card',
            user_id: 7,
            created_at: '2026-02-02T00:00:00.000Z',
            user_display_name: 'Pat Doe',
          },
          {
            id: 23,
            account_id: 3,
            last_four: '9001',
            nickname: null,
            user_id: null,
            created_at: '2026-03-03T00:00:00.000Z',
            user_display_name: undefined,
          },
        ],
      },
      { ...otherAccountRow, cards: [] },
    ]);
    expect(accounts[0].cards?.[0]).not.toHaveProperty('full_number');
    expect(ACCOUNT_CARD_QUERIES.GET_ALL).not.toContain('full_number');
  });

  it('uses the type-filtered date range query when a type is provided', async () => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query').mockResolvedValue([
      transactionRow,
    ]);
    const service = new DatabaseService();

    await expect(
      service.getTransactionsByDateRange('2026-04-01', '2026-04-30', 'expense')
    ).resolves.toEqual([expectedMappedTransaction]);
    expect(querySpy).toHaveBeenCalledWith(
      TRANSACTION_QUERIES.GET_BY_DATE_RANGE_AND_TYPE,
      ['2026-04-01', '2026-04-30', 'expense']
    );
  });

  it('returns the matched company row or null when finding by name', async () => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query')
      .mockResolvedValueOnce([companyRow])
      .mockResolvedValueOnce([]);
    const service = new DatabaseService();

    await expect(service.findCompanyByName('Acme Plumbing')).resolves.toEqual(
      companyRow
    );
    await expect(service.findCompanyByName('Missing Vendor')).resolves.toBeNull();
    expect(querySpy).toHaveBeenNthCalledWith(
      1,
      COMPANY_QUERIES.FIND_BY_NAME,
      ['Acme Plumbing']
    );
    expect(querySpy).toHaveBeenNthCalledWith(
      2,
      COMPANY_QUERIES.FIND_BY_NAME,
      ['Missing Vendor']
    );
  });

  it('returns the matched project row or null when loading a project by id', async () => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query')
      .mockResolvedValueOnce([existingProject])
      .mockResolvedValueOnce([]);
    const service = new DatabaseService();

    await expect(service.getProjectById(existingProject.id)).resolves.toEqual(
      existingProject
    );
    await expect(service.getProjectById(404)).resolves.toBeNull();
    expect(querySpy).toHaveBeenNthCalledWith(
      1,
      PROJECT_QUERIES.GET_BY_ID,
      [existingProject.id]
    );
    expect(querySpy).toHaveBeenNthCalledWith(2, PROJECT_QUERIES.GET_BY_ID, [404]);
  });

  it('maps project cost summaries and falls back to zeroes when no row exists', async () => {
    vi.spyOn(databaseWorkerService, 'query')
      .mockResolvedValueOnce([
        { estimated_cost: 5000, actual_cost: 1250, transactions_total: 830.45 },
      ])
      .mockResolvedValueOnce([]);
    const service = new DatabaseService();

    await expect(service.getProjectCosts(existingProject.id)).resolves.toEqual({
      estimated: 5000,
      actual: 1250,
      transactions_total: 830.45,
    });
    await expect(service.getProjectCosts(999)).resolves.toEqual({
      estimated: 0,
      actual: 0,
      transactions_total: 0,
    });
  });

  it('maps analytics results into chart-friendly structures', async () => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query')
      .mockResolvedValueOnce([
        { category_id: 9, category_name: 'Salary', total: 3500, color: '#00ff00' },
      ])
      .mockResolvedValueOnce([
        { category_id: 4, category_name: 'Travel', total: 125.5, color: '#ffaa00' },
      ])
      .mockResolvedValueOnce([
        { month: '2026-03', income: 5000, expense: 1200 },
        { month: '2026-04', income: null, expense: undefined },
      ]);
    const service = new DatabaseService();

    await expect(
      service.getSpendingByCategory('2026-04-01', '2026-04-30')
    ).resolves.toEqual([
      {
        category_id: '9',
        category_name: 'Salary',
        total: 3500,
        color: '#00ff00',
      },
    ]);
    await expect(
      service.getIncomeByCategory('2026-04-01', '2026-04-30')
    ).resolves.toEqual([
      {
        category_id: '4',
        category_name: 'Travel',
        total: 125.5,
        color: '#ffaa00',
      },
    ]);
    await expect(service.getMonthlyTrends(2)).resolves.toEqual([
      { month: '2026-03', income: 5000, expense: 1200 },
      { month: '2026-04', income: 0, expense: 0 },
    ]);
    expect(querySpy).toHaveBeenNthCalledWith(
      1,
      ANALYTICS_QUERIES.SPENDING_BY_CATEGORY,
      ['2026-04-01', '2026-04-30']
    );
    expect(querySpy).toHaveBeenNthCalledWith(
      2,
      ANALYTICS_QUERIES.INCOME_BY_CATEGORY,
      ['2026-04-01', '2026-04-30']
    );
    expect(querySpy).toHaveBeenNthCalledWith(
      3,
      ANALYTICS_QUERIES.MONTHLY_TRENDS,
      [2]
    );
  });
});

describe('DatabaseService singleton-backed mutation wrappers', () => {
  it.each([
    {
      name: 'adds a category with default color and type',
      call: (service: DatabaseService) =>
        service.addCategory({ name: 'Groceries', color: '', type: 'expense' }),
      query: CATEGORY_QUERIES.CREATE,
      parameters: ['Groceries', '#1976d2', 'expense'],
      response: [{ id: 51 }],
      expected: 51,
    },
    {
      name: 'adds a company by name',
      call: (service: DatabaseService) => service.addCompany('Fresh Paint LLC'),
      query: COMPANY_QUERIES.CREATE,
      parameters: ['Fresh Paint LLC'],
      response: [{ id: 52 }],
      expected: 52,
    },
    {
      name: 'deletes an account by id',
      call: (service: DatabaseService) => service.deleteAccount(53),
      query: ACCOUNT_QUERIES.DELETE,
      parameters: [53],
      response: [],
      expected: undefined,
    },
    {
      name: 'updates an account with schema defaults for omitted optional fields',
      call: (service: DatabaseService) =>
        service.updateAccount(53, { name: 'Renamed Checking', type: 'savings', ownership: 'joint' }),
      query: ACCOUNT_QUERIES.UPDATE,
      parameters: ['Renamed Checking', 'savings', 'joint', null, 0, null, null, 1, 'USD', 53],
      response: [],
      expected: undefined,
    },
    {
      name: 'adds an account card with optional values normalized',
      call: (service: DatabaseService) =>
        service.addAccountCard({
          account_id: 3,
          last_four: '1111',
          nickname: '',
          user_id: null,
        }),
      query: ACCOUNT_CARD_QUERIES.CREATE,
      parameters: [3, '1111', null, null, null],
      response: [{ id: 54 }],
      expected: 54,
    },
    {
      name: 'updates account card metadata including the full number',
      call: (service: DatabaseService) =>
        service.updateAccountCard(54, {
          last_four: '2222',
          full_number: '411111112222',
          nickname: 'Travel card',
          user_id: 7,
        }),
      query: ACCOUNT_CARD_QUERIES.UPDATE,
      parameters: ['2222', '411111112222', 'Travel card', 7, 54],
      response: [],
      expected: undefined,
    },
    {
      name: 'deletes an account card by id',
      call: (service: DatabaseService) => service.deleteAccountCard(54),
      query: ACCOUNT_CARD_QUERIES.DELETE,
      parameters: [54],
      response: [],
      expected: undefined,
    },
    {
      name: 'adds a project with default nullable fields',
      call: (service: DatabaseService) =>
        service.addProject({
          name: 'Garage Upgrade',
          company_name: 'Acme Builders',
          contact_details: 'sales@acme.example',
          project_category: 'other',
          status: 'planning',
          start_date: null,
          end_date: null,
          estimated_cost: null,
          actual_cost: null,
          notes: null,
        }),
      query: PROJECT_QUERIES.CREATE,
      parameters: [
        'Garage Upgrade',
        'Acme Builders',
        'sales@acme.example',
        'other',
        'planning',
        null,
        null,
        0,
        0,
        null,
        null,
        null,
        null,
      ],
      response: [{ id: 56 }],
      expected: 56,
    },
    {
      name: 'deletes a project by id',
      call: (service: DatabaseService) => service.deleteProject(56),
      query: PROJECT_QUERIES.DELETE,
      parameters: [56],
      response: [],
      expected: undefined,
    },
    {
      name: 'adds a user by display name',
      call: (service: DatabaseService) =>
        service.addUser({ display_name: 'Jordan Smith' }),
      query: USER_QUERIES.CREATE,
      parameters: ['Jordan Smith', 0],
      response: [{ id: 57 }],
      expected: 57,
    },
    {
      name: 'updates a user display name',
      call: (service: DatabaseService) =>
        service.updateUser(57, { display_name: 'Jordan S.' }),
      query: USER_QUERIES.UPDATE,
      parameters: ['Jordan S.', 57],
      response: [],
      expected: undefined,
    },
    {
      name: 'deletes a user by id',
      call: (service: DatabaseService) => service.deleteUser(57),
      query: USER_QUERIES.DELETE,
      parameters: [57],
      response: [],
      expected: undefined,
    },
  ])('$name', async ({ call, expected, parameters, query, response }) => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query').mockResolvedValue(response);
    const service = new DatabaseService();

    await expect(call(service)).resolves.toEqual(expected);
    if (parameters === undefined) {
      expect(querySpy).toHaveBeenCalledWith(query);
    } else {
      expect(querySpy).toHaveBeenCalledWith(query, parameters);
    }
  });

  it('gets a user by id or returns null when the user is missing', async () => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query')
      .mockResolvedValueOnce([userRow])
      .mockResolvedValueOnce([]);
    const service = new DatabaseService();

    await expect(service.getUserById(7)).resolves.toEqual(userRow);
    await expect(service.getUserById(404)).resolves.toBeNull();
    expect(querySpy).toHaveBeenNthCalledWith(1, USER_QUERIES.GET_BY_ID, [7]);
    expect(querySpy).toHaveBeenNthCalledWith(2, USER_QUERIES.GET_BY_ID, [404]);
  });

  it('finds accounts by card last four digits', async () => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query').mockResolvedValue([
      accountRow,
    ]);
    const service = new DatabaseService();

    await expect(service.findAccountsByLastFour('4242')).resolves.toEqual([
      accountRow,
    ]);
    expect(querySpy).toHaveBeenCalledWith(
      ACCOUNT_CARD_QUERIES.FIND_ACCOUNT_BY_LAST_FOUR,
      ['4242']
    );
  });

  it('finds accounts by card full number', async () => {
    const querySpy = vi.spyOn(databaseWorkerService, 'query').mockResolvedValue([
      accountRow,
    ]);
    const service = new DatabaseService();

    await expect(service.findAccountsByFullNumber('411111114242')).resolves.toEqual([
      accountRow,
    ]);
    expect(querySpy).toHaveBeenCalledWith(
      ACCOUNT_CARD_QUERIES.FIND_ACCOUNT_BY_FULL_NUMBER,
      ['411111114242']
    );
  });

  it('translates a full_number UNIQUE violation into a friendly error distinct from a last-four violation', async () => {
    const service = new DatabaseService();

    vi.spyOn(databaseWorkerService, 'query').mockRejectedValueOnce(
      new Error('UNIQUE constraint failed: account_cards.full_number')
    );
    await expect(
      service.addAccountCard({ account_id: 3, last_four: '1111', full_number: '411111111111', user_id: null })
    ).rejects.toThrow('This card number is already registered to a different card.');

    vi.spyOn(databaseWorkerService, 'query').mockRejectedValueOnce(
      new Error('UNIQUE constraint failed: account_cards.account_id, account_cards.last_four')
    );
    await expect(
      service.addAccountCard({ account_id: 3, last_four: '1111', user_id: null })
    ).rejects.toThrow('This account already has a card with that last four.');
  });
});

describe('DatabaseService budget income calculations', () => {
  it('adds multiple expected income sources and reads linked actual income from income-typed rows', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      switch (sql) {
        case BUDGET_PLAN_QUERIES.GET_ALL_PLANS:
          return [{ id: 1, effective_month: '2026-07', total_amount: 2000, notes: null, created_at: 'now', updated_at: 'now' }];
        case BUDGET_PLAN_QUERIES.GET_ALL_PLAN_CATEGORIES:
          return [{ id: 1, plan_id: 1, category_id: 2, amount: 500, created_at: 'now', updated_at: 'now', category_name: 'Groceries', category_color: '#43A047' }];
        case BUDGET_PLAN_QUERIES.ACTUAL_EXPENSES_BY_MONTH_CATEGORY:
        case BUDGET_FUND_QUERIES.LINKED_PROJECTS:
        case BUDGET_FUND_QUERIES.LINKED_TRIPS:
        case BUDGET_FUND_QUERIES.FUND_LINKED_SPEND_BY_MONTH_CATEGORY:
          return [];
        case BUDGET_PLAN_QUERIES.ACTUAL_INCOME_LINKED_BY_MONTH:
          // Income is decided by transactions.type alone: card payments and
          // merchant credits on credit accounts are typed transfer / refund.
          expect(sql).toContain("t.type = 'income' AND t.is_excluded = 0");
          expect(sql).not.toContain("a.type != 'credit'");
          return [{ month: '2026-07', total: 3200 }];
        case INCOME_SOURCE_QUERIES.GET_ALL:
          return [
            { id: 1, name: 'Salary', kind: 'recurring_salary', account_id: null, amount: 3000, frequency: 'monthly', start_date: null, end_date: null, is_active: 1, notes: null, created_at: 'now', updated_at: 'now', account_name: null },
            { id: 2, name: 'Side account', kind: 'linked_account', account_id: 4, amount: 600, frequency: 'monthly', start_date: null, end_date: null, is_active: 1, notes: null, created_at: 'now', updated_at: 'now', account_name: 'Checking' },
          ];
        default:
          throw new Error(`Unexpected SQL: ${sql}`);
      }
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const status = await service.getBudgetStatus({ type: 'month', key: '2026-07' });

    expect(status.expectedIncome).toBe(3600);
    expect(status.actualLinkedIncome).toBe(3200);
  });

  it('counts income sources that started before the selected year across all year months', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      switch (sql) {
        case BUDGET_PLAN_QUERIES.GET_ALL_PLANS:
        case BUDGET_PLAN_QUERIES.GET_ALL_PLAN_CATEGORIES:
        case BUDGET_PLAN_QUERIES.ACTUAL_EXPENSES_BY_MONTH_CATEGORY:
        case BUDGET_PLAN_QUERIES.ACTUAL_INCOME_LINKED_BY_MONTH:
        case BUDGET_FUND_QUERIES.LINKED_PROJECTS:
        case BUDGET_FUND_QUERIES.LINKED_TRIPS:
        case BUDGET_FUND_QUERIES.FUND_LINKED_SPEND_BY_MONTH_CATEGORY:
          return [];
        case INCOME_SOURCE_QUERIES.GET_ALL:
          return [
            { id: 1, name: 'Company draw', kind: 'recurring_salary', account_id: null, amount: 5000, frequency: 'monthly', start_date: '2023-03-01', end_date: null, is_active: 1, notes: null, created_at: 'now', updated_at: 'now', account_name: null },
          ];
        default:
          throw new Error(`Unexpected SQL: ${sql}`);
      }
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const status = await service.getBudgetStatus({ type: 'year', key: '2026' });

    expect(status.months).toHaveLength(12);
    expect(status.expectedIncome).toBe(60000);
  });
});

/** What the estimate of uncovered pay reads besides the sources (src/lib/incomeEstimates.ts). */
const UNCOVERED_INCOME_QUERIES = new Set<string>([
  INCOME_SOURCE_QUERIES.GET_ALL_SPLITS,
  INCOME_SOURCE_QUERIES.GET_ALL_RULES,
  INCOME_SOURCE_QUERIES.ACCOUNT_DATA_THROUGH,
  INCOME_SOURCE_QUERIES.INCOME_BY_ACCOUNT_DAY,
  INCOME_SOURCE_QUERIES.GET_ALL_DEPOSITS,
]);

describe('DatabaseService dashboard income summaries', () => {
  it('estimates the configured income while no account data covers it', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('as transaction_count')) {
        expect(sql).toContain("t.type = 'income' AND t.is_excluded = 0 THEN t.amount");
        return [{ transaction_count: 0, total_income: 0, total_expenses: 1250 }];
      }
      if (sql === INCOME_SOURCE_QUERIES.GET_ALL) {
        return [
          { id: 1, name: 'Owner draw', kind: 'recurring_salary', account_id: null, amount: 5000, frequency: 'monthly', start_date: '2023-03-01', end_date: null, is_active: 1, notes: null, created_at: 'now', updated_at: 'now', account_name: null },
          { id: 2, name: 'Consulting', kind: 'linked_account', account_id: 4, amount: 2000, frequency: 'monthly', start_date: '2023-03-01', end_date: null, is_active: 1, notes: null, created_at: 'now', updated_at: 'now', account_name: 'Checking' },
        ];
      }
      if (UNCOVERED_INCOME_QUERIES.has(sql)) return [];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const summary = await service.getDashboardSummary('2026-01-01', '2026-12-31');

    expect(summary.totalIncome).toBe(84000);
    expect(summary.estimatedIncome).toBe(84000);
    expect(summary.totalExpenses).toBe(1250);
    expect(summary.netIncome).toBe(82750);
  });

  it('only includes configured income in a week when the recurrence date falls inside that week', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('as transaction_count')) {
        return [{ transaction_count: 0, total_income: 0, total_expenses: 0 }];
      }
      if (sql === INCOME_SOURCE_QUERIES.GET_ALL) {
        return [
          { id: 1, name: 'Owner draw', kind: 'recurring_salary', account_id: null, amount: 5000, frequency: 'monthly', start_date: '2023-03-15', end_date: null, is_active: 1, notes: null, created_at: 'now', updated_at: 'now', account_name: null },
        ];
      }
      if (UNCOVERED_INCOME_QUERIES.has(sql)) return [];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await expect(service.getDashboardSummary('2026-07-01', '2026-07-07')).resolves.toMatchObject({
      totalIncome: 0,
      netIncome: 0,
    });
    await expect(service.getDashboardSummary('2026-07-12', '2026-07-18')).resolves.toMatchObject({
      totalIncome: 5000,
      netIncome: 5000,
    });
  });

  it('counts weekly configured income occurrences inside a week span', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('as transaction_count')) {
        return [{ transaction_count: 0, total_income: 0, total_expenses: 0 }];
      }
      if (sql === INCOME_SOURCE_QUERIES.GET_ALL) {
        return [
          { id: 1, name: 'Weekly draw', kind: 'recurring_salary', account_id: null, amount: 1200, frequency: 'weekly', start_date: '2023-03-03', end_date: null, is_active: 1, notes: null, created_at: 'now', updated_at: 'now', account_name: null },
        ];
      }
      if (UNCOVERED_INCOME_QUERIES.has(sql)) return [];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const summary = await service.getDashboardSummary('2026-07-05', '2026-07-12');

    expect(summary.totalIncome).toBe(1200);
    expect(summary.netIncome).toBe(1200);
  });

  it('counts only what arrived where the imported data covers the payday, even when it is less than expected', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('as transaction_count')) {
        return [{ transaction_count: 3, total_income: 3200, total_expenses: 1000 }];
      }
      if (sql === INCOME_SOURCE_QUERIES.GET_ALL) {
        return [
          { id: 1, name: 'Owner draw', kind: 'recurring_salary', account_id: null, amount: 5000, frequency: 'monthly', start_date: '2026-01-01', end_date: null, is_active: 1, notes: null, created_at: 'now', updated_at: 'now', account_name: null },
        ];
      }
      if (sql === INCOME_SOURCE_QUERIES.ACCOUNT_DATA_THROUGH) {
        return [{ account_id: 4, account_type: 'checking', first_date: '2025-12-01', latest_transaction_date: '2026-02-10', stated_through: null }];
      }
      if (UNCOVERED_INCOME_QUERIES.has(sql)) return [];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const summary = await service.getDashboardSummary('2026-01-01', '2026-01-31');

    expect(summary.totalIncome).toBe(3200);
    expect(summary.estimatedIncome).toBe(0);
    expect(summary.netIncome).toBe(2200);
  });

  it('marks estimated income in the source, trend and account-analysis charts', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes("COALESCE(c.id, 'uncategorized')") && sql.includes("t.type IN ('expense', 'refund')") && !sql.includes('strftime')) {
        return [];
      }
      if (sql.includes('COALESCE(comp.name') && sql.includes('mr.service_name')) {
        expect(sql).toContain('tsl.transaction_id = t.id');
        expect(sql).not.toContain('rs.company_id = comp.id');
        return [
          { company_id: 12, company_name: 'StreamHouse', service_name: 'Streaming', total: 49.99 },
        ];
      }
      if (sql.includes('rs.id as series_id') && sql.includes('transaction_series_links')) {
        return [
          { series_id: 3, series_name: 'StreamHouse', kind: 'subscription', total: 49.99 },
        ];
      }
      if (sql.includes('a.id as account_id') && sql.includes("t.type = 'income' AND t.is_excluded = 0 AND t.date BETWEEN")) {
        return [];
      }
      if (sql.includes("strftime('%Y-%m', t.date) as month") && sql.includes('as expense')) {
        return [
          { month: '2026-07', income: 0, expense: 2500 },
        ];
      }
      if (sql.includes("COALESCE(c.id, 'uncategorized')") && sql.includes("strftime('%Y-%m', t.date) as month")) {
        return [];
      }
      if (sql.includes('as committed') && sql.includes('as discretionary')) {
        return [];
      }
      if (sql === SUBSCRIPTION_QUERIES.GET_ACTIVE_SERIES) {
        return [];
      }
      if (sql.includes('as user_display_name') && sql.includes('as expenses')) {
        expect(sql).toContain("t.type = 'income' AND t.is_excluded = 0 THEN t.amount");
        expect(sql).toContain('GROUP BY COALESCE(card.user_id, a.owner_user_id)');
        return [
          { user_id: 1, user_display_name: 'Pat', income: 0, expenses: 1250 },
        ];
      }
      if (sql === INCOME_SOURCE_QUERIES.GET_ALL) {
        return [
          { id: 1, name: 'Owner draw', kind: 'recurring_salary', account_id: null, amount: 5000, frequency: 'monthly', start_date: '2023-03-15', end_date: null, is_active: 1, notes: null, created_at: 'now', updated_at: 'now', account_name: null, owner_display_name: null },
          { id: 2, name: 'Consulting deposits', kind: 'linked_account', account_id: 4, amount: 1000, frequency: 'monthly', start_date: '2023-03-10', end_date: null, is_active: 1, notes: null, created_at: 'now', updated_at: 'now', account_name: 'Checking', owner_display_name: 'Pat' },
        ];
      }
      if (UNCOVERED_INCOME_QUERIES.has(sql)) return [];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const chartData = await service.getChartData('2026-07-01', '2026-07-31');

    expect(chartData.spendingByCompany).toEqual([
      expect.objectContaining({ id: '12-Streaming', label: 'StreamHouse - Streaming', value: 49.99 }),
    ]);
    expect(chartData.spendingByRecurring).toEqual([
      expect.objectContaining({ id: 3, label: 'StreamHouse (Subscription)', value: 49.99 }),
    ]);
    expect(chartData.incomeBySource).toEqual([
      expect.objectContaining({ id: 'income-source-1', label: 'Owner draw', value: 5000, color: '#2e7d32', estimated: true }),
      expect.objectContaining({ id: 'income-source-2', label: 'Checking - Consulting deposits', value: 1000, color: '#ed6c02', estimated: true }),
    ]);
    expect(chartData.trends.months).toContain('2026-07');
    expect(chartData.trends.income[chartData.trends.months.indexOf('2026-07')]).toBe(6000);
    expect(chartData.trends.estimatedIncome[chartData.trends.months.indexOf('2026-07')]).toBe(6000);
    expect(chartData.accountAnalysis).toEqual({
      accountNames: ['Owner draw', 'Pat'],
      income: [5000, 1000],
      estimatedIncome: [5000, 1000],
      expenses: [0, 1250],
    });
  });
});

describe('DatabaseService chart analytics extensions', () => {
  /**
   * Dispatches the queries getChartData fans out, so each test only supplies the
   * rows it actually cares about. SPENDING_BY_CATEGORY runs twice — once for the
   * selected range and once for the comparison window — so it dispatches on params.
   */
  function createChartQueryStub(rows: {
    currentSpending?: any[];
    previousSpending?: any[];
    monthCategory?: any[];
    committed?: any[];
    trends?: any[];
    activeSeries?: any[];
    currentStart?: string;
  } = {}) {
    const currentStart = rows.currentStart ?? '2026-07-01';
    return vi.fn().mockImplementation(async (sql: string, params: any[] = []) => {
      if (sql.includes("COALESCE(c.id, 'uncategorized')") && sql.includes("t.type IN ('expense', 'refund')") && !sql.includes('strftime')) {
        return params[0] === currentStart ? (rows.currentSpending ?? []) : (rows.previousSpending ?? []);
      }
      if (sql.includes("COALESCE(c.id, 'uncategorized')") && sql.includes("strftime('%Y-%m', t.date) as month")) {
        return rows.monthCategory ?? [];
      }
      if (sql.includes('as committed') && sql.includes('as discretionary')) {
        return rows.committed ?? [];
      }
      if (sql.includes("strftime('%Y-%m', t.date) as month") && sql.includes('as expense')) {
        return rows.trends ?? [];
      }
      if (sql === SUBSCRIPTION_QUERIES.GET_ACTIVE_SERIES) {
        return rows.activeSeries ?? [];
      }
      if (sql === INCOME_SOURCE_QUERIES.GET_ALL) {
        return [];
      }
      // Company / recurring-series / income-by-source / account-analysis panels.
      return [];
    });
  }

  it('pivots month x category spend onto the shared trend month axis, padding gaps with zero', async () => {
    const querySpy = createChartQueryStub({
      trends: [
        { month: '2026-05', income: 0, expense: 100 },
        { month: '2026-06', income: 0, expense: 80 },
        { month: '2026-07', income: 0, expense: 150 },
      ],
      monthCategory: [
        { month: '2026-05', category_id: 1, category_name: 'Groceries', color: '#111', total: 100 },
        { month: '2026-07', category_id: 1, category_name: 'Groceries', color: '#111', total: 150 },
        { month: '2026-06', category_id: 2, category_name: 'Dining', color: '#222', total: 80 },
      ],
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const chartData = await service.getChartData('2026-07-01', '2026-07-31');

    expect(chartData.categoryTrends.months).toEqual(['2026-05', '2026-06', '2026-07']);
    expect(chartData.categoryTrends.series).toEqual([
      { id: 1, label: 'Groceries', color: '#111', data: [100, 0, 150] },
      { id: 2, label: 'Dining', color: '#222', data: [0, 80, 0] },
    ]);
  });

  it('collapses category trend series beyond the top eight into an Other series', async () => {
    const monthCategory = Array.from({ length: 10 }, (_, index) => ({
      month: '2026-07',
      category_id: index + 1,
      category_name: `Category ${index + 1}`,
      color: '#123456',
      // Descending totals so ranking is unambiguous: 100, 90, ... 10.
      total: (10 - index) * 10,
    }));
    const querySpy = createChartQueryStub({
      trends: [{ month: '2026-07', income: 0, expense: 550 }],
      monthCategory,
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const chartData = await service.getChartData('2026-07-01', '2026-07-31');

    expect(chartData.categoryTrends.series).toHaveLength(9);
    const other = chartData.categoryTrends.series[8];
    expect(other.label).toBe('Other');
    expect(other.id).toBe('other');
    // The two smallest categories: 20 + 10.
    expect(other.data).toEqual([30]);
  });

  it('keeps uncategorized spending out of the Other trend series, so it can be hidden', async () => {
    const monthCategory = Array.from({ length: 11 }, (_, index) => ({
      month: '2026-07',
      category_id: index === 10 ? null : index + 1,
      category_name: index === 10 ? null : `Category ${index + 1}`,
      color: '#123456',
      total: index === 10 ? 5 : (10 - index) * 10,
    }));
    const querySpy = createChartQueryStub({ trends: [{ month: '2026-07', income: 0, expense: 555 }], monthCategory });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const { categoryTrends } = await service.getChartData('2026-07-01', '2026-07-31');

    expect(categoryTrends.series.find((series) => series.id === 'uncategorized')?.data).toEqual([5]);
    expect(categoryTrends.series.find((series) => series.id === 'other')?.data).toEqual([30]);
  });

  it('aligns committed and discretionary monthly totals to the trend months', async () => {
    const querySpy = createChartQueryStub({
      trends: [
        { month: '2026-06', income: 0, expense: 400 },
        { month: '2026-07', income: 0, expense: 300 },
      ],
      committed: [{ month: '2026-07', committed: 120, discretionary: 180 }],
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const chartData = await service.getChartData('2026-07-01', '2026-07-31');

    expect(chartData.committedSplit).toEqual({
      months: ['2026-06', '2026-07'],
      committed: [0, 120],
      discretionary: [0, 180],
    });
  });

  it('queries the preceding equal-length window for the category comparison', async () => {
    const querySpy = createChartQueryStub({ currentStart: '2026-07-01' });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const chartData = await service.getChartData('2026-07-01', '2026-07-31');

    // July is 31 days, so the comparison window is the 31 days ending 2026-06-30.
    expect(chartData.comparisonPeriodLabel).toBe('previous 31 days');
    const comparisonCall = querySpy.mock.calls.find(
      (call: any[]) =>
        typeof call[0] === 'string' &&
        call[0].includes("COALESCE(c.id, 'uncategorized')") &&
        !call[0].includes('strftime') &&
        call[1]?.[0] === '2026-05-31'
    );
    expect(comparisonCall?.[1]).toEqual(['2026-05-31', '2026-06-30']);
  });

  it('builds category deltas from both windows and sorts by absolute change', async () => {
    const querySpy = createChartQueryStub({
      currentSpending: [
        { category_id: 1, category_name: 'Groceries', color: '#111', total: 500 },
        { category_id: 2, category_name: 'Dining', color: '#222', total: 100 },
      ],
      previousSpending: [
        { category_id: 1, category_name: 'Groceries', color: '#111', total: 450 },
        { category_id: 3, category_name: 'Travel', color: '#333', total: 800 },
      ],
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const chartData = await service.getChartData('2026-07-01', '2026-07-31');

    expect(chartData.categoryDeltas).toEqual([
      // Travel disappeared entirely this period — the largest absolute change.
      { id: 3, label: 'Travel', color: '#333', current: 0, previous: 800, delta: -800 },
      { id: 2, label: 'Dining', color: '#222', current: 100, previous: 0, delta: 100 },
      { id: 1, label: 'Groceries', color: '#111', current: 500, previous: 450, delta: 50 },
    ]);
  });

  it('projects active recurring series into the next three months by cadence', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-15T12:00:00Z'));
    try {
      const querySpy = createChartQueryStub({
        activeSeries: [
          // Monthly charge lands once in each of the three buckets.
          { id: 1, name: 'Streaming', kind: 'subscription', cadence: 'monthly', expected_amount: 50, next_expected_date: '2026-07-20' },
          // Annual renewal lands only in August.
          { id: 2, name: 'Domain', kind: 'bill', cadence: 'yearly', expected_amount: 600, next_expected_date: '2026-08-01' },
          // Stale monthly date rolls forward rather than being dropped. Its July
          // occurrence (the 5th) is already past on the 15th, so only Aug/Sep count.
          { id: 3, name: 'Gym', kind: 'bill', cadence: 'monthly', expected_amount: 30, next_expected_date: '2026-01-05' },
          // No expected amount contributes nothing.
          { id: 4, name: 'Variable', kind: 'bill', cadence: 'monthly', expected_amount: null, next_expected_date: '2026-07-20' },
        ],
      });
      const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

      const chartData = await service.getChartData('2026-07-01', '2026-07-31');

      expect(chartData.upcomingCommitments.months).toEqual(['2026-07', '2026-08', '2026-09']);
      expect(chartData.upcomingCommitments.amounts).toEqual([50, 680, 80]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives an irregular series only its single next expected charge', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-15T12:00:00Z'));
    try {
      const querySpy = createChartQueryStub({
        activeSeries: [
          { id: 1, name: 'Vet', kind: 'bill', cadence: 'irregular', expected_amount: 200, next_expected_date: '2026-08-10' },
        ],
      });
      const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

      const chartData = await service.getChartData('2026-07-01', '2026-07-31');

      expect(chartData.upcomingCommitments.amounts).toEqual([0, 200, 0]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('DatabaseService transaction report aggregates', () => {
  it('totals only the listed rows: expected pay is never added to the paginated report', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string, params: any[] = []) => {
      if (sql.includes('COUNT(*) as total')) {
        return [{ total: 0, total_income: 150, total_expenses: 200 }];
      }
      if (sql.includes('SELECT') && sql.includes('FROM transactions t')) {
        expect(params).toEqual(['2026-07-01', '2026-07-31', 25, 0]);
        return [];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const result = await service.getTransactionsPaginated({
      page: 0,
      pageSize: 25,
      sortBy: 'date',
      sortOrder: 'desc',
      startDate: '2026-07-01',
      endDate: '2026-07-31',
    });

    expect(result).toEqual({ data: [], total: 0, totalIncome: 150, totalExpenses: 200 });
  });

  it('filters for transactions missing category, company, or project', async () => {
    let countSql = '';
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('COUNT(*) as total')) {
        countSql = sql;
        return [{ total: 0, total_income: 0, total_expenses: 0 }];
      }
      if (sql === INCOME_SOURCE_QUERIES.GET_ALL) {
        return [];
      }
      if (sql.includes('SELECT') && sql.includes('FROM transactions t')) {
        return [];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await service.getTransactionsPaginated({
      page: 0,
      pageSize: 25,
      sortBy: 'date',
      sortOrder: 'desc',
      missingCategory: true,
      missingCompany: true,
      missingProject: true,
    });

    expect(countSql).toContain("t.category_id IS NULL AND t.type <> 'transfer'");
    expect(countSql).toContain('t.company_id IS NULL');
    expect(countSql).toContain('t.project_id IS NULL');
  });
});

describe('DatabaseService company and project helpers', () => {
  it('reuses an existing company id before creating a new company', async () => {
    const service = new DatabaseService();
    vi.spyOn(service, 'findCompanyByName').mockResolvedValue({
      id: 44,
      name: 'Acme Plumbing',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    });
    const addCompanySpy = vi.spyOn(service, 'addCompany');

    await expect(service.findOrCreateCompany('Acme Plumbing')).resolves.toBe(44);
    expect(addCompanySpy).not.toHaveBeenCalled();
  });

  it('creates a company when no existing company matches the name', async () => {
    const service = new DatabaseService();
    vi.spyOn(service, 'findCompanyByName').mockResolvedValue(null);
    const addCompanySpy = vi.spyOn(service, 'addCompany').mockResolvedValue(55);

    await expect(service.findOrCreateCompany('Fresh Paint LLC')).resolves.toBe(55);
    expect(addCompanySpy).toHaveBeenCalledWith('Fresh Paint LLC');
  });

  it('merges project updates with existing values before writing them', async () => {
    const querySpy = vi
      .spyOn(databaseWorkerService, 'query')
      .mockResolvedValue([]);
    const service = new DatabaseService();
    vi.spyOn(service, 'getProjectById').mockResolvedValue(existingProject);

    await service.updateProject(existingProject.id, {
      status: 'in_progress',
      actual_cost: 1500,
    });

    expect(querySpy).toHaveBeenCalledWith(PROJECT_QUERIES.UPDATE, [
      existingProject.name,
      existingProject.company_name,
      existingProject.contact_details,
      existingProject.project_category,
      'in_progress',
      existingProject.start_date,
      existingProject.end_date,
      existingProject.estimated_cost,
      1500,
      existingProject.notes,
      null,
      null,
      null,
      existingProject.id,
    ]);
  });

  it('rejects project updates when the project does not exist', async () => {
    const querySpy = vi
      .spyOn(databaseWorkerService, 'query')
      .mockResolvedValue([]);
    const service = new DatabaseService();
    vi.spyOn(service, 'getProjectById').mockResolvedValue(null);

    await expect(
      service.updateProject(404, { status: 'completed' })
    ).rejects.toThrow('Project not found');
    expect(querySpy).not.toHaveBeenCalled();
  });
});

describe('DatabaseService trip helpers', () => {
  it('returns trips and trip-linked transactions using the injected worker transport', async () => {
    const worker = createWorkerTransportStub({
      query: vi
        .fn()
        .mockResolvedValueOnce([
          {
            ...existingTrip,
            estimated_cost: '1400.25',
            actual_cost: '250.75',
          },
        ])
        .mockResolvedValueOnce([transactionRow]),
    });
    const service = new DatabaseService(worker);

    await expect(service.getTrips()).resolves.toEqual([
      {
        ...existingTrip,
        estimated_cost: 1400.25,
        actual_cost: 250.75,
      },
    ]);
    await expect(service.getTransactionsByTrip(existingTrip.id)).resolves.toEqual([
      expectedMappedTransaction,
    ]);
    expect(worker.query).toHaveBeenNthCalledWith(1, TRIP_QUERIES.GET_ALL);
    expect(worker.query).toHaveBeenNthCalledWith(
      2,
      TRANSACTION_QUERIES.GET_BY_TRIP,
      [existingTrip.id]
    );
  });

  it('adds, fetches, and deletes trips through the injected worker transport', async () => {
    const worker = createWorkerTransportStub({
      query: vi
        .fn()
        .mockResolvedValueOnce([{ id: existingTrip.id }])
        .mockResolvedValueOnce([
          {
            ...existingTrip,
            estimated_cost: '1400.25',
            actual_cost: '250.75',
          },
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
    });
    const service = new DatabaseService(worker);

    await expect(
      service.addTrip({
        name: existingTrip.name,
        destination: existingTrip.destination,
        purpose: existingTrip.purpose,
        trip_category: existingTrip.trip_category,
        status: existingTrip.status,
        start_date: existingTrip.start_date,
        end_date: existingTrip.end_date,
        estimated_cost: existingTrip.estimated_cost,
        actual_cost: existingTrip.actual_cost,
        notes: existingTrip.notes,
        expense_mode: existingTrip.expense_mode,
        reimburser: '  Acme Corp  ',
      })
    ).resolves.toBe(existingTrip.id);
    await expect(service.getTripById(existingTrip.id)).resolves.toEqual({
      ...existingTrip,
      estimated_cost: 1400.25,
      actual_cost: 250.75,
    });
    await expect(service.getTripById(404)).resolves.toBeNull();
    await expect(service.deleteTrip(existingTrip.id)).resolves.toBeUndefined();

    expect(worker.query).toHaveBeenNthCalledWith(1, TRIP_QUERIES.CREATE, [
      existingTrip.name,
      existingTrip.destination,
      existingTrip.purpose,
      existingTrip.trip_category,
      existingTrip.status,
      existingTrip.start_date,
      existingTrip.end_date,
      existingTrip.estimated_cost,
      existingTrip.actual_cost,
      existingTrip.notes,
      null,
      null,
      null,
      'business',
      'Acme Corp',
    ]);
    expect(worker.query).toHaveBeenNthCalledWith(2, TRIP_QUERIES.GET_BY_ID, [
      existingTrip.id,
    ]);
    expect(worker.query).toHaveBeenNthCalledWith(3, TRIP_QUERIES.GET_BY_ID, [404]);
    // Deleting a trip takes its rows off it and drops its business parts and
    // reimbursements first, all in one transaction.
    expect(vi.mocked(worker.query).mock.calls.slice(3).map((call) => call[0])).toEqual([
      'BEGIN TRANSACTION',
      TRIP_EXPENSE_QUERIES.DELETE_ALLOCATIONS_FOR_TRIP,
      TRIP_EXPENSE_QUERIES.DELETE_RECEIPTS_FOR_TRIP,
      TRIP_EXPENSE_QUERIES.UNLINK_TRIP_TRANSACTIONS,
      TRIP_QUERIES.DELETE,
      'COMMIT',
    ]);
    expect(worker.query).toHaveBeenCalledWith(TRIP_QUERIES.DELETE, [existingTrip.id]);
  });

  it('merges trip updates with existing values before writing them', async () => {
    const worker = createWorkerTransportStub({ query: vi.fn().mockResolvedValue([]) });
    const service = new DatabaseService(worker);
    vi.spyOn(service, 'getTripById').mockResolvedValue(existingTrip);

    await service.updateTrip(existingTrip.id, {
      status: 'completed',
      actual_cost: 900.5,
    });

    expect(worker.query).toHaveBeenCalledWith(TRIP_QUERIES.UPDATE, [
      existingTrip.name,
      existingTrip.destination,
      existingTrip.purpose,
      existingTrip.trip_category,
      'completed',
      existingTrip.start_date,
      existingTrip.end_date,
      existingTrip.estimated_cost,
      900.5,
      existingTrip.notes,
      null,
      null,
      null,
      'business',
      'Acme Corp',
      existingTrip.id,
    ]);
  });

  it('rejects trip updates when the trip does not exist', async () => {
    const worker = createWorkerTransportStub({ query: vi.fn().mockResolvedValue([]) });
    const service = new DatabaseService(worker);
    vi.spyOn(service, 'getTripById').mockResolvedValue(null);

    await expect(
      service.updateTrip(404, { status: 'completed' })
    ).rejects.toThrow('Trip not found');
    expect(worker.query).not.toHaveBeenCalled();
  });

  it('coerces trip costs to numbers and falls back to zeroes', async () => {
    const worker = createWorkerTransportStub({
      query: vi
        .fn()
        .mockResolvedValueOnce([
          { estimated: '1200.50', actual: null, transactions_total: '87.25' },
        ])
        .mockResolvedValueOnce([]),
    });
    const service = new DatabaseService(worker);

    await expect(service.getTripCosts(existingTrip.id)).resolves.toEqual({
      estimated: 1200.5,
      actual: 0,
      transactions_total: 87.25,
    });
    await expect(service.getTripCosts(999)).resolves.toEqual({
      estimated: 0,
      actual: 0,
      transactions_total: 0,
    });
  });

  it('updates transaction labels through the worker transport', async () => {
    const worker = createWorkerTransportStub({ query: vi.fn().mockResolvedValue([]) });
    const service = new DatabaseService(worker);

    await service.updateTransactionLabels(77, 5, 9);

    expect(worker.query).toHaveBeenCalledWith(
      TRANSACTION_QUERIES.UPDATE_PROJECT_TRIP,
      [5, 9, 77]
    );
  });

  it('applies transaction classifications inside a database transaction', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 77,
          type: 'expense',
          category_id: null,
          company_id: null,
          project_id: null,
          trip_id: null,
        },
      ])
      .mockResolvedValueOnce([{ id: 3, name: 'Utilities', color: '#ff9800', type: 'expense' }])
      .mockResolvedValueOnce([{ id: 4, name: 'Power Co' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const worker = createWorkerTransportStub({ query });
    const service = new DatabaseService(worker);

    await expect(
      service.applyTransactionClassifications([
        {
          transactionId: 77,
          categoryName: 'Utilities',
          categoryType: 'expense',
          companyName: 'Power Co',
        },
      ])
    ).resolves.toEqual({ appliedCount: 1, transactionIds: [77] });

    expect(query).toHaveBeenNthCalledWith(1, 'BEGIN TRANSACTION');
    expect(query).toHaveBeenNthCalledWith(
      5,
      TRANSACTION_QUERIES.UPDATE_CLASSIFICATION,
      [3, 4, null, null, 77]
    );
    // Business parts are kept in step before the commit.
    expect(query).toHaveBeenNthCalledWith(6, TRIP_EXPENSE_QUERIES.PRUNE);
    expect(query).toHaveBeenNthCalledWith(7, 'COMMIT');
  });

  it('gives a refund an expense category when applying a classification', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 78, type: 'refund', category_id: null, company_id: 4, project_id: null, trip_id: null },
      ])
      .mockResolvedValueOnce([{ id: 2, name: 'Shopping', color: '#ff9800', type: 'expense' }])
      .mockResolvedValue([]);
    const service = new DatabaseService(createWorkerTransportStub({ query }));

    await expect(
      service.applyTransactionClassifications([{ transactionId: 78, categoryId: 2 }])
    ).resolves.toEqual({ appliedCount: 1, transactionIds: [78] });
    expect(query).toHaveBeenCalledWith(TRANSACTION_QUERIES.UPDATE_CLASSIFICATION, [2, 4, null, null, 78]);
    expect(query).toHaveBeenLastCalledWith('COMMIT');
  });

  it("takes a category created by name from the row, not the caller's categoryType", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 79, type: 'income', category_id: null, company_id: null, project_id: null, trip_id: null },
      ])
      .mockResolvedValue([]);
    const service = new DatabaseService(createWorkerTransportStub({ query }));
    const findOrCreate = vi.spyOn(service as any, 'findOrCreateCategory').mockResolvedValue(12);

    await service.applyTransactionClassifications([
      { transactionId: 79, categoryName: 'Bonus', categoryType: 'expense' },
    ]);

    expect(findOrCreate).toHaveBeenCalledWith({ name: 'Bonus', type: 'income' });
  });

  it('refuses a category on a transfer and rolls back', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 80, type: 'transfer', category_id: null, company_id: null, project_id: null, trip_id: null },
      ])
      .mockResolvedValue([]);
    const service = new DatabaseService(createWorkerTransportStub({ query }));

    await expect(
      service.applyTransactionClassifications([{ transactionId: 80, categoryId: 2 }])
    ).rejects.toThrow('A transfer cannot be given a category');
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
  });

  it('rolls back transaction classifications when a referenced transaction is missing', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    const worker = createWorkerTransportStub({ query });
    const service = new DatabaseService(worker);

    await expect(
      service.applyTransactionClassifications([{ transactionId: 404, categoryName: 'Utilities' }])
    ).rejects.toThrow('Transaction 404 was not found');

    expect(query).toHaveBeenNthCalledWith(1, 'BEGIN TRANSACTION');
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
  });

  it('bulk links transactions to a series inside a database transaction', async () => {
    const query = vi.fn().mockResolvedValue([]);
    const worker = createWorkerTransportStub({ query });
    const service = new DatabaseService(worker);

    await expect(
      service.bulkLinkTransactionsToSeries([11, 12], 3)
    ).resolves.toEqual({ appliedCount: 2 });

    expect(query).toHaveBeenNthCalledWith(1, 'BEGIN TRANSACTION');
    expect(query).toHaveBeenNthCalledWith(2, SUBSCRIPTION_QUERIES.LINK_TRANSACTION_MANUAL, [11, 3]);
    expect(query).toHaveBeenNthCalledWith(3, SUBSCRIPTION_QUERIES.LINK_TRANSACTION_MANUAL, [12, 3]);
    expect(query).toHaveBeenNthCalledWith(4, 'COMMIT');
  });

  it('rolls back bulk series linking when a query fails', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('constraint failed'));
    const worker = createWorkerTransportStub({ query });
    const service = new DatabaseService(worker);

    await expect(service.bulkLinkTransactionsToSeries([11, 12], 3)).rejects.toThrow('constraint failed');

    expect(query).toHaveBeenNthCalledWith(1, 'BEGIN TRANSACTION');
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
  });

  it('returns immediately without opening a transaction when no ids are given', async () => {
    const query = vi.fn().mockResolvedValue([]);
    const worker = createWorkerTransportStub({ query });
    const service = new DatabaseService(worker);

    await expect(service.bulkLinkTransactionsToSeries([], 3)).resolves.toEqual({ appliedCount: 0 });
    expect(query).not.toHaveBeenCalled();
  });
});
describe('DatabaseService analytics consistency', () => {
  it('decides income vs expense from transactions.type and never from the category type', () => {
    for (const sql of [
      ANALYTICS_QUERIES.SPENDING_BY_CATEGORY,
      ANALYTICS_QUERIES.SPENDING_BY_MONTH_CATEGORY,
      ANALYTICS_QUERIES.INCOME_BY_CATEGORY,
      ANALYTICS_QUERIES.MONTHLY_TRENDS,
    ]) {
      expect(sql).not.toContain('c.type =');
    }
    expect(ANALYTICS_QUERIES.SPENDING_BY_CATEGORY).toContain("t.type IN ('expense', 'refund') AND t.is_excluded = 0");
    expect(ANALYTICS_QUERIES.INCOME_BY_CATEGORY).toContain("t.type = 'income' AND t.is_excluded = 0");
    expect(ANALYTICS_QUERIES.MONTHLY_TRENDS).toContain("t.type = 'income' AND t.is_excluded = 0 THEN t.amount");
    // No query second-guesses the type from the account type any more (schema v4
    // classification types card payments and merchant credits).
    for (const sql of Object.values(ANALYTICS_QUERIES)) {
      expect(sql).not.toContain("a.type != 'credit'");
    }
  });

  it('keeps uncategorized spend as a bucket instead of dropping it through an inner join', () => {
    for (const sql of [ANALYTICS_QUERIES.SPENDING_BY_CATEGORY, ANALYTICS_QUERIES.SPENDING_BY_MONTH_CATEGORY]) {
      expect(sql).toContain('LEFT JOIN categories c');
      expect(sql).toContain("COALESCE(c.id, 'uncategorized') as category_id");
      expect(sql).toContain("COALESCE(c.name, 'Uncategorized') as category_name");
    }
  });

  it('attributes user analysis to the card holder, falling back to the account owner', () => {
    expect(ANALYTICS_QUERIES.ACCOUNT_ANALYSIS).toContain('COALESCE(card.user_id, a.owner_user_id) as user_id');
    expect(ANALYTICS_QUERIES.ACCOUNT_ANALYSIS).toContain('LEFT JOIN account_cards card ON t.card_id = card.id');
    expect(ANALYTICS_QUERIES.ACCOUNT_ANALYSIS).toContain('GROUP BY COALESCE(card.user_id, a.owner_user_id)');
  });

  it('maps uncategorized rows from both comparison windows onto one stable chart bucket', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string, params: any[] = []) => {
      if (sql.includes("COALESCE(c.id, 'uncategorized')") && sql.includes("t.type IN ('expense', 'refund')") && !sql.includes('strftime')) {
        return params[0] === '2026-08-01'
          ? [
              { category_id: 'uncategorized', category_name: 'Uncategorized', color: '#9e9e9e', total: 80 },
              { category_id: 4, category_name: 'Travel', color: '#ffaa00', total: 20 },
            ]
          : [{ category_id: null, category_name: null, color: null, total: 30 }];
      }
      if (sql === INCOME_SOURCE_QUERIES.GET_ALL) return [];
      return [];
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const chartData = await service.getChartData('2026-08-01', '2026-08-31');

    expect(chartData.spendingByCategory).toEqual([
      { id: 'uncategorized', label: 'Uncategorized', value: 80, color: '#9e9e9e' },
      { id: 4, label: 'Travel', value: 20, color: '#ffaa00' },
    ]);
    const uncategorizedDeltas = chartData.categoryDeltas.filter((delta) => delta.id === 'uncategorized');
    expect(uncategorizedDeltas).toEqual([
      { id: 'uncategorized', label: 'Uncategorized', color: '#9e9e9e', current: 80, previous: 30, delta: 50 },
    ]);
  });

  it('does not duplicate the account_cards join when a user filter is applied to user analysis', async () => {
    let accountAnalysisSql = '';
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes('as user_display_name') && sql.includes('as expenses')) {
        accountAnalysisSql = sql;
      }
      return [];
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await service.getChartData('2026-08-01', '2026-08-31', { userIds: [2] });

    expect(accountAnalysisSql).not.toBe('');
    expect(accountAnalysisSql.split('LEFT JOIN account_cards card').length - 1).toBe(1);
    expect(accountAnalysisSql).toContain('COALESCE(card.user_id, a.owner_user_id) IN (?)');
  });

  it('never sums ABS(amount): refunds are stored positive and must net against spending', () => {
    const analyticsSql = [
      ...Object.values(ANALYTICS_QUERIES),
      ...Object.values(BUDGET_PLAN_QUERIES),
      ...Object.values(PROJECT_QUERIES),
      ...Object.values(TRIP_QUERIES),
      SUBSCRIPTION_QUERIES.GET_SERIES_WITH_STATS,
    ].join('\n');
    expect(analyticsSql).not.toMatch(/ABS\(/i);
    // Every spend aggregate excludes transfers and hidden rows through the shared expression.
    expect(ANALYTICS_QUERIES.DASHBOARD_SUMMARY).toContain("t.type IN ('expense', 'refund') AND t.is_excluded = 0 THEN -t.amount");
    expect(ANALYTICS_QUERIES.DASHBOARD_SUMMARY).toContain("t.type = 'income' AND t.is_excluded = 0 THEN t.amount");
    expect(BUDGET_PLAN_QUERIES.ACTUAL_EXPENSES_BY_MONTH_CATEGORY).toContain("t.type IN ('expense', 'refund') AND t.is_excluded = 0");
    expect(TRIP_QUERIES.GET_COSTS).toContain("tr.type IN ('expense', 'refund') AND tr.is_excluded = 0 THEN -tr.amount");
  });
});

describe('DatabaseService transaction editing', () => {
  const existingRow = {
    id: 31,
    date: '2026-04-20',
    amount: -25.75,
    description: 'Fuel stop',
    comment: null,
    account_id: 3,
    card_id: null,
    category_id: 4,
    company_id: null,
    project_id: null,
    trip_id: null,
    type: 'expense',
    transaction_hash: 'old-hash',
    hash_variation_seed: 0,
    type_locked: 0,
    is_excluded: 0,
    is_flagged: 0,
  };

  function editingStub(overrides: { row?: Record<string, unknown>; duplicateCount?: number } = {}) {
    return vi.fn().mockImplementation(async (sql: string) => {
      if (sql === TRANSACTION_QUERIES.GET_RAW_BY_ID) return [{ ...existingRow, ...(overrides.row ?? {}) }];
      if (sql === TRANSACTION_QUERIES.CHECK_HASH_EXISTS_EXCLUDING) return [{ count: overrides.duplicateCount ?? 0 }];
      return [];
    });
  }

  it('recomputes the hash and checks other rows when a key field changes', async () => {
    const querySpy = editingStub();
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await service.updateTransaction(31, { amount: -30, category_id: 6 });

    const expectedHash = await DatabaseService.generateTransactionHashFromFields(3, '2026-04-20', -30, 'Fuel stop');
    expect(querySpy).toHaveBeenCalledWith(TRANSACTION_QUERIES.CHECK_HASH_EXISTS_EXCLUDING, [expectedHash, 31]);
    expect(querySpy).toHaveBeenCalledWith(TRANSACTION_QUERIES.UPDATE_FULL, [
      '2026-04-20', -30, 'Fuel stop', null, 3, null, 6, null, null, null, 'expense', 0, 'sign', expectedHash, 31,
    ]);
  });

  it('keeps the stored hash when only non-key fields change and locks a hand-picked type', async () => {
    const querySpy = editingStub();
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await service.updateTransaction(31, { type: 'transfer', comment: 'Card payment' });

    expect(querySpy).not.toHaveBeenCalledWith(TRANSACTION_QUERIES.CHECK_HASH_EXISTS_EXCLUDING, expect.anything());
    expect(querySpy).toHaveBeenCalledWith(TRANSACTION_QUERIES.UPDATE_FULL, [
      '2026-04-20', -25.75, 'Fuel stop', 'Card payment', 3, null, 4, null, null, null, 'transfer', 1, 'manual', 'old-hash', 31,
    ]);
  });

  it('refuses an edit that would duplicate another transaction', async () => {
    const querySpy = editingStub({ duplicateCount: 1 });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await expect(service.updateTransaction(31, { description: 'Fuel stop #2' })).rejects.toThrow(
      /identical transaction already exists/
    );
    expect(querySpy).not.toHaveBeenCalledWith(TRANSACTION_QUERIES.UPDATE_FULL, expect.anything());
  });

  it('refuses a type that contradicts the sign of the amount', async () => {
    const service = new DatabaseService(createWorkerTransportStub({ query: editingStub() }));

    await expect(service.updateTransaction(31, { type: 'income' })).rejects.toThrow(/Income must be a positive amount/);
    await expect(service.setTransactionType(31, 'refund')).rejects.toThrow(/A refund must be a positive amount/);
  });

  it('re-types a row in place, locking the type, and toggles flag and exclusion', async () => {
    const querySpy = editingStub();
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await service.setTransactionType(31, 'transfer');
    await service.setTransactionFlag(31, true);
    await service.setTransactionExcluded(31, false);

    expect(querySpy).toHaveBeenCalledWith(TRANSACTION_QUERIES.SET_TYPE, ['transfer', 31]);
    expect(querySpy).toHaveBeenCalledWith(TRANSACTION_QUERIES.SET_FLAG, [1, 31]);
    expect(querySpy).toHaveBeenCalledWith(TRANSACTION_QUERIES.SET_EXCLUDED, [0, 31]);
    expect(TRANSACTION_QUERIES.SET_TYPE).toContain('type_locked = 1');
  });

  it('deletes the series link before the row, inside one database transaction', async () => {
    const querySpy = vi.fn().mockResolvedValue([]);
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await service.deleteTransaction(31);

    const issued = querySpy.mock.calls.map((call) => call[0]);
    expect(issued).toEqual([
      TRANSACTION_QUERIES.GET_RAW_BY_ID, // reads the transfer group so the other leg can be unpaired
      'BEGIN TRANSACTION',
      SUBSCRIPTION_QUERIES.DELETE_LINK_FOR_TRANSACTION,
      TRIP_EXPENSE_QUERIES.DELETE_ALLOCATION_FOR_TRANSACTION,
      TRIP_EXPENSE_QUERIES.UNLINK_RECEIPTS_FOR_TRANSACTION,
      INCOME_SOURCE_QUERIES.DELETE_FOR_TRANSACTION,
      // Document details: an item that covered nothing else goes, then the row's links.
      TRANSACTION_DETAIL_QUERIES.DELETE_DETAILS_ONLY_FOR_TRANSACTION,
      TRANSACTION_DETAIL_QUERIES.DELETE_LINKS_FOR_TRANSACTION,
      TRANSACTION_QUERIES.DELETE,
      'COMMIT',
    ]);
    expect(querySpy).toHaveBeenCalledWith(TRANSACTION_QUERIES.DELETE, [31]);
  });

  it('rolls back when the delete fails', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      if (sql === TRANSACTION_QUERIES.DELETE) throw new Error('locked');
      return [];
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await expect(service.deleteTransaction(31)).rejects.toThrow('locked');
    expect(querySpy.mock.calls.map((call) => call[0])).toContain('ROLLBACK');
    expect(querySpy.mock.calls.map((call) => call[0])).not.toContain('COMMIT');
  });
});

describe('DatabaseService import batches and review filters', () => {
  it('records a batch, stamps inserted rows with it, and finalizes the counts', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      if (sql === IMPORT_BATCH_QUERIES.CREATE) return [{ id: 9 }];
      if (sql.includes('changes()')) return [{ count: 100 }];
      return [];
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const batchId = await service.createImportBatch({
      source: 'csv',
      file_name: 'huntington-august.csv',
      account_ids: [3, 4],
      total_rows: 120,
    });
    const inserted = await service.bulkInsertFromTempTable(batchId);
    await service.finalizeImportBatch(batchId, {
      inserted_count: inserted,
      duplicate_count: 15,
      skipped_count: 3,
      rejected_count: 2,
    });

    expect(batchId).toBe(9);
    expect(inserted).toBe(100);
    expect(querySpy).toHaveBeenCalledWith(IMPORT_BATCH_QUERIES.CREATE, ['csv', 'huntington-august.csv', '[3,4]', 120]);
    expect(querySpy).toHaveBeenCalledWith(TRANSACTION_QUERIES.BULK_INSERT_FROM_TEMP, [9]);
    expect(querySpy).toHaveBeenCalledWith(IMPORT_BATCH_QUERIES.FINALIZE, [100, 15, 3, 2, 9]);
  });

  it('maps recent import batches', async () => {
    const querySpy = vi.fn().mockResolvedValue([
      { id: 9, imported_at: '2026-09-01 10:00:00', source: 'csv', file_name: 'a.csv', account_ids_json: '[3]', total_rows: 10, inserted_count: 8, duplicate_count: 2, skipped_count: 0, rejected_count: 0, min_date: '2026-08-01', max_date: '2026-08-28' },
    ]);
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await expect(service.getRecentImportBatches(5)).resolves.toEqual([
      expect.objectContaining({ id: 9, source: 'csv', inserted_count: 8, duplicate_count: 2, max_date: '2026-08-28' }),
    ]);
    expect(querySpy).toHaveBeenCalledWith(IMPORT_BATCH_QUERIES.GET_RECENT, [5]);
  });

  it('filters flagged rows and hides excluded rows by default in the paginated report', async () => {
    const issued: string[] = [];
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      issued.push(sql);
      if (sql === INCOME_SOURCE_QUERIES.GET_ALL) return [];
      if (sql.includes('COUNT(*) as total')) return [{ total: 0, total_income: 0, total_expenses: 0 }];
      return [];
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    // The spend/income CASE expressions always carry "is_excluded = 0 THEN"; the
    // WHERE-clause predicate is the one without THEN after it.
    const whereExcludesHidden = /t\.is_excluded = 0(?! THEN)/;

    await service.getTransactionsPaginated({ page: 0, pageSize: 25, sortBy: 'date', sortOrder: 'desc', flaggedOnly: true });
    const defaultAggregate = issued.find((sql) => sql.includes('COUNT(*) as total')) ?? '';
    expect(defaultAggregate).toContain('t.is_flagged = 1');
    expect(defaultAggregate).toMatch(whereExcludesHidden);

    issued.length = 0;
    await service.getTransactionsPaginated({ page: 0, pageSize: 25, sortBy: 'date', sortOrder: 'desc', includeExcluded: true });
    const inclusiveAggregate = issued.find((sql) => sql.includes('COUNT(*) as total')) ?? '';
    expect(inclusiveAggregate).not.toMatch(whereExcludesHidden);
    expect(inclusiveAggregate).not.toContain('t.is_flagged = 1');

    // Trip filter (schema v9): one placeholder per trip, ids bound in order.
    issued.length = 0;
    querySpy.mockClear();
    await service.getTransactionsPaginated({ page: 0, pageSize: 25, sortBy: 'date', sortOrder: 'desc', tripIds: [3, 5] });
    const tripAggregate = issued.find((sql) => sql.includes('COUNT(*) as total')) ?? '';
    expect(tripAggregate).toContain('t.trip_id IN (?,?)');
    const tripCall = querySpy.mock.calls.find(([sql]) => String(sql).includes('COUNT(*) as total'));
    expect(tripCall?.[1]).toEqual(expect.arrayContaining([3, 5]));
  });
});

describe('DatabaseService transfer pairing hooks', () => {
  const pairedRow = {
    id: 31,
    date: '2026-04-20',
    amount: -25.75,
    description: 'PYMT BY FUNDS TRANSFER',
    comment: null,
    account_id: 3,
    card_id: null,
    category_id: null,
    company_id: null,
    project_id: null,
    trip_id: null,
    type: 'transfer',
    transaction_hash: 'old-hash',
    hash_variation_seed: 0,
    type_locked: 0,
    type_source: 'pair',
    type_confidence: 0.9,
    transfer_group_id: 'group-7',
    is_excluded: 0,
    is_flagged: 0,
  };

  function stub(row: Record<string, unknown> = pairedRow) {
    return vi.fn().mockImplementation(async (sql: string) => {
      if (sql === TRANSACTION_QUERIES.GET_RAW_BY_ID) return [row];
      if (sql === TRANSACTION_QUERIES.CHECK_HASH_EXISTS_EXCLUDING) return [{ count: 0 }];
      return [];
    });
  }

  it('unpairs both legs when a paired row is re-typed away from transfer by hand', async () => {
    const querySpy = stub();
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await service.setTransactionType(31, 'expense');

    expect(querySpy).toHaveBeenCalledWith(TRANSACTION_QUERIES.SET_TYPE, ['expense', 31]);
    expect(querySpy).toHaveBeenCalledWith(CLASSIFICATION_QUERIES.CLEAR_TRANSFER_GROUP, ['group-7']);
    expect(TRANSACTION_QUERIES.SET_TYPE).toContain("type_source = 'manual'");
  });

  it('gives a trip row re-typed by hand its business default, and drops it when the row stops being an expense', async () => {
    const toExpense = stub({ ...pairedRow, trip_id: 4 });
    await new DatabaseService(createWorkerTransportStub({ query: toExpense })).setTransactionType(31, 'expense');
    expect(toExpense).toHaveBeenCalledWith(TRIP_EXPENSE_QUERIES.INSERT_DEFAULT_BUSINESS, [31]);
    expect(toExpense).toHaveBeenCalledWith(TRIP_EXPENSE_QUERIES.PRUNE);

    const toTransfer = stub({ ...pairedRow, type: 'expense', trip_id: 4 });
    await new DatabaseService(createWorkerTransportStub({ query: toTransfer })).setTransactionType(31, 'transfer');
    expect(toTransfer).toHaveBeenCalledWith(TRIP_EXPENSE_QUERIES.PRUNE);

    const offTrip = stub();
    await new DatabaseService(createWorkerTransportStub({ query: offTrip })).setTransactionType(31, 'expense');
    expect(offTrip).not.toHaveBeenCalledWith(TRIP_EXPENSE_QUERIES.PRUNE);
  });

  it('keeps the pairing when the type stays transfer', async () => {
    const querySpy = stub({ ...pairedRow, type: 'expense', type_source: 'sign' });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await service.setTransactionType(31, 'transfer');

    expect(querySpy).not.toHaveBeenCalledWith(CLASSIFICATION_QUERIES.CLEAR_TRANSFER_GROUP, expect.anything());
  });

  it('unpairs when a full edit changes the type away from transfer, recording the manual source', async () => {
    const querySpy = stub();
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await service.updateTransaction(31, { type: 'expense' });

    const updateCall = querySpy.mock.calls.find((call) => call[0] === TRANSACTION_QUERIES.UPDATE_FULL)!;
    expect(updateCall[1].slice(10, 13)).toEqual(['expense', 1, 'manual']);
    expect(querySpy).toHaveBeenCalledWith(CLASSIFICATION_QUERIES.CLEAR_TRANSFER_GROUP, ['group-7']);
  });

  it('keeps the automatic provenance when an edit does not touch the type', async () => {
    const querySpy = stub();
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await service.updateTransaction(31, { comment: 'weekly payoff' });

    const updateCall = querySpy.mock.calls.find((call) => call[0] === TRANSACTION_QUERIES.UPDATE_FULL)!;
    expect(updateCall[1].slice(10, 13)).toEqual(['transfer', 0, 'pair']);
    expect(querySpy).not.toHaveBeenCalledWith(CLASSIFICATION_QUERIES.CLEAR_TRANSFER_GROUP, expect.anything());
  });

  it('unpairs the other leg when a paired row is deleted', async () => {
    const querySpy = stub();
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    await service.deleteTransaction(31);

    const issued = querySpy.mock.calls.map((call) => call[0]);
    expect(issued.indexOf(CLASSIFICATION_QUERIES.CLEAR_TRANSFER_GROUP)).toBeGreaterThan(issued.indexOf(TRANSACTION_QUERIES.DELETE));
    expect(issued.indexOf(CLASSIFICATION_QUERIES.CLEAR_TRANSFER_GROUP)).toBeLessThan(issued.indexOf('COMMIT'));
    expect(querySpy).toHaveBeenCalledWith(CLASSIFICATION_QUERIES.CLEAR_TRANSFER_GROUP, ['group-7']);
  });

  it('filters the list to automatically typed, unconfirmed rows and maps the provenance columns', async () => {
    const querySpy = vi.fn().mockImplementation(async (sql: string) => {
      if (sql === INCOME_SOURCE_QUERIES.GET_ALL) return [];
      if (sql.includes('COUNT(*) as total')) return [{ total: 1, total_income: 0, total_expenses: 0 }];
      return [
        {
          ...transactionRow,
          type: 'transfer',
          type_source: 'pair',
          type_confidence: 0.87,
          transfer_group_id: 'group-7',
          transfer_counterpart_id: 44,
          transfer_counterpart_account_name: 'Rewards Visa',
        },
      ];
    });
    const service = new DatabaseService(createWorkerTransportStub({ query: querySpy }));

    const result = await service.getTransactionsPaginated({
      page: 0,
      pageSize: 25,
      sortBy: 'date',
      sortOrder: 'desc',
      needsTypeReview: true,
    });

    const listCall = querySpy.mock.calls.find((call) => String(call[0]).includes('LIMIT ? OFFSET ?'))!;
    expect(String(listCall[0])).toContain("t.type_locked = 0 AND t.type_source != 'sign'");
    expect(String(listCall[0])).toContain('as transfer_counterpart_account_name');
    expect(result.data[0]).toMatchObject({
      type: 'transfer',
      type_source: 'pair',
      type_confidence: 0.87,
      transfer_group_id: 'group-7',
      transfer_counterpart_id: 44,
      transfer_counterpart_account_name: 'Rewards Visa',
    });
  });
});
