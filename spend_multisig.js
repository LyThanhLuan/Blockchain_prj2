import fs from 'node:fs';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPair, NETWORK, FEE_SATOSHIS } from '../config.js';
import { getUtxos, getRawTxHex, broadcastTx } from '../utils/api.js';
import { inspectScript } from '../utils/scriptInspector.js';

const walletPath = new URL('../../data/multisig_wallet.json', import.meta.url);
const wallet = JSON.parse(fs.readFileSync(walletPath, 'utf8'));

const keyPair1 = ECPair.fromWIF(wallet.wif1, NETWORK);
const keyPair2 = ECPair.fromWIF(wallet.wif2, NETWORK);
const redeemScript = Buffer.from(wallet.redeemScriptHex, 'hex');

const destinationAddress = process.argv[2] || wallet.address;

async function main() {
  const utxos = await getUtxos(wallet.address);
  if (utxos.length === 0) {
    console.log(`Địa chỉ P2SH ${wallet.address} chưa có UTXO. Hãy xin coin từ Faucet trước.`);
    return;
  }

  const utxo = utxos[0];
  if (utxo.value <= FEE_SATOSHIS) {
    throw new Error(`Số dư UTXO (${utxo.value} sat) không đủ trả phí mạng (${FEE_SATOSHIS} sat).`);
  }

  const rawTxHex = await getRawTxHex(utxo.txid);
  const sendAmount = utxo.value - FEE_SATOSHIS;

  // Dựng giao dịch chi tiêu P2SH và cung cấp redeemScript
  const psbt = new bitcoin.Psbt({ network: NETWORK });
  psbt.addInput({
    hash: utxo.txid,
    index: utxo.vout,
    nonWitnessUtxo: Buffer.from(rawTxHex, 'hex'),
    redeemScript,
  });
  psbt.addOutput({
    address: destinationAddress,
    value: sendAmount,
  });

  // Ký lần lượt bằng cả 2 Private Key (2-of-2)
  psbt.signInput(0, keyPair1);
  psbt.signInput(0, keyPair2);
  psbt.finalizeAllInputs();

  const tx = psbt.extractTransaction();
  const txHex = tx.toHex();

  console.log('=== CHI TIÊU QUỸ 2-OF-2 MULTISIG ===');
  console.log(`Input UTXO: ${utxo.txid}:${utxo.vout} (${utxo.value} sat)`);
  console.log(`Gửi tới:    ${destinationAddress} (${sendAmount} sat | Phí: ${FEE_SATOSHIS} sat)`);
  inspectScript('P2SH Unlocking Script (scriptSig = OP_0 <sig1> <sig2> <redeemScript>)', tx.ins[0].script);

  const broadcastedTxid = await broadcastTx(txHex);
  console.log('\nBroadcast thành công! TXID:', broadcastedTxid);
}

main().catch((err) => console.error('Lỗi:', err.message));