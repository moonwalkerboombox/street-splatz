// Copies the ABI array and the creation bytecode out of the forge build output into abi/, and writes
// abi/SplatzMachine.input.json, the compiler input (all source files plus settings) that explorers
// accept to publish the source, so the owner can do that from a browser with no tools.
// abi/SplatzMachine.json is the ABI. abi/SplatzMachine.bytecode.json is the exact creation code the
// owner page sends when it creates the machine, with the compiler settings it was built with.
// Both come from one "forge build" using foundry.toml, the same settings the tests and Deploy.s.sol use.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const artifact = JSON.parse(readFileSync(join(root, "out/SplatzMachine.sol/SplatzMachine.json"), "utf8"));
mkdirSync(join(root, "abi"), { recursive: true });
writeFileSync(join(root, "abi/SplatzMachine.json"), JSON.stringify(artifact.abi, null, 2) + "\n");
console.log(`abi/SplatzMachine.json written (${artifact.abi.length} entries)`);

const bytecodeRecord = (a) => {
  const s = a.metadata.settings;
  return {
    compiler: a.metadata.compiler.version,
    evmVersion: s.evmVersion,
    optimizer: s.optimizer,
    bytecodeHash: s.metadata?.bytecodeHash,
    bytecode: a.bytecode.object,
  };
};
const record = bytecodeRecord(artifact);
writeFileSync(join(root, "abi/SplatzMachine.bytecode.json"), JSON.stringify(record, null, 2) + "\n");
console.log(`abi/SplatzMachine.bytecode.json written (${(record.bytecode.length - 2) / 2} bytes, solc ${record.compiler})`);

// The same compiler input "forge verify-contract" sends. The address is a placeholder: nothing is sent.
const env = { ...process.env };
delete env.TARGET_TOOL;
const input = execFileSync(process.execPath, [
  join(root, "node_modules/@foundry-rs/forge/bin.mjs"), "verify-contract", "0x0000000000000000000000000000000000000001",
  "src/SplatzMachine.sol:SplatzMachine", "--show-standard-json-input",
], { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const parsed = JSON.parse(input);
writeFileSync(join(root, "abi/SplatzMachine.input.json"), JSON.stringify(parsed) + "\n");
console.log(`abi/SplatzMachine.input.json written (${Object.keys(parsed.sources).length} source files)`);
