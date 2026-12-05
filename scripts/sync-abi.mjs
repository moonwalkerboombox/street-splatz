// Copies the compiled contract ABI and creation bytecode into the site so they cannot drift.
// Source of truth: contracts/abi/SplatzMachine.json and contracts/abi/SplatzMachine.bytecode.json
// (both written by "npm run abi" in contracts/ from one forge build with the foundry.toml settings).
// Writes site/src/abi.js, site/src/bytecode.js and site/public/source/SplatzMachine.input.json (the compiler
// input the owner uploads to an explorer to publish the source). With --check it writes nothing and fails if anything
// is out of date, including bytecode that no longer matches the compiled contract.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const abiPath = join(root, 'contracts', 'abi', 'SplatzMachine.json');
const codePath = join(root, 'contracts', 'abi', 'SplatzMachine.bytecode.json');
const sitePath = join(root, 'site', 'src', 'abi.js');
const siteCodePath = join(root, 'site', 'src', 'bytecode.js');
const artifactPath = join(root, 'contracts', 'out', 'SplatzMachine.sol', 'SplatzMachine.json');
const foundryPath = join(root, 'contracts', 'foundry.toml');
const inputPath = join(root, 'contracts', 'abi', 'SplatzMachine.input.json');
const siteInputPath = join(root, 'site', 'public', 'source', 'SplatzMachine.input.json');

const abi = JSON.parse(readFileSync(abiPath, 'utf8'));
const wanted = `// GENERATED FILE. Do not edit by hand.
// Copied from contracts/abi/SplatzMachine.json by scripts/sync-abi.mjs. Run "npm run abi" at the repo root.
export const abi = ${JSON.stringify(abi, null, 2)};
`;

const problems = [];
const code = existsSync(codePath) ? JSON.parse(readFileSync(codePath, 'utf8')) : null;
if (!code || !/^0x([0-9a-f]{2})+$/.test(code.bytecode || '')) problems.push('contracts/abi/SplatzMachine.bytecode.json is missing or has no bytecode');

// The bytecode must come from the settings in foundry.toml, the ones the tests and the deploy script use.
if (code) {
  const toml = readFileSync(foundryPath, 'utf8');
  const setting = (name) => toml.match(new RegExp(`^${name}\\s*=\\s*"?([^"\\n]+)"?`, 'm'))?.[1].trim();
  const expect = {
    compiler: setting('solc_version'),
    evmVersion: setting('evm_version'),
    optimizer: setting('optimizer') === 'true',
    runs: Number(setting('optimizer_runs')),
    bytecodeHash: setting('bytecode_hash'),
  };
  if (!String(code.compiler).startsWith(`${expect.compiler}+`)) problems.push(`bytecode was compiled with solc ${code.compiler}, foundry.toml says ${expect.compiler}`);
  if (code.evmVersion !== expect.evmVersion) problems.push(`bytecode EVM version is ${code.evmVersion}, foundry.toml says ${expect.evmVersion}`);
  if (code.optimizer?.enabled !== expect.optimizer || code.optimizer?.runs !== expect.runs) problems.push('bytecode optimizer settings do not match foundry.toml');
  if (code.bytecodeHash !== expect.bytecodeHash) problems.push(`bytecode metadata hash is ${code.bytecodeHash}, foundry.toml says ${expect.bytecodeHash}`);
}

// The compiler input must hold exactly the source files and settings the bytecode was compiled from.
const input = existsSync(inputPath) ? readFileSync(inputPath, 'utf8') : null;
const inputJson = input && JSON.parse(input);
if (!inputJson?.sources?.['src/SplatzMachine.sol']) problems.push('contracts/abi/SplatzMachine.input.json is missing or has no sources');
if (inputJson && code) {
  const st = inputJson.settings || {};
  if (st.evmVersion !== code.evmVersion || JSON.stringify(st.optimizer) !== JSON.stringify(code.optimizer) || st.metadata?.bytecodeHash !== code.bytecodeHash) {
    problems.push('contracts/abi/SplatzMachine.input.json settings do not match the bytecode');
  }
  for (const [file, { content }] of Object.entries(inputJson.sources)) {
    const onDisk = join(root, 'contracts', file);
    if (!existsSync(onDisk) || readFileSync(onDisk, 'utf8') !== content) problems.push(`contracts/abi/SplatzMachine.input.json has an old copy of ${file}`);
  }
}

