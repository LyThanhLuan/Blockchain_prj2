/**
 * Spend a 2-of-2 P2SH multisig UTXO on Bitcoin Testnet.
 *
 * Usage:
 *   node src/multisig/spend_multisig.js <destination_address> [amount_sats]
 *     [--dry-run] [--testnet3|--testnet4]
 *
 * Omit amount_sats to send the selected UTXO minus the estimated fee.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import { ECPair, NETWORK } from '../config.js';
import {
  broadcastTransaction,
  fetchJson,
  fetchText,
  getFeeRate,
  selectUtxo,
} from '../utils/api.js';
import { inspectScript } from '../utils/scriptInspector.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WALLET_PATH = path.resolve(__dirname, '../../data/multisig_wallet.json');

const VALID_NETWORKS = new Set(['testnet', 'testnet3', 'testnet4']);
const DUST_LIMIT_SATS = 546;
const MAX_DER_SIGNATURE_BYTES = 73;

function compactSizeLength(value) {
  if (value < 0xfd) return 1;
  if (value <= 0xffff) return 3;
  return 5;
}

function scriptPushPrefixLength(length) {
  if (length < 0x4c) return 1;
  if (length <= 0xff) return 2;
  if (length <= 0xffff) return 3;
  return 5;
}

function outputSize(script) {
  return 8 + compactSizeLength(script.length) + script.length;
}

/**
 * Conservative serialized size for one legacy P2SH 2-of-2 input.
 * The scriptSig contains OP_0, two maximum-sized signatures, and the redeem script.
 */
function estimateMaxInputSize(redeemScript) {
  const scriptSigLength =
    1 +
    2 * (1 + MAX_DER_SIGNATURE_BYTES) +
    scriptPushPrefixLength(redeemScript.length) +
    redeemScript.length;

  return 32 + 4 + compactSizeLength(scriptSigLength) + scriptSigLength + 4;
}

function estimateMaxTxSize(destinationScript, changeScript, redeemScript) {
  const outputScripts = changeScript
    ? [destinationScript, changeScript]
    : [destinationScript];

  return (
    4 +
    compactSizeLength(1) +
    compactSizeLength(outputScripts.length) +
    4 +
    estimateMaxInputSize(redeemScript) +
    outputScripts.reduce((total, script) => total + outputSize(script), 0)
  );
}

function planAmounts({
  utxoValue,
  requestedAmount,
  feeRate,
  destinationScript,
  changeScript,
  redeemScript,
}) {
  const feeForOneOutput = Math.ceil(
    estimateMaxTxSize(destinationScript, null, redeemScript) * feeRate
  );

  if (requestedAmount === null) {
    const sendAmount = utxoValue - feeForOneOutput;

    if (sendAmount < DUST_LIMIT_SATS) {
      throw new Error(
        `UTXO ${utxoValue} sats không đủ sau phí ước tính ${feeForOneOutput} sats.`
      );
    }

    return { sendAmount, changeAmount: 0 };
  }

  if (requestedAmount < DUST_LIMIT_SATS) {
    throw new Error(`Số tiền gửi phải từ ${DUST_LIMIT_SATS} sats trở lên.`);
  }

  if (utxoValue - requestedAmount < feeForOneOutput) {
    throw new Error(
      `Không đủ tiền: cần ít nhất ${requestedAmount + feeForOneOutput} sats gồm cả phí.`
    );
  }

  const feeForTwoOutputs = Math.ceil(
    estimateMaxTxSize(destinationScript, changeScript, redeemScript) * feeRate
  );
  const possibleChange = utxoValue - requestedAmount - feeForTwoOutputs;

  if (possibleChange >= DUST_LIMIT_SATS) {
    return { sendAmount: requestedAmount, changeAmount: possibleChange };
  }

  // Bỏ output tiền thừa dưới dust; phần còn lại được tính vào phí.
  return { sendAmount: requestedAmount, changeAmount: 0 };
}

function validator(pubkey, messageHash, signature) {
  return ecc.verify(messageHash, pubkey, signature);
}

