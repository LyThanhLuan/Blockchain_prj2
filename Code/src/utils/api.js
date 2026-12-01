const MIN_RELAY_FEE_RATE = 1; // sat/vB minimum standard relay rate on Testnet3/4

export function selectUtxo(utxos) {
  const sorted = [...utxos].sort((a, b) => {
    const confDiff = Number(Boolean(b.status?.confirmed)) - Number(Boolean(a.status?.confirmed));
    return confDiff !== 0 ? confDiff : b.value - a.value;
  });
  return sorted[0];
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