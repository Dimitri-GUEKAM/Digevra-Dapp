import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const DATABASE = resolve(ROOT, 'indexer', 'data', 'digevra.sqlite');
const SNAPSHOT_DIRECTORY = resolve(ROOT, 'public', 'snapshots', 'digevra');
const EXPLORER_DIRECTORY = resolve(ROOT, 'public', 'snapshots', 'explorer');
const EXPLORER_BLOCK_WINDOW = 200;
const CHAIN_ID = 20261019;
const GENESIS_HASH =
  '0xb6448c0fac400f410a13813a9757faec163bb41d9a75e454466ba2c3116ed04e';
const WEI_PER_DGV = 10n ** 18n;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function formatWei(value) {
  const amount = BigInt(value);
  const whole = amount / WEI_PER_DGV;
  const fraction = (amount % WEI_PER_DGV).toString().padStart(18, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : `${whole}.0`;
}

async function readJson(path, label) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(`Impossible de lire ${label} : ${error instanceof Error ? error.message : 'JSON invalide'}.`);
  }
}

async function writeJsonAtomically(path, value) {
  await mkdir(resolve(path, '..'), { recursive: true });
  const temporaryPath = `${path}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await rename(temporaryPath, path);
  } catch (error) {
    throw new Error(`Impossible d’écrire ${path} : ${error instanceof Error ? error.message : 'erreur inconnue'}.`);
  }
}

const manifest = await readJson(
  resolve(SNAPSHOT_DIRECTORY, 'manifest.json'),
  'le manifeste public DIGEVRA'
);
assert(
  manifest.schemaVersion === 1 &&
    manifest.chainId === CHAIN_ID &&
    manifest.genesisHash?.toLowerCase() === GENESIS_HASH &&
    Array.isArray(manifest.addresses) &&
    manifest.addresses.length > 0,
  'Le manifeste ne correspond pas au réseau DIGEVRA attendu.'
);

const database = new DatabaseSync(DATABASE, { readOnly: true });
try {
  const indexedFrom = Number(database.prepare(
    "SELECT value FROM index_metadata WHERE key = 'indexed_from'"
  ).get()?.value);
  const range = database.prepare(
    'SELECT COUNT(*) AS count, MIN(number) AS first, MAX(number) AS last FROM blocks'
  ).get();
  assert(
    indexedFrom === 0 &&
      Number(range.first) === 0 &&
      Number(range.count) === Number(range.last) + 1,
    'La base indexée ne contient pas une plage complète depuis le genesis.'
  );
  const brokenLinks = Number(database.prepare(`
    SELECT COUNT(*) AS count
    FROM blocks current
    JOIN blocks parent ON parent.number = current.number - 1
    WHERE lower(current.parent_hash) != lower(parent.hash)
  `).get().count);
  assert(brokenLinks === 0, 'La base indexée contient une rupture dans la chaîne canonique.');

  const genesis = database.prepare('SELECT hash FROM blocks WHERE number = 0').get();
  assert(
    genesis?.hash?.toLowerCase() === GENESIS_HASH,
    'Le genesis de la base indexée ne correspond pas au réseau DIGEVRA.'
  );

  const head = database.prepare(`
    SELECT number, hash, parent_hash AS parentHash, timestamp
    FROM blocks ORDER BY number DESC LIMIT 1
  `).get();
  const blockByNumber = database.prepare(`
    SELECT number, hash, parent_hash AS parentHash, timestamp,
      transaction_count AS transactionCount
    FROM blocks WHERE number = ?
  `);
  const transactionsForAddress = database.prepare(`
    SELECT hash, block_number AS blockNumber, transaction_index AS transactionIndex,
      from_address AS fromAddress, to_address AS toAddress, value_wei AS valueWei,
      gas_used AS gasUsed, effective_gas_price_wei AS effectiveGasPriceWei,
      fee_wei AS feeWei, status, timestamp
    FROM indexed_transactions
    WHERE lower(from_address) = ? OR lower(to_address) = ?
    ORDER BY block_number ASC, transaction_index ASC
  `);
  const allTransactions = database.prepare(`
    SELECT hash, block_number AS blockNumber, transaction_index AS transactionIndex,
      from_address AS fromAddress, to_address AS toAddress, value_wei AS valueWei,
      gas_used AS gasUsed, effective_gas_price_wei AS effectiveGasPriceWei,
      fee_wei AS feeWei, status, timestamp
    FROM indexed_transactions
    ORDER BY block_number DESC, transaction_index DESC
  `).all();
  const transactionBlocks = new Set(allTransactions.map((transaction) =>
    Number(transaction.blockNumber)
  ));
  const recentBlocks = database.prepare(`
    SELECT number, hash, parent_hash AS parentHash, timestamp,
      transaction_count AS transactionCount
    FROM blocks ORDER BY number DESC LIMIT ?
  `).all(EXPLORER_BLOCK_WINDOW);
  const archiveBlockNumbers = new Set([
    ...recentBlocks.map((block) => Number(block.number)),
    ...transactionBlocks
  ]);
  const archivedBlocks = [...archiveBlockNumbers]
    .map((number) => blockByNumber.get(number))
    .filter(Boolean)
    .sort((left, right) => Number(right.number) - Number(left.number));

  for (const addressValue of manifest.addresses) {
    assert(
      typeof addressValue === 'string' && /^0x[a-fA-F0-9]{40}$/.test(addressValue),
      'Le manifeste contient une adresse publique invalide.'
    );
    const address = addressValue.toLowerCase();
    const snapshotPath = resolve(SNAPSHOT_DIRECTORY, `${address}.json`);
    const previous = await readJson(snapshotPath, `le snapshot de ${addressValue}`);
    assert(
      previous.schemaVersion === 1 &&
        previous.chainId === CHAIN_ID &&
        previous.genesisHash?.toLowerCase() === GENESIS_HASH &&
        previous.address?.toLowerCase() === address &&
        previous.historyComplete === true &&
        /^\d+$/.test(previous.balanceWei) &&
        Number.isSafeInteger(previous.lastBlockNumber) &&
        previous.lastBlockNumber <= Number(head.number),
      `Le snapshot existant de ${addressValue} est incompatible ou plus récent que l’indexeur.`
    );

    const checkpoint = blockByNumber.get(previous.lastBlockNumber);
    assert(
      checkpoint?.hash?.toLowerCase() === previous.lastBlockHash?.toLowerCase(),
      `Le bloc de référence du snapshot de ${addressValue} ne correspond plus à la chaîne canonique.`
    );

    const rows = transactionsForAddress.all(address, address);
    const knownHashes = new Set(rows.map((transaction) => transaction.hash.toLowerCase()));
    assert(
      previous.transactions.every((transaction) => knownHashes.has(transaction.hash.toLowerCase())),
      `L’indexeur ne contient plus toutes les transactions du snapshot de ${addressValue}.`
    );

    let balanceWei = BigInt(previous.balanceWei);
    const transactions = rows.map((row) => {
      const outgoing = row.fromAddress.toLowerCase() === address;
      const incoming = row.toAddress.toLowerCase() === address;
      assert(outgoing || incoming, `Transaction non liée à l’adresse autorisée ${addressValue}.`);
      const valueWei = BigInt(row.valueWei);
      const gasUsed = BigInt(row.gasUsed);
      const effectiveGasPriceWei = BigInt(row.effectiveGasPriceWei);
      assert(
        BigInt(row.feeWei) === gasUsed * effectiveGasPriceWei,
        `Frais incohérents dans la transaction ${row.hash}.`
      );
      if (Number(row.blockNumber) > previous.lastBlockNumber) {
        if (Number(row.status) === 1) {
          if (outgoing) balanceWei -= valueWei;
          if (incoming) balanceWei += valueWei;
        }
        if (outgoing) balanceWei -= BigInt(row.feeWei);
      }
      return {
        hash: row.hash.toLowerCase(),
        from: row.fromAddress,
        to: row.toAddress,
        chainId: CHAIN_ID,
        blockNumber: Number(row.blockNumber),
        transactionIndex: Number(row.transactionIndex),
        direction: outgoing ? 'outgoing' : 'incoming',
        valueWei: row.valueWei,
        valueDgv: formatWei(row.valueWei),
        gasUsed: row.gasUsed,
        effectiveGasPriceWei: row.effectiveGasPriceWei,
        feeWei: row.feeWei,
        feeDgv: formatWei(row.feeWei),
        status: Number(row.status),
        timestamp: Number(row.timestamp)
      };
    });
    assert(balanceWei >= 0n, `Le solde reconstruit de ${addressValue} est négatif.`);

    await writeJsonAtomically(snapshotPath, {
      schemaVersion: 1,
      chainId: CHAIN_ID,
      genesisHash: GENESIS_HASH,
      lastBlockNumber: Number(head.number),
      lastBlockHash: head.hash.toLowerCase(),
      syncedAt: new Date(Number(head.timestamp) * 1000).toISOString(),
      address: addressValue,
      balanceWei: balanceWei.toString(),
      balanceDgv: formatWei(balanceWei),
      balanceSource: 'indexed-transfer-reconstruction',
      historyComplete: true,
      transactions
    });
  }

  const explorerSnapshot = {
    schemaVersion: 1,
    chainId: CHAIN_ID,
    genesisHash: GENESIS_HASH,
    indexedFrom,
    indexedBlocks: Number(range.count),
    indexedTransactions: allTransactions.length,
    historyComplete: true,
    lastIndexedBlock: Number(head.number),
    lastBlockHash: head.hash.toLowerCase(),
    dataAsOf: new Date(Number(head.timestamp) * 1000).toISOString(),
    recentBlockWindow: EXPLORER_BLOCK_WINDOW,
    blocks: archivedBlocks.map((block) => ({
      ...block,
      number: Number(block.number),
      timestamp: Number(block.timestamp),
      transactionCount: Number(block.transactionCount)
    })),
    transactions: allTransactions.map((transaction) => ({
      hash: transaction.hash,
      blockNumber: Number(transaction.blockNumber),
      transactionIndex: Number(transaction.transactionIndex),
      from: transaction.fromAddress,
      to: transaction.toAddress,
      valueWei: transaction.valueWei,
      valueDgv: formatWei(transaction.valueWei),
      gasUsed: transaction.gasUsed,
      effectiveGasPriceWei: transaction.effectiveGasPriceWei,
      feeWei: transaction.feeWei,
      feeDgv: formatWei(transaction.feeWei),
      status: Number(transaction.status),
      timestamp: Number(transaction.timestamp)
    }))
  };
  await writeJsonAtomically(
    resolve(EXPLORER_DIRECTORY, 'index.json'),
    explorerSnapshot
  );
  console.log(
    `Archives DIGEVRA mises à jour jusqu’au bloc ${head.number} : ` +
    `${archivedBlocks.length} blocs et ${allTransactions.length} transferts indexés.`
  );
} finally {
  database.close();
}
