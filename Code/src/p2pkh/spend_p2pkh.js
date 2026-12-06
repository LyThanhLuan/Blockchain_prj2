/**
 * Task 1 (Step 2): Spend a P2PKH UTXO on Bitcoin Testnet.
 * Loads keys from Code/data/p2pkh_wallet.json, fetches UTXOs and previous raw TX
 * from mempool.space, builds & signs a PSBT, inspects scriptSig, and broadcasts.
 *
 * Usage:
 *   node src/p2pkh/spend_p2pkh.js [destination_address] [amount_sats] [--dry-run] [--testnet3|--testnet4]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import * as ecc from '@bitcoinerlab/secp256k1';
import { inspectScript } from '../utils/scriptInspector.js';
import { broadcastTransaction, getFeeRate, fetchText, fetchJson, selectUtxo, resolveNetworkEndpoints, validator, parseCliArgs } from '../utils/api.js';

bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);

const BITCOIN_NETWORK = bitcoin.networks.testnet;
const VALID_WALLET_NETWORKS = new Set(['testnet', 'testnet3', 'testnet4']);
const DUST_LIMIT_SATS = 546;
// Worst-case compressed P2PKH input size: 32 txid + 4 vout + 1 varint + 108 scriptSig (73B DER+sighash + 33B pubkey) + 4 seq.
const MAX_P2PKH_INPUT_BYTES = 149;
const P2PKH_OUTPUT_BYTES = 34; // 8 value + 1 varint + 25 scriptPubKey
const TX_OVERHEAD_BYTES = 10; // 4 version + 1 vin count + 1 vout count + 4 locktime

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WALLET_PATH = path.resolve(__dirname, '../../data/p2pkh_wallet.json');

/**
 * Loads wallet JSON and verifies all key, hash, address, and script fields match privateKeyWIF.
 * @returns {{ wallet: object, keyPair: object, expectedScriptPubKey: Buffer }}
 */
function loadAndValidateWallet() {
  if (!fs.existsSync(WALLET_PATH)) {
    throw new Error(`Wallet file not found at ${WALLET_PATH}. Run generate_p2pkh.js first.`);
  }
  const raw = fs.readFileSync(WALLET_PATH, 'utf8').trim();
  if (!raw) {
    throw new Error(`Wallet file ${WALLET_PATH} is empty. Run generate_p2pkh.js first.`);
  }

  let wallet;
  try {
    wallet = JSON.parse(raw);
  } catch {
    throw new Error(`Wallet file ${WALLET_PATH} contains invalid JSON.`);
  }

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
    if (typeof wallet[field] !== 'string' || wallet[field].trim() === '') {
      throw new Error(`Wallet JSON is missing or has invalid field "${field}".`);
    }
  }

  if (!VALID_WALLET_NETWORKS.has(wallet.network)) {
    throw new Error(
      `Unsupported wallet network "${wallet.network}". Expected "testnet3" or "testnet4".`
    );
  }

  let keyPair;
  try {
    keyPair = ECPair.fromWIF(wallet.privateKeyWIF, BITCOIN_NETWORK);
  } catch (err) {
    throw new Error(`Invalid Testnet WIF private key in wallet JSON: ${err.message}`);
  }

  // Verify compressed public key, hash160, address, and scriptPubKey all derive from privateKeyWIF.
  const pubkeyBuffer = Buffer.from(keyPair.publicKey);
  const derivedPubKeyHex = pubkeyBuffer.toString('hex');
  if (derivedPubKeyHex !== wallet.publicKey.toLowerCase()) {
    throw new Error('Wallet integrity mismatch: "publicKey" does not match "privateKeyWIF".');
  }

  const derivedPubKeyHash = bitcoin.crypto.hash160(pubkeyBuffer).toString('hex');
  if (derivedPubKeyHash !== wallet.pubKeyHash.toLowerCase()) {
    throw new Error('Wallet integrity mismatch: "pubKeyHash" does not match "publicKey".');
  }

  const derived = bitcoin.payments.p2pkh({
    pubkey: pubkeyBuffer,
    network: BITCOIN_NETWORK,
  });
  if (derived.address !== wallet.address) {
    throw new Error(
      `Wallet integrity mismatch: WIF derives ${derived.address}, expected ${wallet.address}.`
    );
  }

  const derivedScriptHex = derived.output.toString('hex');
  if (derivedScriptHex !== wallet.scriptPubKeyHex.toLowerCase()) {
    throw new Error('Wallet integrity mismatch: "scriptPubKeyHex" does not match P2PKH output.');
  }

  const derivedScriptAsm = bitcoin.script.toASM(derived.output);
  if (derivedScriptAsm !== wallet.scriptPubKeyAsm.trim()) {
    throw new Error('Wallet integrity mismatch: "scriptPubKeyAsm" does not match P2PKH output.');
  }

  return { wallet, keyPair, expectedScriptPubKey: derived.output };
}

