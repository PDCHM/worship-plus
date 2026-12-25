#!/usr/bin/env node
// Make the value for the ADMIN_PASSCODE_HASH environment variable.
//
//   node scripts/admin-passcode-hash.mjs
//
// Type the passcode at the prompt (it is not echoed). Prints a line like
// scrypt$32768$8$1$<salt>$<hash> — paste it into Vercel as
// ADMIN_PASSCODE_HASH (Production). Only this hash is stored anywhere; the
// passcode itself never leaves this terminal.
import { randomBytes, scryptSync } from "node:crypto";
import { stdin, stdout } from "node:process";

const N = 32768, r = 8, p = 1;

function readHidden(prompt) {
  return new Promise((resolve) => {
    stdout.write(prompt);
    let value = "";
    const tty = stdin.isTTY;
    if (tty) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") {
          if (tty) stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          stdout.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") process.exit(130);
        if (ch === "\u007f") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

const a = await readHidden("Admin passcode: ");
const b = await readHidden("Repeat passcode: ");
if (a !== b) { console.error("Passcodes do not match."); process.exit(1); }
if (a.length < 6) { console.error("Use at least 6 characters."); process.exit(1); }
const salt = randomBytes(16);
const hash = scryptSync(a, salt, 32, { N, r, p, maxmem: 256 * 1024 * 1024 });
console.log(`scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${hash.toString("base64")}`);