function parseCliArgs(argv) {
  const allowedFlags = new Set(['--dry-run', '--testnet3', '--testnet4']);
  const flags = new Set();
  const positional = [];

  for (const arg of argv) {
    if (arg.startsWith('--')) {
      if (!allowedFlags.has(arg)) {
        throw new Error(
          `Cờ không hợp lệ "${arg}". Dùng: --dry-run, --testnet3 hoặc --testnet4.`
        );
      }
      flags.add(arg);
    } else {
      positional.push(arg);
    }
  }

  if (flags.has('--testnet3') && flags.has('--testnet4')) {
    throw new Error('Không thể dùng đồng thời --testnet3 và --testnet4.');
  }

  if (positional.length < 1 || positional.length > 2) {
    throw new Error(
      'Cách dùng: node src/multisig/spend_multisig.js <destination_address> [amount_sats] [--dry-run] [--testnet3|--testnet4]'
    );
  }

  let amountArg = null;
  if (positional[1] !== undefined) {
    if (!/^\d+$/.test(positional[1])) {
      throw new Error('amount_sats phải là số nguyên dương.');
    }

    amountArg = Number(positional[1]);
    if (!Number.isSafeInteger(amountArg) || amountArg <= 0) {
      throw new Error('amount_sats phải là số nguyên dương hợp lệ.');
    }
  }

  return {
    destinationAddress: positional[0],
    amountArg,
    dryRun: flags.has('--dry-run'),
    testnet3: flags.has('--testnet3'),
    testnet4: flags.has('--testnet4'),
  };
}

function resolveEndpoints(walletNetwork, flags) {
  const normalizedWalletNetwork =
    walletNetwork === 'testnet4' ? 'testnet4' : 'testnet3';

  const selectedNetwork = flags.testnet4
    ? 'testnet4'
    : flags.testnet3
      ? 'testnet3'
      : normalizedWalletNetwork;

  if (
    (flags.testnet3 || flags.testnet4) &&
    selectedNetwork !== normalizedWalletNetwork
  ) {
    console.warn(
      `Cảnh báo: ví ghi network ${normalizedWalletNetwork}, đang chọn ${selectedNetwork}.`
    );
  }

  if (process.env.MEMPOOL_API_BASE) {
    const apiBase = process.env.MEMPOOL_API_BASE.replace(/\/+$/, '');
    return {
      networkName: selectedNetwork,
      label: `${selectedNetwork} (custom API)`,
      apiBase,
      explorerBase: apiBase.replace(/\/api$/, ''),
    };
  }

  const chainPath = selectedNetwork === 'testnet4' ? 'testnet4' : 'testnet';

  return {
    networkName: selectedNetwork,
    label: selectedNetwork === 'testnet4' ? 'Testnet4' : 'Testnet3',
    apiBase: `https://mempool.space/${chainPath}/api`,
    explorerBase: `https://mempool.space/${chainPath}`,
  };
}

