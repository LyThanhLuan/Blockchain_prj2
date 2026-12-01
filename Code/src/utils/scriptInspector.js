import * as bitcoin from 'bitcoinjs-lib';

export function inspectScript(label, script) {
  const scriptBuffer = Buffer.from(script);

  console.log(`${label} ASM: ${bitcoin.script.toASM(scriptBuffer)}`);
  console.log(`${label} Hex: ${scriptBuffer.toString('hex')}`);
}