const wantedCode = code && `// GENERATED FILE. Do not edit by hand.
// The SplatzMachine creation code, copied from contracts/abi/SplatzMachine.bytecode.json by scripts/sync-abi.mjs.
// Compiled with solc ${code.compiler}, EVM ${code.evmVersion}, optimizer ${code.optimizer?.enabled ? `on (${code.optimizer.runs} runs)` : 'off'}, metadata hash ${code.bytecodeHash}.
// Run "npm run abi" at the repo root after any contract change.
export const compiler = ${JSON.stringify(code.compiler)};
export const bytecode = ${JSON.stringify(code.bytecode)};
`;

if (!check) {
  if (problems.length) {
    console.error(problems.join('\n') + '\nRun "npm run abi" at the repo root.');
    process.exit(1);
  }
  writeFileSync(sitePath, wanted);
  writeFileSync(siteCodePath, wantedCode);
  mkdirSync(dirname(siteInputPath), { recursive: true });
  writeFileSync(siteInputPath, input);
  console.log('site/public/source/SplatzMachine.input.json written');
  console.log(`site/src/abi.js written (${abi.length} entries)`);
  console.log(`site/src/bytecode.js written (${(code.bytecode.length - 2) / 2} bytes)`);
} else {
  // If the contract has been compiled, the committed ABI and bytecode must match the compiler output too.
  if (existsSync(artifactPath)) {
    const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'));
    if (JSON.stringify(artifact.abi) !== JSON.stringify(abi)) problems.push('contracts/abi/SplatzMachine.json does not match the compiled contract');
    if (inputJson) {
      // Every source file in the compiler input must be the one the compiled bytecode was built from.
      const { keccak256, toBytes } = createRequire(join(root, 'site', 'package.json'))('viem');
      const built = artifact.metadata?.sources || {};
      const files = Object.keys(inputJson.sources);
      if (files.length !== Object.keys(built).length || files.some((f) => built[f]?.keccak256 !== keccak256(toBytes(inputJson.sources[f].content)))) {
        problems.push('contracts/abi/SplatzMachine.input.json does not match the sources of the compiled contract');
      }
    }
    if (code && artifact.bytecode?.object !== code.bytecode) problems.push('contracts/abi/SplatzMachine.bytecode.json does not match the compiled contract (stale bytecode)');
    const s = artifact.metadata?.settings || {};
    if (code && (artifact.metadata?.compiler?.version !== code.compiler || s.evmVersion !== code.evmVersion
      || JSON.stringify(s.optimizer) !== JSON.stringify(code.optimizer) || s.metadata?.bytecodeHash !== code.bytecodeHash)) {
      problems.push('contracts/abi/SplatzMachine.bytecode.json compiler settings do not match the compiled contract');
    }
  }
  if (!existsSync(sitePath) || readFileSync(sitePath, 'utf8') !== wanted) problems.push('site/src/abi.js does not match contracts/abi/SplatzMachine.json');
  if (wantedCode && (!existsSync(siteCodePath) || readFileSync(siteCodePath, 'utf8') !== wantedCode)) problems.push('site/src/bytecode.js does not match contracts/abi/SplatzMachine.bytecode.json');
  if (input && (!existsSync(siteInputPath) || readFileSync(siteInputPath, 'utf8') !== input)) problems.push('site/public/source/SplatzMachine.input.json does not match contracts/abi/SplatzMachine.input.json');
  if (problems.length) {
    console.error(problems.join('\n') + '\nRun "npm run abi" at the repo root and commit the result.');
    process.exit(1);
  }
  console.log('ABI, bytecode and source input are in sync');
}
