// Import from your computer, for a Windows PC (server/computerimport.ts). The Windows desktop app carries no Taskdesk
// command line, so the PC itself only reads files with PowerShell (SCAN_PS, COLLECT_PS): Claude Code's ~/.claude.json
// and Claude's desktop app config (their `mcpServers`), CLAUDE.md, and Claude Code's memory folders. This module turns
// what it read into the kit's shape, on the server:
//   connectorsFromClaude()   the servers → the kit's connectors and keys (the scan: names only; the import: values).
//                            Used by the service for the list, and for the bundle `_import-from-computer` gets.
//   memoryFromClaudeFiles()  Claude Code's memory files → the kit's memory bundle ({ list, files }), with the same
//                            import as on a Mac (importClaude: no secret comes in, two projects' notes of one name
//                            each keep their own). Run by the kit as the person (export.mjs importFromComputer).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { importClaude, claudeFolders, Store } from './memstore.mjs'
import { listMemory, readMemory, MEMORY_NAME } from './memory-io.mjs'

const CONNECTOR_NAME = /^[a-z0-9][a-z0-9._-]{0,79}$/i
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/
const PLACEHOLDER = /^\$\{[A-Za-z0-9_]+\}$/
/** An env name that holds a key: its value goes into the key store, never into connectors.json. */
const KEYISH = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|AUTH|CREDENTIAL|COOKIE|SESSION|PAT$|BEARER)/i
/** A value that looks like a key whatever its name says: long, without spaces. */
const keyLike = v => typeof v === 'string' && v.length >= 24 && !/\s/.test(v) && !/^(https?:|[A-Za-z]:\\|\/)/.test(v)
/** A plain program the server can find on its PATH (the kit's PROGRAM_NAME). */
const PROGRAM = /^[a-z0-9._-]+$/
/** A Windows path in a command or an argument: it names a file of that PC, which the server does not have. */
const WIN_PATH = /^([a-zA-Z]:[\\/]|\\\\)|\\/
/** Connectors that drive the PC itself (Cua Driver): they stay there. */
const THIS_PC = /cua-driver|computer-use|windows-mcp/i

const sorted = a => [...a].sort((x, y) => x.localeCompare(y))
const upper = s => s.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')

/** `cmd /c npx …` → npx …; `npx.cmd` → npx. The rest as is. */
export function plainCommand(command, args) {
  let cmd = String(command ?? '').trim()
  let a = Array.isArray(args) ? args.map(x => String(x)) : []
  if (/^(cmd|cmd\.exe)$/i.test(cmd) && /^\/c$/i.test(a[0] ?? '') && a[1]) [cmd, a] = [a[1], a.slice(2)]
  if (!/[\\/]/.test(cmd)) cmd = cmd.replace(/\.(cmd|exe|bat|ps1)$/i, '').toLowerCase()
  return { cmd, args: a }
}

/**
 * Claude's MCP servers on the PC → the kit's connectors. servers: { name: { type?, url?, headers?, command?, args?, env? } }
 * (from ~/.claude.json and Claude's desktop config). values: the import (key values read); else the scan, where the
 * values are empty and only the names count. Pure.
 * → { connectors, secrets, keys, signIn, stay, missing, run }
 */
