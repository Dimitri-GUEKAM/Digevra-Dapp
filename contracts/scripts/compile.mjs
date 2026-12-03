import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import solc from 'solc';

const sourceNames = ['DIGEVRANFT.sol', 'DIGEVRAMarketplace.sol'];
const sources = Object.fromEntries(await Promise.all(sourceNames.map(async (name) => [
  name,
  { content: await readFile(resolve('src', name), 'utf8') }
])));

const input = {
  language: 'Solidity',
  sources,
  settings: {
    optimizer: { enabled: true, runs: 200 },
    evmVersion: 'paris',
    metadata: { bytecodeHash: 'none' },
    outputSelection: {
      '*': {
        '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object']
      }
    }
  }
};

const output = JSON.parse(solc.compile(JSON.stringify(input), {
  import(importPath) {
    const path = resolve('node_modules', importPath);
    try {
      return { contents: readFileSync(path, 'utf8') };
    } catch (error) {
      return { error: `Unable to resolve Solidity import ${importPath}: ${error.message}` };
    }
  }
}));

const errors = (output.errors ?? []).filter((item) => item.severity === 'error');
for (const item of output.errors ?? []) {
  const write = item.severity === 'error' ? console.error : console.warn;
  write(item.formattedMessage);
}
if (errors.length) process.exitCode = 1;

export function getArtifact(sourceName, contractName) {
  const artifact = output.contracts?.[sourceName]?.[contractName];
  if (!artifact?.evm?.bytecode?.object) {
    throw new Error(`Compilation artifact missing: ${sourceName}:${contractName}`);
  }
  return { abi: artifact.abi, bytecode: `0x${artifact.evm.bytecode.object}` };
}

export function assertCompiled() {
  if (errors.length) throw new Error('Solidity compilation failed.');
}
