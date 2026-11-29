/**
 * Task 1 (Step 1): Generate a Bitcoin Testnet P2PKH key pair and address.
 * Outputs key details and locking script (scriptPubKey) to console and saves
 * wallet metadata to Code/data/p2pkh_wallet.json for Step 2 (spend_p2pkh.js).
 *
 * Usage:
 *   node src/p2pkh/generate_p2pkh.js [--testnet4] [--force]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import * as ecc from '@bitcoinerlab/secp256k1';

bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);

// Bitcoin Testnet3 and Testnet4 share the same address/WIF version bytes in bitcoinjs-lib,
// but their blockchains, faucets, and mempool explorers are separate.
const BITCOIN_NETWORK = bitcoin.networks.testnet;
const VALID_NETWORKS = new Set(['testnet', 'testnet3', 'testnet4']);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WALLET_PATH = path.resolve(__dirname, '../../data/p2pkh_wallet.json');

/**
 * Resolves chain metadata and explorer URL for Testnet3 (default) or Testnet4.
 * @param {boolean} useTestnet4
 * @returns {{ networkName: string, explorerBase: string }}
 */
function getNetworkConfig(useTestnet4) {
  if (useTestnet4) {
    return {
      networkName: 'testnet4',
      explorerBase: 'https://mempool.space/testnet4',
    };
  }
  return {
    networkName: 'testnet3',
    explorerBase: 'https://mempool.space/testnet',
  };
}

/**
 * Generates a new random P2PKH wallet on Bitcoin Testnet.
 * @param {string} networkName - Target chain label ('testnet3' or 'testnet4').
 * @returns {object} Wallet metadata including keys, address, and scriptPubKey.
 */
function createP2pkhWallet(networkName) {
  // Generate a random 256-bit ECDSA private key (compressed public key by default).
  const keyPair = ECPair.makeRandom({ network: BITCOIN_NETWORK });
  const pubkeyBuffer = Buffer.from(keyPair.publicKey);

  // Standard P2PKH locking script: OP_DUP OP_HASH160 <20-byte pubKeyHash> OP_EQUALVERIFY OP_CHECKSIG
  const p2pkh = bitcoin.payments.p2pkh({
    pubkey: pubkeyBuffer,
    network: BITCOIN_NETWORK,
  });
  const pubKeyHash = bitcoin.crypto.hash160(pubkeyBuffer);

  return {
    network: networkName,
    address: p2pkh.address,
    publicKey: pubkeyBuffer.toString('hex'),
    privateKeyWIF: keyPair.toWIF(),
    pubKeyHash: pubKeyHash.toString('hex'),
    scriptPubKeyHex: p2pkh.output.toString('hex'),
    scriptPubKeyAsm: bitcoin.script.toASM(p2pkh.output),
    createdAt: new Date().toISOString(),
  };
}

/**
 * Validates required fields of an existing wallet JSON before displaying it.
 * @param {object} wallet
 */
function assertValidExistingWallet(wallet) {
  const requiredFields = [
    'network',
    'address',
    'publicKey',
    'privateKeyWIF',
    'pubKeyHash',
    'scriptPubKeyHex',
    'scriptPubKeyAsm',
  ];
  for (const field of requiredFields) {
    if (typeof wallet?.[field] !== 'string' || wallet[field].trim() === '') {
      throw new Error(`Existing wallet is missing "${field}". Re-run with --force to regenerate.`);
    }
  }
  if (!VALID_NETWORKS.has(wallet.network)) {
    throw new Error(
      `Existing wallet has invalid network "${wallet.network}". Re-run with --force to regenerate.`
    );
  }
}

/**
 * Prints wallet details and Testnet faucet instructions for lab verification.
 * @param {object} wallet
 */
function printWalletSummary(wallet) {
  const isTestnet4 = wallet.network === 'testnet4';
  const { explorerBase } = getNetworkConfig(isTestnet4);
  const spendFlag = isTestnet4 ? ' --testnet4' : '';

  console.log(`=== Task 1: P2PKH Wallet (${isTestnet4 ? 'Testnet4' : 'Testnet3'}) ===`);
  console.log(`Network         : ${wallet.network}`);
  console.log(`Address         : ${wallet.address}`);
  console.log(`Public Key (Hex): ${wallet.publicKey}`);
  // Printed for lab demo/debugging only; Code/data/*.json is gitignored. Never use on mainnet.
  console.log(`Private Key(WIF): ${wallet.privateKeyWIF}  [TESTNET DEMO ONLY]`);
  console.log(`PubKey Hash160  : ${wallet.pubKeyHash}`);
  console.log(`scriptPubKey ASM: ${wallet.scriptPubKeyAsm}`);
  console.log(`scriptPubKey Hex: ${wallet.scriptPubKeyHex}`);
  console.log('');
  console.log('Next steps:');
  console.log(`1. Fund this address via a Bitcoin ${isTestnet4 ? 'Testnet4' : 'Testnet3'} faucet.`);
  console.log(`2. Track UTXOs: ${explorerBase}/address/${wallet.address}`);
  console.log(
    `3. Spend funds: node src/p2pkh/spend_p2pkh.js [destination_address] [amount_sats]${spendFlag}`
  );
}

/**
 * Parses and validates supported CLI flags.
 * @param {string[]} argv
 */
function parseCliArgs(argv) {
  const allowedFlags = new Set(['--force', '--testnet4']);
  for (const arg of argv) {
    if (!allowedFlags.has(arg)) {
      throw new Error(
        `Unknown argument "${arg}". Usage: node src/p2pkh/generate_p2pkh.js [--testnet4] [--force]`
      );
    }
  }
  return {
    forceOverwrite: argv.includes('--force'),
    useTestnet4: argv.includes('--testnet4'),
  };
}

function main() {
  const { forceOverwrite, useTestnet4 } = parseCliArgs(process.argv.slice(2));
  const { networkName } = getNetworkConfig(useTestnet4);

  // Guard against accidentally overwriting an already-funded wallet.
  if (!forceOverwrite && fs.existsSync(WALLET_PATH)) {
    const existingRaw = fs.readFileSync(WALLET_PATH, 'utf8').trim();
    if (existingRaw.length > 0) {
      let existingWallet;
      try {
        existingWallet = JSON.parse(existingRaw);
      } catch {
        throw new Error(`Existing wallet file at ${WALLET_PATH} is corrupted JSON. Re-run with --force.`);
      }
      assertValidExistingWallet(existingWallet);
      console.log(`Existing wallet found at: ${WALLET_PATH}`);
      console.log('Pass --force to generate a new key pair and overwrite it.\n');
      printWalletSummary(existingWallet);
      return;
    }
  }

  const wallet = createP2pkhWallet(networkName);

  fs.mkdirSync(path.dirname(WALLET_PATH), { recursive: true });
  fs.writeFileSync(WALLET_PATH, JSON.stringify(wallet, null, 2) + '\n', 'utf8');

  console.log(`Saved new P2PKH wallet to: ${WALLET_PATH}\n`);
  printWalletSummary(wallet);
}

try {
  main();
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
}
