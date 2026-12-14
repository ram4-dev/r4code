#!/usr/bin/env node
// Generado por rstack (scripts/ael-setup.mjs): no lo edites a mano, se actualiza solo al correr el setup.
// Lo que corre el CI antes de mirar el código: la aceptación firmada tiene que cerrar con este `.ael/`.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';

const NAMESPACE = 'rstack-ael';
const RECEIPT = '.rstack/ael/accept.json';
const SIGNATURE = '.rstack/ael/accept.json.sig';
const ALLOWED = '.rstack/ael/allowed_signers';
const SKIP = new Set(['.gen']);
const sha256 = data => createHash('sha256').update(data).digest('hex');

function walk(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    if (SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) out.push(relative(base, full).split('\\').join('/'));
  }
  return out.sort();
}

export function treeHash(root = '.') {
  const dir = join(root, '.ael');
  if (!existsSync(dir)) return null;
  const lines = walk(dir).map(path => `${path}\0${sha256(readFileSync(join(dir, path)))}`);
  return lines.length ? sha256(lines.join('\n')) : null;
}

export function verify(root = '.') {
  const current = treeHash(root);
  if (!current) return {ok: false, reason: 'No hay .ael/ para verificar.'};
  if (!existsSync(join(root, RECEIPT)) || !existsSync(join(root, SIGNATURE))) return {ok: false, reason: 'No hay aceptación firmada.'};
  const receipt = JSON.parse(readFileSync(join(root, RECEIPT), 'utf8'));
  if (receipt.tree !== current) return {ok: false, reason: 'El .ael/ cambió después de la firma.'};
  if (!existsSync(join(root, ALLOWED))) return {ok: false, reason: 'Falta ' + ALLOWED + '.'};
  try {
    execFileSync('ssh-keygen', ['-Y', 'verify', '-f', join(root, ALLOWED), '-I', receipt.principal, '-n', NAMESPACE, '-s', join(root, SIGNATURE)], {
      input: readFileSync(join(root, RECEIPT)),
      stdio: ['pipe', 'ignore', 'ignore'],
    });
  } catch {
    return {ok: false, reason: 'La firma no cierra con ninguna clave de ' + ALLOWED + ', o el recibo se editó a mano.'};
  }
  return {ok: true, principal: receipt.principal};
}

if (process.argv[1] && process.argv[1].endsWith('verify.mjs')) {
  const result = verify();
  if (!result.ok) {
    console.error('La aceptación del spec no cierra: ' + result.reason + ' La firma la hace el rol de diseño desde su máquina (rstack: node hooks/ael-accept.mjs sign) y se commitea con el cambio.');
    process.exit(1);
  }
  console.log('Aceptación firmada por ' + result.principal + '.');
}