/**
 * Estimates worst-case serialized legacy P2PKH transaction size in bytes.
 * Using MAX_P2PKH_INPUT_BYTES (73-byte max DER signature + sighash) guarantees
 * the post-signing actual fee rate will meet or exceed targetFeeRate.
 * @param {number} destScriptLength - Output script length of destination address.
 * @param {boolean} hasChangeOutput - Whether a P2PKH change output is included.
 */
function estimateMaxTxBytes(destScriptLength, hasChangeOutput) {
  const destOutputBytes = 8 + 1 + destScriptLength;
  const changeOutputBytes = hasChangeOutput ? P2PKH_OUTPUT_BYTES : 0;
  return TX_OVERHEAD_BYTES + MAX_P2PKH_INPUT_BYTES + destOutputBytes + changeOutputBytes;
}

/**
 * Computes sendAmount, changeAmount, and target fee while preventing dust outputs.
 * @param {number} utxoValue
 * @param {number|null} requestedAmount
 * @param {number} feeRate
 * @param {number} destScriptLength
 */
function planAmounts(utxoValue, requestedAmount, feeRate, destScriptLength) {
  const feeOneOutput = Math.ceil(estimateMaxTxBytes(destScriptLength, false) * feeRate);

  if (requestedAmount === null) {
    const sendAmount = utxoValue - feeOneOutput;
    if (sendAmount < DUST_LIMIT_SATS) {
      throw new Error(
        `Insufficient UTXO value (${utxoValue} sats) after ${feeOneOutput} sat fee; below dust limit (${DUST_LIMIT_SATS} sats).`
      );
    }
    return { sendAmount, changeAmount: 0, fee: feeOneOutput };
  }

  if (requestedAmount < DUST_LIMIT_SATS) {
    throw new Error(`Send amount (${requestedAmount} sats) is below dust limit (${DUST_LIMIT_SATS} sats).`);
  }

  // First verify the UTXO can cover at least a 1-output transaction.
  if (utxoValue - requestedAmount < feeOneOutput) {
    throw new Error(
      `Insufficient funds: UTXO has ${utxoValue} sats, need at least ${requestedAmount + feeOneOutput} sats (incl. ${feeOneOutput} sat fee).`
    );
  }

  const feeTwoOutputs = Math.ceil(estimateMaxTxBytes(destScriptLength, true) * feeRate);
  const potentialChange = utxoValue - requestedAmount - feeTwoOutputs;

  // Include a change output only if it is at or above the dust limit; otherwise absorb into fee.
  if (potentialChange >= DUST_LIMIT_SATS) {
    return { sendAmount: requestedAmount, changeAmount: potentialChange, fee: feeTwoOutputs };
  }

  const leftover = utxoValue - requestedAmount;
  console.log(
    `Change (${Math.max(0, potentialChange)} sats) is below dust limit (${DUST_LIMIT_SATS}); omitted to avoid dust output (fee=${leftover} sats).`
  );
  return { sendAmount: requestedAmount, changeAmount: 0, fee: leftover };
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2), {
    requireDestination: false,
    commandName: 'src/p2pkh/spend_p2pkh.js',
  });
  const { wallet, keyPair, expectedScriptPubKey } = loadAndValidateWallet();
  const endpoints = resolveNetworkEndpoints(wallet.network, {
    testnet3: cli.testnet3,
    testnet4: cli.testnet4,
  });

  // Validate destination address belongs to Bitcoin Testnet and get its output script length.
  const destinationAddress = cli.destinationArg || wallet.address;
  let destOutputScript;
  try {
    destOutputScript = bitcoin.address.toOutputScript(destinationAddress, BITCOIN_NETWORK);
  } catch (err) {
    throw new Error(`Invalid Bitcoin Testnet destination address "${destinationAddress}": ${err.message}`);
  }

  console.log(`=== Task 1: Spend P2PKH UTXO (${endpoints.label}) ===`);
  console.log(`Source Address     : ${wallet.address}`);
  console.log(`Destination Address: ${destinationAddress}`);

  // 1. Fetch UTXOs for the source P2PKH address.
  const utxos = await fetchJson(`${endpoints.apiBase}/address/${wallet.address}/utxo`);
  if (!Array.isArray(utxos) || utxos.length === 0) {
    throw new Error(
      `No UTXOs found for ${wallet.address} on ${endpoints.label}. Fund it via a faucet first.`
    );
  }

  const utxo = selectUtxo(utxos);
  const utxoStatus = utxo.status?.confirmed ? 'confirmed' : 'unconfirmed (in mempool)';
  console.log(`Selected UTXO      : ${utxo.txid}:${utxo.vout} (${utxo.value} sats, ${utxoStatus})`);

  // 2. Fetch and verify previous raw transaction (nonWitnessUtxo is required for legacy P2PKH).
  const prevTxHex = (await fetchText(`${endpoints.apiBase}/tx/${utxo.txid}/hex`)).trim();
  const prevTx = bitcoin.Transaction.fromHex(prevTxHex);
  if (prevTx.getId() !== utxo.txid) {
    throw new Error(`Fetched raw TX ID (${prevTx.getId()}) does not match UTXO TXID (${utxo.txid}).`);
  }

  const prevOut = prevTx.outs[utxo.vout];
  if (!prevOut || prevOut.value !== utxo.value) {
    throw new Error(`Fetched raw TX ${utxo.txid} does not match UTXO output ${utxo.vout}.`);
  }
  if (!prevOut.script.equals(expectedScriptPubKey)) {
    throw new Error(
      `UTXO ${utxo.txid}:${utxo.vout} scriptPubKey does not match source wallet ${wallet.address}.`
    );
  }

  // 3. Plan output values and fee, then build and sign the PSBT.
  const targetFeeRate = await getFeeRate(endpoints.apiBase);
  const { sendAmount, changeAmount } = planAmounts(
    utxo.value,
    cli.amountArg,
    targetFeeRate,
    destOutputScript.length
  );

  const psbt = new bitcoin.Psbt({ network: BITCOIN_NETWORK });
  psbt.addInput({
    hash: utxo.txid,
    index: utxo.vout,
    nonWitnessUtxo: Buffer.from(prevTxHex, 'hex'),
  });
  psbt.addOutput({
    address: destinationAddress,
    value: sendAmount,
  });

  if (changeAmount > 0) {
    psbt.addOutput({
      address: wallet.address,
      value: changeAmount,
    });
  }

  psbt.signInput(0, keyPair);
  if (!psbt.validateSignaturesOfInput(0, validator)) {
    throw new Error('ECDSA signature validation failed.');
  }
  psbt.finalizeAllInputs();

  const tx = psbt.extractTransaction();
  const rawTxHex = tx.toHex();
  const vsize = tx.virtualSize();
  const actualFee = utxo.value - sendAmount - changeAmount;
  const actualFeeRate = actualFee / vsize;
  const minRequiredFee = Math.ceil(vsize * targetFeeRate);

  // Verify post-signing fee meets both the target fee rate and no output is dust.
  if (actualFee < minRequiredFee) {
    throw new Error(
      `Actual fee (${actualFee} sats) is below target (${minRequiredFee} sats for ${vsize} vbytes at ${targetFeeRate} sat/vB).`
    );
  }
  if (tx.outs.some((out) => out.value < DUST_LIMIT_SATS)) {
    throw new Error(`Transaction contains an output below dust limit (${DUST_LIMIT_SATS} sats).`);
  }

  const scriptSigBuf = tx.ins[0].script;

  console.log(`Send Amount        : ${sendAmount} sats`);
  if (changeAmount > 0) {
    console.log(`Change Amount      : ${changeAmount} sats -> ${wallet.address}`);
  }
  console.log(
    `Fee                : ${actualFee} sats (${actualFeeRate.toFixed(2)} sat/vB; target >= ${targetFeeRate} sat/vB)`
  );
  console.log(`Virtual Size       : ${vsize} vbytes`);
  console.log('');
  console.log('--- Script Inspection ---');
  console.log(`scriptPubKey (Lock): ${wallet.scriptPubKeyAsm}`);
  console.log(`scriptSig  (Unlock): ${bitcoin.script.toASM(scriptSigBuf)}`);
  console.log(`scriptSig Hex      : ${scriptSigBuf.toString('hex')}`);
  console.log(`Signed Raw TX Hex  : ${rawTxHex}`);
  console.log('');

  if (cli.dryRun) {
    console.log(`Dry run complete (not broadcasted). Expected TXID: ${tx.getId()}`);
    return;
  }

  // 4. Broadcast only after all checks pass; persist TXID only after API confirms acceptance.
  const txid = await broadcastTransaction(endpoints.apiBase, rawTxHex);
  const explorerUrl = `${endpoints.explorerBase}/tx/${txid}`;

  console.log('=== Broadcast Successful ===');
  console.log(`TXID        : ${txid}`);
  console.log(`Explorer URL: ${explorerUrl}`);

  wallet.lastTransaction = {
    network: endpoints.networkName,
    fundingTxid: utxo.txid,
    fundingVout: utxo.vout,
    fundingValueSats: utxo.value,
    spendTxid: txid,
    destinationAddress,
    sendAmountSats: sendAmount,
    changeAmountSats: changeAmount,
    feeSats: actualFee,
    explorerUrl,
    broadcastedAt: new Date().toISOString(),
  };
  fs.writeFileSync(WALLET_PATH, JSON.stringify(wallet, null, 2) + '\n', 'utf8');
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
});
