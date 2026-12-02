import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPair, NETWORK } from '../config.js';
import { inspectScript } from '../utils/scriptInspector.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WALLET_PATH = path.resolve(__dirname, '../../data/multisig_wallet.json');
const VALID_NETWORKS = new Set(['testnet3', 'testnet4']);

function getNetworkConfig(useTestnet4) {
  const network = useTestnet4 ? 'testnet4' : 'testnet3';
  const chainPath = useTestnet4 ? 'testnet4' : 'testnet';

  return {
    network,
    apiBase: `https://mempool.space/${chainPath}/api`,
    explorerBase: `https://mempool.space/${chainPath}`,
  };
}

function createMultisigWallet(network) {
  const keyPair1 = ECPair.makeRandom({ network: NETWORK });
  const keyPair2 = ECPair.makeRandom({ network: NETWORK });
  const pubkey1 = Buffer.from(keyPair1.publicKey);
  const pubkey2 = Buffer.from(keyPair2.publicKey);

  const redeemScript = bitcoin.script.compile([
    bitcoin.opcodes.OP_2,
    pubkey1,
    pubkey2,
    bitcoin.opcodes.OP_2,
    bitcoin.opcodes.OP_CHECKMULTISIG,
  ]);

  const p2sh = bitcoin.payments.p2sh({
    redeem: { output: redeemScript, network: NETWORK },
    network: NETWORK,
  });

  if (!p2sh.address || !p2sh.output) {
    throw new Error('Không tạo được địa chỉ P2SH multisig.');
  }

  return {
    network,
    wif1: keyPair1.toWIF(),
    publicKey1Hex: pubkey1.toString('hex'),
    wif2: keyPair2.toWIF(),
    publicKey2Hex: pubkey2.toString('hex'),
    redeemScriptHex: redeemScript.toString('hex'),
    address: p2sh.address,
    scriptPubKeyHex: p2sh.output.toString('hex'),
    scriptPubKeyAsm: bitcoin.script.toASM(p2sh.output),
    createdAt: new Date().toISOString(),
  };
}

function validateWallet(wallet) {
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
    if (typeof wallet?.[field] !== 'string' || wallet[field].trim() === '') {
      throw new Error(
        `File ví thiếu "${field}". Hãy kiểm tra file hoặc chạy lại với --force.`
      );
    }
  }

  if (wallet.network && !VALID_NETWORKS.has(wallet.network)) {
    throw new Error(`Network trong file ví không hợp lệ: "${wallet.network}".`);
  }
}

function loadOrCreateWallet({ force, network }) {
  if (!force && fs.existsSync(WALLET_PATH)) {
    let wallet;

    try {
      wallet = JSON.parse(fs.readFileSync(WALLET_PATH, 'utf8'));
    } catch {
      throw new Error(
        `File ví ${WALLET_PATH} không đọc được hoặc JSON bị lỗi. Chạy lại với --force để tạo ví mới.`
      );
    }

    validateWallet(wallet);
    console.log(`Dùng ví hiện có: ${WALLET_PATH}`);
    return wallet;
  }

  const wallet = createMultisigWallet(network);
  fs.mkdirSync(path.dirname(WALLET_PATH), { recursive: true });
  fs.writeFileSync(WALLET_PATH, `${JSON.stringify(wallet, null, 2)}\n`, 'utf8');
  console.log(`Đã lưu ví mới: ${WALLET_PATH}`);
  return wallet;
}

async function main() {
  const args = process.argv.slice(2);
  const allowedArgs = new Set(['--force', '--testnet4']);

  for (const arg of args) {
    if (!allowedArgs.has(arg)) {
      throw new Error(
        'Tham số không hợp lệ. Dùng: node src/multisig/create_multisig.js [--testnet4] [--force]'
      );
    }
  }

  const config = getNetworkConfig(args.includes('--testnet4'));
  const wallet = loadOrCreateWallet({
    force: args.includes('--force'),
    network: config.network,
  });

  const walletNetwork = wallet.network || 'testnet3';
  const walletConfig = getNetworkConfig(walletNetwork === 'testnet4');

  console.log('\n=== VÍ P2SH MULTISIG 2-OF-2 ===');
  console.log(`Network          : ${walletNetwork}`);
  console.log(`Address          : ${wallet.address}`);
  console.log(`Public Key 1     : ${wallet.publicKey1Hex}`);
  console.log(`Public Key 2     : ${wallet.publicKey2Hex}`);
  console.log(`Redeem Script    : ${wallet.redeemScriptHex}`);
  console.log(`scriptPubKey ASM : ${wallet.scriptPubKeyAsm || '(không có)'}`);
  console.log(`Mempool          : ${walletConfig.explorerBase}/address/${wallet.address}`);
  console.log(`UTXO API         : ${walletConfig.apiBase}/address/${wallet.address}/utxo`);

  inspectScript('2-of-2 Redeem Script', Buffer.from(wallet.redeemScriptHex, 'hex'));
  inspectScript('P2SH Locking Script (scriptPubKey)', Buffer.from(wallet.scriptPubKeyHex, 'hex'));
}

main().catch((error) => {
  console.error(`Lỗi: ${error.message}`);
  process.exitCode = 1;
});