import * as ecc from '@bitcoinerlab/secp256k1';

const MIN_RELAY_FEE_RATE = 1; // sat/vB minimum standard relay rate on Testnet3/4

export function selectUtxo(utxos) {
  const sorted = [...utxos].sort((a, b) => {
    const confDiff = Number(Boolean(b.status?.confirmed)) - Number(Boolean(a.status?.confirmed));
    return confDiff !== 0 ? confDiff : b.value - a.value;
  });
  return sorted[0];
}

export function resolveNetworkEndpoints(walletNetwork, flags) {
  if (flags.testnet3 && flags.testnet4) {
    throw new Error('Cannot specify both --testnet3 and --testnet4.');
  }

  const normalizedWalletNet = walletNetwork === 'testnet4' ? 'testnet4' : 'testnet3';
  const selectedNet = flags.testnet4 ? 'testnet4' : flags.testnet3 ? 'testnet3' : normalizedWalletNet;

  if ((flags.testnet3 || flags.testnet4) && selectedNet !== normalizedWalletNet) {
    console.warn(
      `Warning: Wallet was created for ${normalizedWalletNet}, but spending against ${selectedNet}.`
    );
  }

  if (process.env.MEMPOOL_API_BASE) {
    const apiBase = process.env.MEMPOOL_API_BASE.replace(/\/+$/, '');
    const explorerBase = apiBase.replace(/\/api$/, '');
    return { networkName: selectedNet, label: `${selectedNet} (custom API)`, apiBase, explorerBase };
  }

  const chainPath = selectedNet === 'testnet4' ? 'testnet4' : 'testnet';
  return {
    networkName: selectedNet,
    label: selectedNet === 'testnet4' ? 'Testnet4' : 'Testnet3',
    apiBase: `https://mempool.space/${chainPath}/api`,
    explorerBase: `https://mempool.space/${chainPath}`,
  };
}

export function validator(pubkey, msghash, signature) {
  return ecc.verify(msghash, pubkey, signature);
}

export function parseCliArgs(argv, options = {}) {
  const { requireDestination = true, commandName = 'src/multisig/spend_multisig.js' } = options;
  const allowedFlags = new Set(['--dry-run', '--testnet3', '--testnet4']);
  const flags = new Set();
  const positional = [];

  for (const arg of argv) {
    if (arg.startsWith('--')) {
      if (!allowedFlags.has(arg)) {
        throw new Error(`Unknown flag "${arg}". Supported: --dry-run, --testnet3, --testnet4`);
      }
      flags.add(arg);
    } else {
      positional.push(arg);
    }
  }

  if (flags.has('--testnet3') && flags.has('--testnet4')) {
    throw new Error('Can not use --testnet3 and --testnet4 at the same time.');
  }

  const minimumPositionals = requireDestination ? 1 : 0;
  if (positional.length < minimumPositionals || positional.length > 2) {
    throw new Error(
      `Usage: node ${commandName} ${requireDestination ? '<destination_address>' : '[destination_address]'} [amount_sats] [--dry-run] [--testnet3|--testnet4]`
    );
  }

  let amountArg = null;
  if (positional[1] !== undefined) {
    if (!/^\d+$/.test(positional[1])) {
      throw new Error(`Invalid amount_sats "${positional[1]}". Must be a positive integer.`);
    }
    amountArg = Number(positional[1]);
    if (!Number.isSafeInteger(amountArg) || amountArg <= 0) {
      throw new Error(`Invalid amount_sats "${positional[1]}". Must be a positive integer.`);
    }
  }

  return {
    dryRun: flags.has('--dry-run'),
    testnet3: flags.has('--testnet3'),
    testnet4: flags.has('--testnet4'),
    destinationArg: positional[0] || null,
    amountArg,
  };
}

export async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`GET ${url} failed (${res.status}): ${detail}`);
  }
  return res.json();
}

export async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`GET ${url} failed (${res.status}): ${detail}`);
  }
  return res.text();
}

export async function broadcastTransaction(apiBase, rawTxHex) {
  const res = await fetch(`${apiBase}/tx`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: rawTxHex,
  });
  const body = (await res.text()).trim();
  if (!res.ok) {
    throw new Error(`Broadcast rejected (${res.status}): ${body}`);
  }
  if (!/^[0-9a-fA-F]{64}$/.test(body)) {
    throw new Error(`Unexpected broadcast response from API: "${body}"`);
  }
  return body;
}

export async function getFeeRate(apiBase) {
  try {
    const fees = await fetchJson(`${apiBase}/v1/fees/recommended`);
    const rate = Number(fees.halfHourFee || fees.economyFee || fees.fastestFee || 2);
    return Number.isFinite(rate) && rate >= MIN_RELAY_FEE_RATE ? Math.ceil(rate) : 2;
  } catch {
    return 2;
  }
}
