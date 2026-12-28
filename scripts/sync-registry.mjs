#!/usr/bin/env node

import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, "..");
const SP_LEAN_CHAINS = ["78756", "78753"];
const DEFAULT_LEAN_CHAINS = ["56", "1", "8453", "42161", "31339", "31341", ...SP_LEAN_CHAINS].join(",");
const AUTHORITATIVE_ABI_CHAINS = ["56", "31339"];
const LEAN_ABI_ENTRIES = ["collectLean", "LeanCollect", "logicOf"];
const TRACKED_KEYS = [
  "Imputations", "USDT", "USDC", "EURC", "WBNB", "PancakeRouter",
  "SwapRouter", "WETH9", "Test_usdt", "PancakeFactory", "SwapFactory",
];

function targetPath() {
  const p = process.env.SELF_SWEEP_REGISTRY ?? "registry.json";
  return isAbsolute(p) ? p : resolve(ROOT, p);
}

function allJsonPath() {
  const source = process.env.HARDHAT_ALL_JSON ??
    join(here, "..", "..", "..", "Stapleport_hardhat", "deployments", "all.json");
  if (!existsSync(source)) {
    throw new Error("Set HARDHAT_ALL_JSON to an existing deployment export (all.json) for optional registry maintenance.");
  }
  return source;
}

function notice(msg) {
  console.error(`notice: ${msg}`);
}

function flatLeaves(value, prefix = "") {
  const out = new Map();
  if (Array.isArray(value) || typeof value !== "object" || value === null) {
    out.set(prefix, JSON.stringify(value));
    return out;
  }
  for (const [k, v] of Object.entries(value)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [pk, pv] of flatLeaves(v, p)) out.set(pk, pv);
    } else {
      out.set(p, JSON.stringify(v));
    }
  }
  return out;
}

function diffSummary(current, next) {
  const a = flatLeaves(current);
  const b = flatLeaves(next);
  const added = [...b.keys()].filter((k) => !a.has(k));
  const removed = [...a.keys()].filter((k) => !b.has(k));
  const changed = [...b.keys()].filter((k) => a.has(k) && a.get(k) !== b.get(k));
  return { added, removed, changed };
}