export function connectorsFromClaude(servers, { values = false } = {}) {
  const connectors = {}
  const secrets = {}
  const keys = new Set()
  const owner = {}
  const signIn = []
  const stay = []
  const missing = []
  const run = {}
  // A key's name: its env name; another connector's key of that name with another value gets the connector's name first.
  const keyName = (conn, base, value) => {
    const b = upper(base) || 'KEY'
    if (!keys.has(b) || (values && secrets[b] === value) || (!values && owner[b] === conn)) return b
    return `${upper(conn)}_${b}`
  }
  const addKey = (conn, base, value) => {
    const n = keyName(conn, base, value)
    keys.add(n)
    owner[n] ??= conn
    if (values) {
      if (typeof value === 'string' && value) secrets[n] = value
      else missing.push(n)
    }
    return `\${${n}}`
  }
  for (const [name, s] of Object.entries(servers && typeof servers === 'object' ? servers : {}).sort(([a], [b]) => a.localeCompare(b)).slice(0, 200)) {
    if (!CONNECTOR_NAME.test(name) || !s || typeof s !== 'object') continue
    const url = typeof s.url === 'string' ? s.url.trim() : ''
    if (url) {
      if (!/^https?:\/\//i.test(url) || s.headersHelper) {
        stay.push(name)
        continue
      }
      const c = { source: 'url', type: s.type === 'sse' ? 'sse' : 'http', url }
      const hs = s.headers && typeof s.headers === 'object' ? Object.entries(s.headers).filter(([h]) => /^[A-Za-z0-9-]{1,100}$/.test(h)) : []
      if (hs.length) c.headers = Object.fromEntries(hs.map(([h, v]) => [h, typeof v === 'string' && PLACEHOLDER.test(v) ? v : addKey(name, `${name}_${h}`, v)]))
      else {
        c.login = 'login'
        signIn.push(name)
      }
      connectors[name] = c
      continue
    }
    const { cmd, args } = plainCommand(s.command, s.args)
    if (!cmd || WIN_PATH.test(cmd) || args.some(a => WIN_PATH.test(a)) || THIS_PC.test([cmd, ...args].join(' '))) {
      stay.push(name)
      continue
    }
    const env = {}
    for (const [k, v] of Object.entries(s.env && typeof s.env === 'object' ? s.env : {})) {
      if (!ENV_NAME.test(k)) continue
      if (typeof v === 'string' && PLACEHOLDER.test(v)) env[k] = v
      else if (KEYISH.test(k) || (values && keyLike(v))) env[k] = addKey(name, k, v)
      else env[k] = values ? String(v ?? '') : ''
    }
    connectors[name] = { type: 'stdio', command: cmd, args, env, ...(PROGRAM.test(cmd) ? { requires: [cmd] } : {}) }
    run[name] = [cmd, ...args]
  }
  return { connectors, secrets, keys: sorted(keys), signIn: sorted(signIn), stay: sorted(stay), missing: sorted(new Set(missing)), run }
}

/** Where a memory file of the PC was: Claude Code's old folder (`memory`) or a project's (`projects/<name>`). */
const MEM_DIR = /^(memory|projects\/[^\\/:*?"<>|\u0000-\u001f]{1,200})$/

/**
 * Claude Code's memory files of the PC → the kit's memory bundle ({ list, files }, as computerBundle makes it), through
 * a temporary home folder and the kit's own import of Claude Code's memory. files: [{ dir, name, mtimeMs, content }]
 * (content base64). The temporary folder is gone afterwards.
 */
export function memoryFromClaudeFiles(files, { tmp = os.tmpdir() } = {}) {
  const home = fs.mkdtempSync(path.join(tmp, 'td-winmem-'))
  try {
    let n = 0
    for (const f of Array.isArray(files) ? files : []) {
      if (!f || typeof f.dir !== 'string' || typeof f.name !== 'string' || typeof f.content !== 'string') continue
      if (!MEM_DIR.test(f.dir) || f.dir.split('/').some(s => s === '.' || s === '..') || !MEMORY_NAME.test(f.name)) continue
      if (++n > 2000) break
      const dir = path.join(home, '.claude', ...f.dir.split('/'), ...(f.dir === 'memory' ? [] : ['memory']))
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, f.name)
      fs.writeFileSync(file, Buffer.from(f.content, 'base64'), { mode: 0o600 })
      const t = Number(f.mtimeMs) > 0 ? new Date(Number(f.mtimeMs)) : new Date()
      fs.utimesSync(file, t, t)
    }
    const dir = path.join(home, 'store')
    const store = new Store(dir, home)
    importClaude({ home, store, folders: claudeFolders(home, dir) })
    const list = listMemory(dir)
    return { list, files: readMemory(dir, Object.keys(list.files)) }
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}
