import type { Config } from 'jest';
import { pathsToModuleNameMapper } from 'ts-jest';
import ts from 'typescript';

// Path aliases (e.g. the ones added by `nest g library`) live in tsconfig.json,
// so they are read from there instead of being duplicated here.
const { config: tsconfig } = ts.readConfigFile(
  './tsconfig.json',
  ts.sys.readFile,
);
const paths = tsconfig?.compilerOptions?.paths ?? {};

const config: Config = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.(t|j)s$': 'ts-jest',
  },
  moduleNameMapper: pathsToModuleNameMapper(paths, { prefix: '<rootDir>/' }),
  collectCoverageFrom: [
    'src/**/*.(t|j)s',
    '!src/main.ts',
    '!src/worker.ts',
    '!src/swagger.ts',
    '!src/testing/**',
  ],
  coverageReporters: ['text', 'text-summary', 'json-summary', 'lcov'],
  coverageThreshold: {
    global: {
      lines: 70,
    },
    './src/fees/': { lines: 70 },
    './src/wallet/': { lines: 70 },
    './src/payments/': { lines: 70 },
    './src/notifications/': { lines: 70 },
    './src/reconciliation/': { lines: 70 },
    './src/billers/': { lines: 70 },
  },
  coverageDirectory: './coverage',
  testEnvironment: 'node',
};

export default config;
