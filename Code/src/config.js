import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import * as ecc from '@bitcoinerlab/secp256k1';

bitcoin.initEccLib(ecc);

export const ECPair = ECPairFactory(ecc);
export const NETWORK = bitcoin.networks.testnet;
export const FEE_SATOSHIS = 500;