function loadAndValidateWallet() {
  if (!fs.existsSync(WALLET_PATH)) {
    throw new Error(
      `Không tìm thấy ${WALLET_PATH}. Hãy chạy create_multisig.js trước.`
    );
  }

  let wallet;
  try {
    wallet = JSON.parse(fs.readFileSync(WALLET_PATH, 'utf8'));
  } catch {
    throw new Error(`File ví ${WALLET_PATH} không phải JSON hợp lệ.`);
  }

  const requiredFields = [
    'wif1',
    'publicKey1Hex',
    'wif2',
    'publicKey2Hex',
    'redeemScriptHex',
    'address',
    'scriptPubKeyHex',
  ];

  for (const field of requiredFields) {
    if (typeof wallet[field] !== 'string' || wallet[field].trim() === '') {
      throw new Error(`File ví thiếu hoặc sai trường "${field}".`);
    }
  }

  if (wallet.network && !VALID_NETWORKS.has(wallet.network)) {
    throw new Error(`Network trong file ví không được hỗ trợ: "${wallet.network}".`);
  }

  let keyPair1;
  let keyPair2;
  try {
    keyPair1 = ECPair.fromWIF(wallet.wif1, NETWORK);
    keyPair2 = ECPair.fromWIF(wallet.wif2, NETWORK);
  } catch (error) {
    throw new Error(`WIF trong file ví không hợp lệ: ${error.message}`);
  }

  const publicKey1 = Buffer.from(keyPair1.publicKey);
  const publicKey2 = Buffer.from(keyPair2.publicKey);

  if (publicKey1.toString('hex') !== wallet.publicKey1Hex.toLowerCase()) {
    throw new Error('WIF thứ nhất không khớp publicKey1Hex.');
  }
  if (publicKey2.toString('hex') !== wallet.publicKey2Hex.toLowerCase()) {
    throw new Error('WIF thứ hai không khớp publicKey2Hex.');
  }
  if (publicKey1.equals(publicKey2)) {
    throw new Error('Hai public key phải khác nhau để tạo ví 2-of-2.');
  }

  const redeemScript = bitcoin.script.compile([
    bitcoin.opcodes.OP_2,
    publicKey1,
    publicKey2,
    bitcoin.opcodes.OP_2,
    bitcoin.opcodes.OP_CHECKMULTISIG,
  ]);

  if (redeemScript.toString('hex') !== wallet.redeemScriptHex.toLowerCase()) {
    throw new Error('Redeem script trong file ví không khớp với hai WIF.');
  }

  const p2sh = bitcoin.payments.p2sh({
    redeem: { output: redeemScript, network: NETWORK },
    network: NETWORK,
  });

  if (!p2sh.address || !p2sh.output) {
    throw new Error('Không thể tái tạo địa chỉ P2SH từ redeem script.');
  }
  if (p2sh.address !== wallet.address) {
    throw new Error('Địa chỉ trong file ví không khớp với redeem script.');
  }
  if (p2sh.output.toString('hex') !== wallet.scriptPubKeyHex.toLowerCase()) {
    throw new Error('scriptPubKey trong file ví không khớp với địa chỉ multisig.');
  }

  return {
    wallet,
    keyPair1,
    keyPair2,
    redeemScript,
    expectedScriptPubKey: p2sh.output,
  };
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const { wallet, keyPair1, keyPair2, redeemScript, expectedScriptPubKey } =
    loadAndValidateWallet();

  const endpoints = resolveEndpoints(wallet.network || 'testnet3', cli);

  let destinationScript;
  try {
    destinationScript = bitcoin.address.toOutputScript(
      cli.destinationAddress,
      NETWORK
    );
  } catch (error) {
    throw new Error(
      `Địa chỉ nhận không hợp lệ cho Bitcoin Testnet: ${error.message}`
    );
  }

  console.log(`=== Chi tiêu ví multisig 2-of-2 (${endpoints.label}) ===`);
  console.log(`Ví nguồn    : ${wallet.address}`);
  console.log(`Địa chỉ nhận: ${cli.destinationAddress}`);

  const utxoUrl = `${endpoints.apiBase}/address/${encodeURIComponent(wallet.address)}/utxo`;
  const utxos = await fetchJson(utxoUrl);

  if (!Array.isArray(utxos) || utxos.length === 0) {
    throw new Error(
      `Không tìm thấy UTXO cho ${wallet.address}. Hãy nạp Testnet BTC vào ví trước.`
    );
  }

  const utxo = selectUtxo(utxos);
  if (!utxo) {
    throw new Error('Không chọn được UTXO để chi tiêu.');
  }
  if (
    !/^[0-9a-f]{64}$/i.test(utxo.txid) ||
    !Number.isSafeInteger(utxo.vout) ||
    utxo.vout < 0 ||
    !Number.isSafeInteger(utxo.value) ||
    utxo.value <= 0
  ) {
    throw new Error('Mempool API trả về UTXO không hợp lệ.');
  }

  const status = utxo.status?.confirmed
    ? 'confirmed'
    : 'unconfirmed (in mempool)';
  console.log(
    `UTXO được chọn: ${utxo.txid}:${utxo.vout} (${utxo.value} sats, ${status})`
  );

  const previousTxHex = (
    await fetchText(`${endpoints.apiBase}/tx/${utxo.txid}/hex`)
  ).trim();

  const previousTx = bitcoin.Transaction.fromHex(previousTxHex);
  if (previousTx.getId() !== utxo.txid) {
    throw new Error('TXID của giao dịch đầu vào tải về không khớp UTXO.');
  }

  const previousOutput = previousTx.outs[utxo.vout];
  if (!previousOutput || previousOutput.value !== utxo.value) {
    throw new Error('Output của giao dịch đầu vào không khớp dữ liệu UTXO.');
  }
  if (!previousOutput.script.equals(expectedScriptPubKey)) {
    throw new Error('UTXO không bị khóa bởi scriptPubKey của ví multisig này.');
  }

  const feeRate = await getFeeRate(endpoints.apiBase);
  const { sendAmount, changeAmount } = planAmounts({
    utxoValue: utxo.value,
    requestedAmount: cli.amountArg,
    feeRate,
    destinationScript,
    changeScript: expectedScriptPubKey,
    redeemScript,
  });

  const psbt = new bitcoin.Psbt({ network: NETWORK });
  psbt.addInput({
    hash: utxo.txid,
    index: utxo.vout,
    nonWitnessUtxo: Buffer.from(previousTxHex, 'hex'),
    redeemScript,
  });
  psbt.addOutput({
    address: cli.destinationAddress,
    value: sendAmount,
  });

  if (changeAmount > 0) {
    psbt.addOutput({
      address: wallet.address,
      value: changeAmount,
    });
  }

  // 2-of-2: cả hai khóa phải ký cùng input.
  psbt.signInput(0, keyPair1);
  psbt.signInput(0, keyPair2);

  const partialSignatures = psbt.data.inputs[0].partialSig || [];
  const signedPublicKeys = new Set(
    partialSignatures.map((signature) => signature.pubkey.toString('hex'))
  );
  const expectedPublicKeys = new Set([
    wallet.publicKey1Hex.toLowerCase(),
    wallet.publicKey2Hex.toLowerCase(),
  ]);

  if (
    partialSignatures.length !== 2 ||
    signedPublicKeys.size !== 2 ||
    [...expectedPublicKeys].some((publicKey) => !signedPublicKeys.has(publicKey))
  ) {
    throw new Error('Cần đúng hai chữ ký, tương ứng với cả hai public key của ví.');
  }

  if (!psbt.validateSignaturesOfInput(0, validator)) {
    throw new Error('Xác minh chữ ký ECDSA thất bại.');
  }

  psbt.finalizeAllInputs();

  const tx = psbt.extractTransaction();
  const rawTxHex = tx.toHex();
  const vsize = tx.virtualSize();
  const actualFee = utxo.value - sendAmount - changeAmount;
  const actualFeeRate = actualFee / vsize;
  const minimumFee = Math.ceil(vsize * feeRate);

  if (actualFee < minimumFee) {
    throw new Error(
      `Phí giao dịch (${actualFee} sats) thấp hơn yêu cầu (${minimumFee} sats).`
    );
  }
  if (tx.outs.some((output) => output.value < DUST_LIMIT_SATS)) {
    throw new Error(`Giao dịch có output thấp hơn dust limit ${DUST_LIMIT_SATS} sats.`);
  }

  console.log(`Gửi đi : ${sendAmount} sats`);
  if (changeAmount > 0) {
    console.log(`Tiền thừa: ${changeAmount} sats -> ${wallet.address}`);
  }
  console.log(
    `Phí    : ${actualFee} sats (${actualFeeRate.toFixed(2)} sat/vB; mục tiêu ${feeRate} sat/vB)`
  );

  console.log('\n--- Script giao dịch ---');
  console.log(`Redeem script: ${bitcoin.script.toASM(redeemScript)}`);
  inspectScript(
    'Unlocking script (OP_0 <signature1> <signature2> <redeemScript>)',
    tx.ins[0].script
  );
  console.log(`Raw transaction: ${rawTxHex}`);

  if (cli.dryRun) {
    console.log(`\nDry run: chưa broadcast. TXID dự kiến: ${tx.getId()}`);
    return;
  }

  const txid = await broadcastTransaction(endpoints.apiBase, rawTxHex);
  if (txid.toLowerCase() !== tx.getId().toLowerCase()) {
    throw new Error(`TXID Mempool trả về không khớp giao dịch đã ký: ${txid}`);
  }

  const explorerUrl = `${endpoints.explorerBase}/tx/${txid}`;
  console.log('\nBroadcast thành công.');
  console.log(`TXID: ${txid}`);
  console.log(`Mempool: ${explorerUrl}`);

  wallet.lastTransaction = {
    network: endpoints.networkName,
    fundingTxid: utxo.txid,
    fundingVout: utxo.vout,
    fundingValueSats: utxo.value,
    spendTxid: txid,
    destinationAddress: cli.destinationAddress,
    sendAmountSats: sendAmount,
    changeAmountSats: changeAmount,
    feeSats: actualFee,
    explorerUrl,
    broadcastedAt: new Date().toISOString(),
  };

  fs.writeFileSync(WALLET_PATH, `${JSON.stringify(wallet, null, 2)}\n`, 'utf8');
}

main().catch((error) => {
  console.error(`Lỗi: ${error.message}`);
  process.exitCode = 1;
});