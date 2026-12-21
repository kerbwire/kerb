import React from 'react';
import { expect, test } from 'bun:test';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { ApiConfig } from '../../src/client';
import { Navbar } from '../src/components/shared';
import { ConsoleHeader } from '../src/dashboard/ConsoleFrame';
import { ContractAddress, formatContractAddress } from '../src/components/ContractAddress';

const baseConfig = {
  mode: 'data',
  chainId: 4663,
  routingEnabled: false,
  testerMode: false,
  receiptSigner: null,
} as ApiConfig;

const evmCa = '0x111122223333444455556666777788889999aAbB';
const solCa = 'So11111111111111111111111111111111111111112';

test('prestaged CA field renders nothing when tokenCa is unset', () => {
  expect(render(<ContractAddress config={baseConfig} placement="landing" />)).toBe('');
  expect(render(<ContractAddress config={null} placement="console" />)).toBe('');
  const nav = render(<Navbar config={baseConfig} />);
  const consoleHeader = render(<ConsoleHeader page="" config={baseConfig}>Wallet</ConsoleHeader>);
  expect(nav).not.toContain('kerb-ca-pill');
  expect(consoleHeader).not.toContain('kerb-ca-pill');
});

test('one-click copyable CA pill renders on both landing navbar and dashboard header when tokenCa is set', () => {
  const withEvm = { ...baseConfig, tokenCa: evmCa };
  const nav = render(<Navbar config={withEvm} />);
  const consoleHeader = render(<ConsoleHeader page="/compare" config={withEvm}>Wallet</ConsoleHeader>);

  expect(nav).toContain('kerb-ca-pill--landing');
  expect(nav).toContain('kerb-ca-pill--menu');
  expect(nav).toContain(`data-ca="${evmCa}"`);
  expect(nav).toContain(formatContractAddress(evmCa));
  expect(nav).toContain(`Copy contract address ${evmCa}`);

  expect(consoleHeader).toContain('kerb-ca-pill--console');
  expect(consoleHeader).toContain(`data-ca="${evmCa}"`);
  expect(consoleHeader).toContain(formatContractAddress(evmCa));

  const withSol = { ...baseConfig, mode: 'trade' as const, routingEnabled: true, tokenCa: solCa };
  const tradeHeader = render(<ConsoleHeader page="" config={withSol}>Wallet</ConsoleHeader>);
  expect(tradeHeader).toContain('kerb-ca-pill--console');
  expect(tradeHeader).toContain(`data-ca="${solCa}"`);
  expect(tradeHeader).toContain('So1111…1112');
});
