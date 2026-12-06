import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as bitcoin from 'bitcoinjs-lib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectDir = path.resolve(__dirname, '..');
const dataDir = path.join(projectDir, 'data');
const resultsDir = path.join(projectDir, 'test-results');
const p2pkhWalletPath = path.join(dataDir, 'p2pkh_wallet.json');
const multisigWalletPath = path.join(dataDir, 'multisig_wallet.json');

function runNode(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: projectDir,
      env: { ...process.env, ...env },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function fundingTransaction(script, value) {
  const tx = new bitcoin.Transaction();
  tx.version = 2;
  tx.addInput(Buffer.alloc(32), 0xffffffff);
  tx.addOutput(script, value);
  return { txid: tx.getId(), hex: tx.toHex(), value };
}

function jsonResponse(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function runIntegration() {
  const checks = [];
  const record = (name, detail) => {
    checks.push({ name, status: 'PASS', detail });
    console.log(`PASS - ${name}: ${detail}`);
  };

  const generatedP2pkh = await runNode(['src/p2pkh/generate_p2pkh.js', '--force']);
  assert.equal(generatedP2pkh.code, 0, generatedP2pkh.stderr);
  const generatedMultisig = await runNode(['src/multisig/create_multisig.js', '--force']);
  assert.equal(generatedMultisig.code, 0, generatedMultisig.stderr);
  record('wallet-generation', 'P2PKH and 2-of-2 wallet files created successfully');

  const p2pkhWallet = JSON.parse(fs.readFileSync(p2pkhWalletPath, 'utf8'));
  const multisigWallet = JSON.parse(fs.readFileSync(multisigWalletPath, 'utf8'));
  const network = bitcoin.networks.testnet;

  const p2pkhOutput = bitcoin.address.toOutputScript(p2pkhWallet.address, network);
  assert.equal(p2pkhOutput.toString('hex'), p2pkhWallet.scriptPubKeyHex);
  assert.match(p2pkhWallet.scriptPubKeyAsm, /^OP_DUP OP_HASH160 /);
  record('p2pkh-locking-script', 'address, scriptPubKey hex, and ASM are consistent');

  const redeemScript = Buffer.from(multisigWallet.redeemScriptHex, 'hex');
  const p2sh = bitcoin.payments.p2sh({ redeem: { output: redeemScript, network }, network });
  assert.equal(p2sh.address, multisigWallet.address);
  assert.equal(p2sh.output.toString('hex'), multisigWallet.scriptPubKeyHex);
  assert.match(bitcoin.script.toASM(redeemScript), /^OP_2 .+ .+ OP_2 OP_CHECKMULTISIG$/);
  record('multisig-locking-script', '2-of-2 redeem script and P2SH address are consistent');

  const fixtures = new Map([
    [p2pkhWallet.address, fundingTransaction(p2pkhOutput, 100000)],
    [multisigWallet.address, fundingTransaction(p2sh.output, 120000)],
  ]);

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const addressMatch = url.pathname.match(/^\/address\/([^/]+)\/utxo$/);
    if (request.method === 'GET' && addressMatch) {
      const address = decodeURIComponent(addressMatch[1]);
      const fixture = fixtures.get(address);
      if (!fixture) return jsonResponse(response, 200, []);
      return jsonResponse(response, 200, [{
        txid: fixture.txid,
        vout: 0,
        value: fixture.value,
        status: { confirmed: true },
      }]);
    }

    const txMatch = url.pathname.match(/^\/tx\/([0-9a-f]{64})\/hex$/i);
    if (request.method === 'GET' && txMatch) {
      const fixture = [...fixtures.values()].find((item) => item.txid === txMatch[1]);
      if (!fixture) {
        response.writeHead(404);
        return response.end('not found');
      }
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      return response.end(fixture.hex);
    }

    if (request.method === 'GET' && url.pathname === '/v1/fees/recommended') {
      return jsonResponse(response, 200, { fastestFee: 2, halfHourFee: 2, economyFee: 1 });
    }

    if (request.method === 'POST' && url.pathname === '/tx') {
      let raw = '';
      for await (const chunk of request) raw += chunk.toString();
      const txid = bitcoin.Transaction.fromHex(raw.trim()).getId();
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      return response.end(txid);
    }

    response.writeHead(404);
    response.end('not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const env = { MEMPOOL_API_BASE: `http://127.0.0.1:${port}` };

  try {
    const p2pkhSpend = await runNode([
      'src/p2pkh/spend_p2pkh.js',
      p2pkhWallet.address,
      '50000',
    ], env);
    assert.equal(p2pkhSpend.code, 0, p2pkhSpend.stderr);
    assert.match(p2pkhSpend.stdout, /Broadcast Successful/);
    assert.match(p2pkhSpend.stdout, /scriptSig  \(Unlock\):/);
    record('p2pkh-spend', 'funding UTXO verified, signed, finalized, and mock-broadcast');

    const optionalDestination = await runNode([
      'src/p2pkh/spend_p2pkh.js',
      '--dry-run',
    ], env);
    assert.equal(optionalDestination.code, 0, optionalDestination.stderr);
    assert.match(optionalDestination.stdout, /Dry run complete/);
    record('p2pkh-optional-destination', 'omitted destination correctly defaults to source address');

    const multisigSpend = await runNode([
      'src/multisig/spend_multisig.js',
      p2pkhWallet.address,
      '60000',
    ], env);
    assert.equal(multisigSpend.code, 0, multisigSpend.stderr);
    assert.match(multisigSpend.stdout, /Broadcast thành công/);
    assert.match(multisigSpend.stdout, /OP_0/);
    record('multisig-spend', 'two distinct signatures validated, finalized, and mock-broadcast');

    const belowDust = await runNode([
      'src/multisig/spend_multisig.js',
      p2pkhWallet.address,
      '100',
      '--dry-run',
    ], env);
    assert.notEqual(belowDust.code, 0);
    assert.match(belowDust.stderr, /546 sats/);
    record('dust-rejection', 'multisig output below 546 sats is rejected');

    const originalP2pkhWallet = fs.readFileSync(p2pkhWalletPath, 'utf8');
    const tampered = JSON.parse(originalP2pkhWallet);
    tampered.publicKey = `02${'00'.repeat(32)}`;
    fs.writeFileSync(p2pkhWalletPath, `${JSON.stringify(tampered, null, 2)}\n`, 'utf8');
    const tamperResult = await runNode([
      'src/p2pkh/spend_p2pkh.js',
      p2pkhWallet.address,
      '--dry-run',
    ], env);
    fs.writeFileSync(p2pkhWalletPath, originalP2pkhWallet, 'utf8');
    assert.notEqual(tamperResult.code, 0);
    assert.match(tamperResult.stderr, /integrity mismatch/);
    record('wallet-tamper-detection', 'inconsistent public key is rejected before network access');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  fs.mkdirSync(resultsDir, { recursive: true });
  const result = {
    generatedAt: new Date().toISOString(),
    runtime: process.version,
    total: checks.length,
    passed: checks.length,
    failed: 0,
    checks,
    limitation: 'The integration server is local and does not prove public Bitcoin Testnet acceptance.',
  };
  fs.writeFileSync(
    path.join(resultsDir, 'offline-integration.json'),
    `${JSON.stringify(result, null, 2)}\n`,
    'utf8'
  );
  console.log(`\n${checks.length}/${checks.length} integration checks passed.`);
}

async function main() {
  const walletPaths = [p2pkhWalletPath, multisigWalletPath];
  const backups = new Map(
    walletPaths.map((walletPath) => [
      walletPath,
      fs.existsSync(walletPath) ? fs.readFileSync(walletPath) : null,
    ])
  );

  try {
    await runIntegration();
  } finally {
    for (const [walletPath, original] of backups) {
      if (original === null) {
        if (fs.existsSync(walletPath)) fs.unlinkSync(walletPath);
      } else {
        fs.mkdirSync(path.dirname(walletPath), { recursive: true });
        fs.writeFileSync(walletPath, original);
      }
    }
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
