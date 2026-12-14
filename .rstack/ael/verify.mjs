#!/usr/bin/env node
// Generado por rstack (scripts/ael-setup.mjs): no lo edites a mano, se actualiza solo al correr el setup.
// Lo que corre el CI antes de mirar el código: la aceptación firmada tiene que cerrar con este `.ael/`,
// y la lista de firmantes confiables sale de la base, no del PR.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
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

// Un archivo tal como estaba en una revisión; null si esa revisión no lo tiene.
function atRev(root, rev, path) {
  try {
    return execFileSync('git', ['-C', root, 'show', `${rev}:${path}`], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']});
  } catch {
    return null;
  }
}

// Hash del .ael/ de una revisión de git, sin tocar el árbol de trabajo; null si esa revisión no lo tiene.
function treeHashAt(root, rev) {
  let files;
  try {
    files = execFileSync('git', ['-C', root, 'ls-tree', '-r', '--name-only', rev, '--', '.ael'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']})
      .split('\n')
      .filter(path => path && !path.startsWith('.ael/.gen/'));
  } catch {
    return null;
  }
  if (!files.length) return null;
  const lines = files.map(path => `${path.slice('.ael'.length + 1)}\0${sha256(execFileSync('git', ['-C', root, 'show', `${rev}:${path}`], {stdio: ['ignore', 'pipe', 'ignore']}))}`);
  return sha256(lines.sort().join('\n'));
}

// La base manda: si ya tenía allowed_signers, la verificación usa esa lista, así agregarse una clave
// dentro del mismo PR no alcanza para firmar. Y si la lista cambia, el spec tiene que cambiar
// también: una clave nueva viene con un cambio de spec firmado por una clave que la base ya confiaba.
export function verify(root = '.', base = null) {
  const current = treeHash(root);
  if (!current) return {ok: false, reason: 'No hay .ael/ para verificar.'};
  if (!existsSync(join(root, RECEIPT)) || !existsSync(join(root, SIGNATURE))) return {ok: false, reason: 'No hay aceptación firmada.'};
  const receipt = JSON.parse(readFileSync(join(root, RECEIPT), 'utf8'));
  if (receipt.tree !== current) return {ok: false, reason: 'El .ael/ cambió después de la firma.'};
  if (!existsSync(join(root, ALLOWED))) return {ok: false, reason: `Falta ${ALLOWED}.`};

  const baseAllowed = base ? atRev(root, base, ALLOWED) : null;
  const baseTree = base ? treeHashAt(root, base) : null;
  let trusted = join(root, ALLOWED);
  let temp = null;
  if (baseAllowed !== null) {
    if (readFileSync(join(root, ALLOWED), 'utf8') !== baseAllowed && baseTree === current) {
      return {ok: false, reason: `Cambiaron ${ALLOWED} sin cambiar .ael/: una clave nueva tiene que venir con un cambio de spec firmado por una clave que la base ya confiaba.`};
    }
    temp = mkdtempSync(join(tmpdir(), 'rstack-allowed-'));
    trusted = join(temp, 'allowed_signers');
    writeFileSync(trusted, baseAllowed);
  }
  // El recibo tiene que decir de qué estado partía: así un recibo viejo no vuelve a servir para
  // reinstalar ese mismo `.ael/` desde otro punto de partida. Si el spec no cambió respecto de la
  // base, no hay transición que atar y alcanza con que la firma cierre.
  if (base && baseTree !== current) {
    if (!('base' in receipt)) {
      if (temp) rmSync(temp, {recursive: true, force: true});
      return {ok: false, reason: `La firma no dice de qué base partía. Volvé a firmar el cambio con \`node hooks/ael-accept.mjs sign --base ${base}\` (rstack 1.4.12 o posterior).`};
    }
    if ((receipt.base ?? null) !== baseTree) {
      if (temp) rmSync(temp, {recursive: true, force: true});
      return {ok: false, reason: `El recibo se firmó partiendo de ${receipt.base ? `.ael/ ${receipt.base.slice(0, 12)}` : 'un repo sin .ael/'}, pero la base del PR tiene ${baseTree ? `.ael/ ${baseTree.slice(0, 12)}` : 'sin .ael/'}: volvé a firmar sobre la base actual.`};
    }
  }

  try {
    execFileSync('ssh-keygen', ['-Y', 'verify', '-f', trusted, '-I', receipt.principal, '-n', NAMESPACE, '-s', join(root, SIGNATURE)], {
      input: readFileSync(join(root, RECEIPT)),
      stdio: ['pipe', 'ignore', 'ignore'],
    });
  } catch {
    if (temp) rmSync(temp, {recursive: true, force: true});
    return {ok: false, reason: baseAllowed !== null ? `La firma no cierra con ninguna clave que ya estuviera en ${ALLOWED} en la base, o el recibo se editó a mano.` : `La firma no cierra con ninguna clave de ${ALLOWED}, o el recibo se editó a mano.`};
  }
  if (temp) rmSync(temp, {recursive: true, force: true});
  return {ok: true, principal: receipt.principal, trustedFrom: baseAllowed !== null ? 'base' : 'PR'};
}

if (process.argv[1] && process.argv[1].endsWith('verify.mjs')) {
  const flag = process.argv.indexOf('--base');
  const base = flag > 0 ? process.argv[flag + 1] ?? null : null;
  const result = verify('.', base);
  if (!result.ok) {
    console.error('La aceptación del spec no cierra: ' + result.reason + ' La firma la hace el rol de diseño desde su máquina (rstack: node hooks/ael-accept.mjs sign) y se commitea con el cambio.');
    process.exit(1);
  }
  console.log('Aceptación firmada por ' + result.principal + ' (claves de ' + result.trustedFrom + ').');
}
