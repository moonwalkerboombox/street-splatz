// The "Create the machine" checks on their own, with no page, wallet or chain.
import { test, expect } from '@playwright/test';
import { getAddress, keccak256, toHex } from 'viem';
import {
  baseUriWarnings, checkBaseUri, checkOwner, isSpecialAddress, panelMode, siteUrlProblem,
} from '../src/create-checks.js';

test('c. special addresses are refused and ordinary ones are not', () => {
  for (const a of ['0x0000000000000000000000000000000000000001', '0x000000000000000000000000000000000000dEaD',
    '0x4200000000000000000000000000000000000006', '0xDeaDDEaDDeAdDeAdDEAdDEaddeAddEAdDEAd0001',
    '0xdEAD000000000000000042069420694206942069', '0x000000000000000000000000000000000000FFFF']) {
    expect(isSpecialAddress(a), a).toBe(true);
    expect(checkOwner(a).error, a).toBeTruthy();
  }
  // A thousand made up addresses: none of them is ever taken for a special one.
  for (let i = 0; i < 1000; i++) {
    const a = getAddress(`0x${keccak256(toHex(i)).slice(-40)}`);
    expect(isSpecialAddress(a), a).toBe(false);
  }
  expect(checkOwner('0x70997970C51812dc3A010C7d01b50e0d17dc79C8').value).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8');
});

test('c. card files addresses', () => {
  for (const good of ['https://splatz.example/meta/', 'https://street-splatz.someone.workers.dev/meta/', 'https://www.splatz.example/meta/']) {
    expect(checkBaseUri(good).value, good).toBe(good);
  }
  for (const bad of ['https://localhost./meta/', 'https://foo.localhost./meta/', 'https://10.0.0.5/meta/', 'https://192.168.1.2/meta/',
    'https://[fe80::1]/meta/', 'https://2130706433/meta/', 'https://splatz.example/meta/?x=/', 'https://splatz.example/meta/#/',
    'https://splatz.example:8443/meta/', 'https://splatz.example//meta/', 'https://printer.local/meta/', 'https://nas.home.arpa/meta/']) {
    expect(checkBaseUri(bad).error, bad).toBeTruthy();
  }
  expect(baseUriWarnings('https://splatz.example/meta/', 'https://splatz.example')).toEqual([]);
  expect(baseUriWarnings('https://splatz.example/', 'https://splatz.example')).toHaveLength(1);
  expect(baseUriWarnings('https://other.example/meta/', 'https://splatz.example')).toHaveLength(1);
});

test('c. the site address the page was built with', () => {
  expect(siteUrlProblem('https://splatz.example')).toBeNull();
  for (const bad of ['', 'http://localhost:5173', 'http://splatz.example', 'https://127.0.0.1:4610']) expect(siteUrlProblem(bad), bad).toBeTruthy();
});

test('c. where the panel is offered', () => {
  const machine = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
  expect(panelMode({ chainKey: 'base', contractAddress: null })).toBe('shown');
  expect(panelMode({ chainKey: 'baseSepolia', contractAddress: machine })).toBe('button');
  expect(panelMode({ chainKey: 'baseSepolia', contractAddress: machine, query: '?create' })).toBe('shown');
  expect(panelMode({ chainKey: 'base', contractAddress: machine })).toBe('off');
  expect(panelMode({ chainKey: 'base', contractAddress: machine, query: '?create' })).toBe('off');
});