function readJson(path, label) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    throw new Error(`Failed to read ${label} (${path}): ${err.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`${label} (${path}) is not valid JSON: ${err.message}`);
  }
}

function syncFromAllJson() {
  const TARGET = targetPath();
  const all = readJson(allJsonPath(), "deployments/all.json");
  const current = readJson(TARGET, "current registry.json");

  const allChains = Object.keys(all).filter((k) => /^\d+$/.test(k));
  if (!allChains.length) throw new Error("all.json has no numeric chainId buckets");

  const archiveChains = Object.keys(current.chains ?? {});
  if (!archiveChains.length) throw new Error("current registry.json has no chains — refusing to guess");

  const leanChainList = (process.env.SELF_SWEEP_SYNC_CHAINS || DEFAULT_LEAN_CHAINS)
    .split(",")
    .map((s) => s.trim())
    .filter((c) => /^\d+$/.test(c));
  const leanChains = [...new Set(leanChainList)];
  const knownChains = [...new Set([...archiveChains, ...leanChains])];

  for (const chainId of knownChains) {
    if (!all[chainId]) {
      throw new Error(
        `archived chain ${chainId} is missing from all.json ` +
        `(chains there: ${allChains.join(", ")}) — check HARDHAT_ALL_JSON / repo layout`,
      );
    }
  }

  const missingHubs = knownChains.filter((c) => !all[c]?.Imputations?.address);
  if (missingHubs.length) {
    throw new Error(
      `Imputations address missing in all.json for chain(s) ${missingHubs.join(", ")} ` +
      `— refusing to write a registry without Hub addresses`,
    );
  }

  const extraChains = allChains.filter((c) => !knownChains.includes(c));
  if (extraChains.length) {
    notice(`all.json chains not in this archive (NOT added): ${extraChains.join(", ")}`);
  }

  const abiSource = [...AUTHORITATIVE_ABI_CHAINS, ...leanChains, ...knownChains];
  const leanAbiEntry = abiSource
    .map((c) => [c, all[c]?.Imputations?.abi])
    .find(([, abi]) => Array.isArray(abi) && LEAN_ABI_ENTRIES.every((name) => abi.some((x) => x?.name === name)));
  if (!leanAbiEntry) throw new Error("authoritative collectLean ABI not found in deployments/all.json");
  const [leanAbiChain, leanAbi] = leanAbiEntry;
  console.log(`ABI source: collectLean/LeanCollect/logicOf ABI taken from all.json chain ${leanAbiChain} Imputations bucket`);

  const contracts = {};
  const chains = {};
  let mapped = 0;
  let preserved = 0;

  for (const [name, entry] of Object.entries(current.contracts ?? {})) {
    const src = name === "Imputations"
      ? leanAbi
      : knownChains.map((c) => all[c]?.[name]?.abi).find((abi) => Array.isArray(abi) && abi.length);
    if (Array.isArray(src) && src.length) {
      contracts[name] = { ...entry, abi: src };
      mapped++;
    } else {
      contracts[name] = entry;
      preserved++;
      notice(`contracts.${name}.abi preserved (no ABI source on chains ${knownChains.join("/")})`);
    }
  }

  for (const chainId of knownChains) {
    const entries = all[chainId];
    const oldChain = current.chains[chainId] ?? {};
    const nextChain = {};

    const net = Object.values(entries).find(
      (e) => e && typeof e === "object" && e.network?.url,
    )?.network;
    if (net) {
      nextChain.meta = { name: net.name, rpc: net.url, explorer: net.explorer ?? null };
    } else {
      nextChain.meta = oldChain.meta ?? { name: chainId, rpc: null, explorer: null };
      notice(`chain ${chainId}: no network metadata in all.json — meta preserved`);
    }

    const trackedKeys = chainId === "31337"
      ? Object.keys(oldChain).filter((k) => k !== "meta")
      : [...new Set([...Object.keys(oldChain).filter((k) => k !== "meta"), ...TRACKED_KEYS])];

    const unmapped = [];
    for (const key of trackedKeys) {
      const oldAddr = oldChain[key];
      const src = entries[key];
      if (src && typeof src.address === "string" && src.address) {
        nextChain[key] = src.address;
        mapped++;
      } else if (oldAddr) {
        nextChain[key] = oldAddr;
        preserved++;
        unmapped.push(`${key}=${oldAddr}`);
      }
    }
    if (unmapped.length) {
      notice(`chain ${chainId}: ${unmapped.length} key(s) not in all.json, value(s) preserved: ${unmapped.join(", ")}`);
    }
    const skipped = Object.keys(entries).filter((k) => !(k in nextChain));
    if (skipped.length) {
      notice(`chain ${chainId}: ${skipped.length} all.json contract(s) not tracked by this archive (skipped): ${skipped.join(", ")}`);
    }
    chains[chainId] = nextChain;
  }

  const missingOutputHubs = knownChains.filter((c) => !chains[c]?.Imputations);
  if (missingOutputHubs.length) {
    throw new Error(
      `Imputations address missing in output for chain(s) ${missingOutputHubs.join(", ")} ` +
      `— refusing to write a registry without Hub addresses`,
    );
  }


  const next = { contracts, chains };
  const { added, removed, changed } = diffSummary(current, next);
  console.log("Diff summary (current -> incoming):");
  console.log(`  added: ${added.length}${added.length ? `\n    + ${added.join("\n    + ")}` : ""}`);
  console.log(`  removed: ${removed.length}${removed.length ? `\n    - ${removed.join("\n    - ")}` : ""}`);
  console.log(`  changed: ${changed.length}${changed.length ? `\n    ~ ${changed.join("\n    ~ ")}` : ""}`);

  if (!added.length && !removed.length && !changed.length) {
    console.log(`registry.json already up to date: ${TARGET}`);
    console.log(`sync ok: chains=${knownChains.sort((a, b) => Number(a) - Number(b)).join(",")} mapped=${mapped} preserved=${preserved} (no changes)`);
    return;
  }

  const tmp = `${TARGET}.tmp-sync-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
  renameSync(tmp, TARGET);
  console.log(`Atomic write complete: ${TARGET}`);
  console.log(`sync ok: chains=${knownChains.sort((a, b) => Number(a) - Number(b)).join(",")} mapped=${mapped} preserved=${preserved}`);
}

function overwriteFrom(fromPath) {
  const TARGET = targetPath();
  const next = readJson(resolve(fromPath), "source");
  if (next === null || typeof next !== "object" || Array.isArray(next) || Object.keys(next).length === 0) {
    throw new Error("source JSON must be a non-empty object");
  }
  let current = {};
  try {
    current = JSON.parse(readFileSync(TARGET, "utf8"));
  } catch {
  }
  const { added, removed, changed } = diffSummary(current, next);
  console.log("Diff summary (current -> incoming):");
  console.log(`  added: ${added.length}${added.length ? `\n    + ${added.join("\n    + ")}` : ""}`);
  console.log(`  removed: ${removed.length}${removed.length ? `\n    - ${removed.join("\n    - ")}` : ""}`);
  console.log(`  changed: ${changed.length}${changed.length ? `\n    ~ ${changed.join("\n    ~ ")}` : ""}`);
  const tmp = `${TARGET}.tmp-sync-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
  renameSync(tmp, TARGET);
  console.log(`Atomic write complete: ${TARGET}`);
}

const args = process.argv.slice(2);
const fromIdx = args.indexOf("--from");
if (fromIdx !== -1) {
  const fromPath = args[fromIdx + 1];
  if (!fromPath) {
    console.error("Error: --from requires a path argument.");
    process.exit(1);
  }
  try {
    overwriteFrom(fromPath);
  } catch (err) {
    console.error(`Rejected: ${err.message}`);
    process.exit(1);
  }
} else {
  try {
    syncFromAllJson();
  } catch (err) {
    console.error(`sync failed (registry.json untouched): ${err.message}`);
    process.exit(1);
  }
}
