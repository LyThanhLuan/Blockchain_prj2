import fs from 'node:fs';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPair, NETWORK } from '../config.js';
import { inspectScript } from '../utils/scriptInspector.js';

const walletPath = new URL('../../data/multisig_wallet.json', import.meta.url);

// 1. Sinh 2 cặp khóa độc lập cho mô hình 2-of-2
const keyPair1 = ECPair.makeRandom({ network: NETWORK });
const keyPair2 = ECPair.makeRandom({ network: NETWORK });
const pubkey1 = Buffer.from(keyPair1.publicKey);
const pubkey2 = Buffer.from(keyPair2.publicKey);

// 2. Biên dịch tường minh Redeem Script: OP_2 <pubkey1> <pubkey2> OP_2 OP_CHECKMULTISIG
const redeemScript = bitcoin.script.compile([
  bitcoin.opcodes.OP_2,
  pubkey1,
  pubkey2,
  bitcoin.opcodes.OP_2,
  bitcoin.opcodes.OP_CHECKMULTISIG,
]);

// 3. Bọc Redeem Script vào địa chỉ P2SH
const p2sh = bitcoin.payments.p2sh({
  redeem: { output: redeemScript, network: NETWORK },
  network: NETWORK,
});

const walletData = {
  wif1: keyPair1.toWIF(),
  publicKey1Hex: pubkey1.toString('hex'),
  wif2: keyPair2.toWIF(),
  publicKey2Hex: pubkey2.toString('hex'),
  redeemScriptHex: Buffer.from(redeemScript).toString('hex'),
  address: p2sh.address,
  scriptPubKeyHex: Buffer.from(p2sh.output).toString('hex'),
};

fs.mkdirSync(new URL('../../data/', import.meta.url), { recursive: true });
fs.writeFileSync(walletPath, JSON.stringify(walletData, null, 2));

console.log('=== TẠO VÍ 2-OF-2 MULTISIG (P2SH) THÀNH CÔNG ===');
console.log('Private Key 1 (WIF):', walletData.wif1);
console.log('Private Key 2 (WIF):', walletData.wif2);
console.log('P2SH Address:       ', walletData.address);
inspectScript('2-of-2 Redeem Script', redeemScript);
inspectScript('P2SH Locking Script (scriptPubKey)', p2sh.output);
console.log('\n-> Hãy nạp Testnet BTC vào địa chỉ P2SH trên trước khi chạy spend_multisig.js');