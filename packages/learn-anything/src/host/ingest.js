/**
 * Material ingest: PDF, EPUB, plain text / Markdown, and code repositories become
 * blocks of at most ~BLOCK_CHARS characters under `.learn/materials/<id>/`, so the tutor
 * reads only the blocks it needs and cites them by id (e.g. `m-ab12#7`).
 * @module learn-anything/ingest
 */
import { open, readFile, stat, readdir, lstat } from 'node:fs/promises'
import { join, resolve, relative, extname, basename, isAbsolute, posix, sep } from 'node:path'
import { Worker } from 'node:worker_threads'
import { unzipSync, strFromU8 } from 'fflate'
import * as store from './store.js'
import { blockHash, createMaterialIndexer, rankIndexed, searchTerms } from './material-search.js'
import { extractSymbols } from './repo-symbols.js'
import { withGitRepository } from './repo-git.js'
import { rerankMaterialBlocks } from './decision.js'

export const BLOCK_CHARS = 4000
const MAX_BYTES_BY_KIND = {
  text: 16 * 1024 * 1024,
  epub: 64 * 1024 * 1024,
  pdf: 64 * 1024 * 1024,
}
const READ_LIMIT = 24000

/* ---------- text helpers ---------- */

/** Named entities that show up in EPUB text: the HTML 4 set (Latin-1, Greek, math, arrows, typography). */
const ENTITIES = (() => {
  const table = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
  // Runs of names for consecutive code points.
  const runs = {
    0xa0: 'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
      'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
      'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml',
    0x391: 'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho - Sigma Tau Upsilon Phi Chi Psi Omega',
    0x3b1: 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega',
    0x2002: 'ensp emsp - - - - - thinsp - - zwnj zwj lrm rlm - - - ndash mdash - - - lsquo rsquo sbquo - ldquo rdquo bdquo - dagger Dagger bull - - - hellip',
    0x2190: 'larr uarr rarr darr harr',
    0x21d0: 'lArr uArr rArr dArr hArr',
    0x2200: 'forall - part exist - empty - nabla isin notin - ni - - - prod - sum minus - - - - lowast - - radic - - prop infin - ang',
    0x2227: 'and or cap cup int',
    0x2282: 'sub sup nsub - sube supe',
    0x2308: 'lceil rceil lfloor rfloor',
    0x2660: 'spades - - clubs - hearts diams',
  }
  for (const [start, names] of Object.entries(runs)) {
    names.split(' ').forEach((name, i) => { if (name !== '-') table[name] = String.fromCodePoint(Number(start) + i) })
  }
  const single = {
    OElig: 0x152, oelig: 0x153, Scaron: 0x160, scaron: 0x161, Yuml: 0x178, fnof: 0x192, circ: 0x2c6, tilde: 0x2dc,
    thetasym: 0x3d1, upsih: 0x3d2, piv: 0x3d6, permil: 0x2030, prime: 0x2032, Prime: 0x2033, lsaquo: 0x2039, rsaquo: 0x203a,
    oline: 0x203e, frasl: 0x2044, euro: 0x20ac, image: 0x2111, weierp: 0x2118, real: 0x211c, trade: 0x2122, alefsym: 0x2135,
    crarr: 0x21b5, there4: 0x2234, sim: 0x223c, cong: 0x2245, asymp: 0x2248, ne: 0x2260, equiv: 0x2261, le: 0x2264, ge: 0x2265,
    oplus: 0x2295, otimes: 0x2297, perp: 0x22a5, sdot: 0x22c5, lang: 0x27e8, rang: 0x27e9, loz: 0x25ca,
  }
  for (const [name, code] of Object.entries(single)) table[name] = String.fromCodePoint(code)
  return table
})()

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (all, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all
    }
    // Names are case-sensitive (&Eacute; vs &eacute;); fall back to lower case for sloppy markup like &AMP;.
    return ENTITIES[code] ?? ENTITIES[code.toLowerCase()] ?? all
  })
}

/** Text file bytes → string: UTF-8 (BOM stripped), or GB18030 when the bytes are not valid UTF-8. */
export function decodeText(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('gb18030').decode(bytes)
  }
}

/** XHTML chapter → readable text, keeping paragraph and heading breaks. */
export function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<head[\s\S]*?<\/head>/gi, '')
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
      .replace(/<(h[1-6])[^>]*>/gi, '\n\n## ')
      .replace(/<li[^>]*>/gi, '\n- ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|section|pre|table)>/gi, '\n\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t\u00a0\u2002-\u200a]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Split one section into blocks at paragraph boundaries. */
export function chunk(text, max = BLOCK_CHARS) {
  const parts = []
  let current = ''
  for (const para of text.split(/\n{2,}/)) {
    if (current && current.length + para.length + 2 > max) {
      parts.push(current)
      current = ''
    }
    if (para.length > max) {
      for (let i = 0; i < para.length; i += max) parts.push(para.slice(i, i + max))
    } else {
      current = current ? `${current}\n\n${para}` : para
    }
  }
  if (current.trim()) parts.push(current)
  return parts
}

/** Sections `[{title, text, loc?}]` → numbered blocks. */
function toBlocks(sections) {
  const blocks = []
  for (const section of sections) {
    const parts = chunk(section.text)
    parts.forEach((text, i) => {
      // Name a split block after the first subheading it contains, so long chapters stay navigable.
      const sub = parts.length > 1 ? [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim()).find((h) => h !== section.title) : undefined
      blocks.push({
        n: blocks.length + 1,
        title: parts.length > 1 ? `${section.title}（${i + 1}/${parts.length}）${sub ? ` · ${sub}` : ''}` : section.title,
        loc: section.loc,
        text,
      })
    })
  }
  return blocks
}

/* ---------- formats ---------- */

export function parseText(text, title) {
  const sections = []
  let current = { title, text: '' }
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = /^(#{1,3})\s+(.+)$/.exec(line)
    if (heading) {
      if (current.text.trim()) sections.push(current)
      current = { title: heading[2].trim(), text: '' }
    } else {
      current.text += line + '\n'
    }
  }
  if (current.text.trim()) sections.push(current)
  return sections.map((s) => ({ ...s, text: s.text.trim() }))
}

function attr(tag, name) {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag)
  return m ? decodeEntities(m[2] ?? m[3]) : undefined
}

function stripFragment(href) {
  return decodeURIComponent(href.split('#')[0])
}

const MAX_EPUB_UNCOMPRESSED_BYTES = 64 * 1024 * 1024
const EPUB_TEXT_ENTRY = /(?:^|\/)container\.xml$|\.(?:opf|ncx|xml|xhtml|html|htm)$/i

/** EPUB → sections in spine order, titled from the nav document or NCX. */
export function parseEpub(bytes) {
  let uncompressed = 0
  const files = unzipSync(bytes, {
    filter(file) {
      if (!EPUB_TEXT_ENTRY.test(file.name)) return false
      uncompressed += file.originalSize
      if (uncompressed > MAX_EPUB_UNCOMPRESSED_BYTES) {
        throw new Error(`EPUB text content exceeds the ${MAX_EPUB_UNCOMPRESSED_BYTES / 1048576} MiB uncompressed limit`)
      }
      return true
    },
  })
  const read = (path) => {
    const entry = files[path]
    if (!entry) throw new Error(`EPUB is missing ${path}`)
    return strFromU8(entry)
  }
  const container = read('META-INF/container.xml')
  const opfPath = attr(/<rootfile\b[^>]*>/i.exec(container)?.[0] ?? '', 'full-path')
  if (!opfPath) throw new Error('EPUB container.xml has no rootfile')
  const opf = read(opfPath)
  const base = posix.dirname(opfPath)
  const at = (href) => posix.normalize(posix.join(base, href))

  const manifest = new Map()
  for (const [tag] of opf.matchAll(/<item\b[^>]*>/gi)) {
    manifest.set(attr(tag, 'id'), { href: attr(tag, 'href'), type: attr(tag, 'media-type'), props: attr(tag, 'properties') ?? '' })
  }
  const title = decodeEntities(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opf)?.[1]?.trim() ?? '')

  // Titles by chapter file, from EPUB 3 nav or EPUB 2 NCX.
  const titles = new Map()
  const nav = [...manifest.values()].find((m) => m.props.split(/\s+/).includes('nav'))
  if (nav) {
    const navPath = at(nav.href)
    const navBase = posix.dirname(navPath)
    for (const [, href, label] of read(navPath).matchAll(/<a\b[^>]*href\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const file = posix.normalize(posix.join(navBase, stripFragment(href)))
      if (!titles.has(file)) titles.set(file, htmlToText(label))
    }
  }
  const ncx = [...manifest.values()].find((m) => m.type === 'application/x-dtbncx+xml')
  if (!titles.size && ncx) {
    const ncxPath = at(ncx.href)
    const ncxBase = posix.dirname(ncxPath)
    for (const [, point] of read(ncxPath).matchAll(/<navPoint\b[\s\S]*?(<navLabel>[\s\S]*?<content[^>]*>)/gi)) {
      const label = htmlToText(/<text>([\s\S]*?)<\/text>/i.exec(point)?.[1] ?? '')
      const src = attr(/<content[^>]*>/i.exec(point)?.[0] ?? '', 'src')
      if (!src) continue
      const file = posix.normalize(posix.join(ncxBase, stripFragment(src)))
      if (!titles.has(file)) titles.set(file, label)
    }
  }

  const sections = []
  let lastTitle = title || '正文'
  for (const [tag] of opf.matchAll(/<itemref\b[^>]*>/gi)) {
    const item = manifest.get(attr(tag, 'idref'))
    if (!item || !/x?html/.test(item.type ?? '')) continue
    const file = at(stripFragment(item.href))
    if (!files[file]) continue
    const text = htmlToText(read(file))
    if (!text) continue
    const own = titles.get(file)
    const heading = own ?? /^## (.+)$/m.exec(text)?.[1]?.trim()
    lastTitle = heading || lastTitle
    sections.push({ title: lastTitle, text, loc: file })
  }
  if (!sections.length) throw new Error('EPUB has no readable chapters')
  return { title, sections }
}

/** PDF → sections by outline when it has one, else by groups of pages, parsed off the main thread. */
export async function parsePdf(bytes, { signal, timeoutMs = 60_000 } = {}) {
  signal?.throwIfAborted()
  const copy = new Uint8Array(bytes)
  const workerUrl = new URL('./pdf-worker.js', import.meta.url)
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    const worker = new Worker(workerUrl, { workerData: copy, transferList: [copy.buffer] })
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (err, value) => {
      if (settled) return
      settled = true
      cleanup()
      void worker.terminate()
      if (err) rejectPromise(err)
      else resolvePromise(value)
    }
    const onAbort = () => {
      const reason = signal.reason?.name === 'AbortError'
        ? signal.reason
        : new DOMException('PDF parsing cancelled by caller', 'AbortError')
      finish(reason)
    }
    const timer = setTimeout(() => {
      finish(new Error(`PDF parsing exceeded ${Math.round(timeoutMs / 1000)} seconds`))
    }, timeoutMs)
    timer.unref?.()
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    worker.once('message', (msg) => {
      if (msg?.ok) finish(null, msg.result)
      else finish(new Error(msg?.message || 'PDF parsing failed'))
    })
    worker.once('error', (error) => finish(error))
    worker.once('exit', (code) => {
      if (!settled) {
        finish(new Error(code === 0 ? 'PDF worker exited without result' : `PDF worker exited with code ${code}`))
      }
    })
  })
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.learn', 'dist', 'build', 'out', 'target', 'vendor', '.venv', 'venv', '__pycache__', '.next', '.cache', 'coverage', '.idea', '.vscode'])
const MANIFESTS = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'Gemfile', 'composer.json', 'requirements.txt', 'setup.py', 'CMakeLists.txt', 'Makefile']
const DOCS = /^(readme|architecture|contributing|design|overview)(\.[a-z]+)?$/i

/** Bounded file tree, docs and heuristic source-signature index; never executes source. */
export async function parseRepo(dir, { maxFiles = 1500 } = {}) {
  const tree = []
  const docs = []
  const counts = new Map()
  const sources = []
  async function walk(rel, depth) {
    if (tree.length >= maxFiles || depth > 20) return
    const entries = (await readdir(join(dir, rel), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (tree.length >= maxFiles) return
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue
        tree.push(`${'  '.repeat(depth)}${entry.name}/`)
        await walk(path, depth + 1)
      } else if (entry.isFile()) {
        tree.push(`${'  '.repeat(depth)}${entry.name}`)
        const ext = extname(entry.name).toLowerCase() || entry.name
        counts.set(ext, (counts.get(ext) ?? 0) + 1)
        if (/\.(?:[cm]?jsx?|tsx?|py|rs|go)$/i.test(path) && sources.length < 300) sources.push(path)
        if ((depth === 0 && (MANIFESTS.includes(entry.name) || DOCS.test(entry.name))) || (depth <= 1 && /^docs?$/.test(rel) && /\.(md|txt|rst)$/i.test(entry.name))) {
          docs.push(path)
        }
      }
    }
  }
  await walk('', 0)
  const langs = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([ext, n]) => `${ext} ×${n}`).join('，')
  const sections = [{ title: '目录结构', loc: '.', text: `文件类型：${langs}\n\n${tree.join('\n')}${tree.length >= maxFiles ? '\n…（已截断）' : ''}` }]
  let bytesRead = 0
  async function boundedRead(path) {
    const info = await lstat(join(dir, path))
    if (!info.isFile() || info.nlink > 1 || info.size > 512 * 1024 || bytesRead + info.size > 8 * 1024 * 1024) return ''
    bytesRead += info.size
    return decodeText(await readFile(join(dir, path)))
  }
  for (const path of docs.slice(0, 20)) {
    const text = await boundedRead(path)
    if (text.trim()) sections.push(...parseText(text, path).map((s) => ({ ...s, title: s.title === path ? path : `${path} · ${s.title}`, loc: path })))
  }
  for (const path of sources) {
    const symbols = extractSymbols(await boundedRead(path), path)
    if (symbols.length) sections.push({ title: `接口索引 · ${path}`, loc: path, text: `启发式声明摘要（非完整语法解析；行号对应导入快照）：\n${symbols.join('\n')}` })
  }
  if (sources.length >= 300 || bytesRead >= 8 * 1024 * 1024) sections[0].text += '\n接口扫描受限：最多 300 个源码文件、单文件 512 KiB、总读取 8 MiB。'
  return { title: basename(dir), sections }
}

/* ---------- tools ---------- */

function inWorkspace(cwd, path) {
  const abs = isAbsolute(path) ? path : resolve(cwd, path)
  const rel = relative(cwd, abs)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`${path} is outside the workspace ${cwd}. Ask the learner to copy the file into the workspace (or attach it here) and try again.`)
  }
  return abs
}

const KIND_BY_EXT = { '.pdf': 'pdf', '.epub': 'epub', '.txt': 'text', '.md': 'text', '.markdown': 'text', '.rst': 'text' }

// Apply the same path checks to imported blocks and their sources. An
// unchanged material ID does not imply that its files are still ordinary.
export async function rejectMaterialLinks(cwd, file) {
  let path = resolve(cwd)
  for (const part of relative(path, file).split(sep)) {
    if (!part) break
    path = join(path, part)
    const entry = await lstat(path).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error))
    if (!entry) break
    if (entry.isSymbolicLink() || (entry.isFile() && entry.nlink > 1)) throw new Error('material paths must not contain symbolic or hard links')
  }
}

export async function readMaterialJson(cwd, file, fallback) {
  await rejectMaterialLinks(cwd, file)
  return store.readJson(file, fallback)
}

export async function loadMaterial(cwd, id) {
  const meta = await readMaterialJson(cwd, join(store.paths(cwd).material(id), 'meta.json'), null)
  if (!meta) throw new Error(`unknown material ${JSON.stringify(id)}: see material_list`)
  return meta
}

export function parseBlockRef(ref, fallbackId) {
  const m = /^(?:([A-Za-z0-9._-]+)#)?(\d+)$/.exec(String(ref).trim())
  if (!m) throw new Error(`invalid block ref ${JSON.stringify(ref)}: use "<materialId>#<n>" or a number`)
  const id = m[1] ?? fallbackId
  if (!id) throw new Error(`block ref ${ref} needs a material id`)
  return { id, n: Number(m[2]) }
}

async function readFileBounded(abs, maxBytes, signal) {
  const fh = await open(abs, 'r')
  try {
    const fdStat = await fh.stat()
    if (!fdStat.isFile() || fdStat.nlink !== 1) {
      throw new Error('material file must be an ordinary unlinked file')
    }
    if (fdStat.size > maxBytes) {
      throw new Error(`file is too large (${Math.round(fdStat.size / 1048576)} MiB, limit ${Math.round(maxBytes / 1048576)} MiB)`)
    }
    const chunkSize = 64 * 1024
    const chunks = []
    let total = 0
    for (;;) {
      signal?.throwIfAborted()
      const buf = Buffer.allocUnsafe(chunkSize)
      const { bytesRead } = await fh.read(buf, 0, chunkSize, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxBytes) {
        throw new Error(`file grew beyond the ${Math.round(maxBytes / 1048576)} MiB limit while reading`)
      }
      chunks.push(bytesRead === chunkSize ? buf : buf.subarray(0, bytesRead))
    }
    return Buffer.concat(chunks, total)
  } finally {
    await fh.close()
  }
}

export const ingestMaterial = {
  name: 'ingest_material',
  managesTransaction: true,
  description:
    'Import a workspace PDF, EPUB, TXT/Markdown file, code repository directory, or HTTPS Git repository URL into numbered blocks. ' +
    'Returns its table of contents with internal block ids for material_read and sources fields; in learner-visible replies, cite the material title and section heading rather than raw ids. Unchanged content reuses its id; changed content gets a new id so existing citations stay valid.',
  parameters: {
    path: { type: 'string', required: true, description: '工作区内的文件或目录路径，或无凭据的 HTTPS Git 仓库 URL' },
    title: { type: 'string', description: '材料标题；省略则从文件中读取' },
  },
  async execute(args, env) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(args.path) || /^[^/]+@[^:]+:/.test(args.path)) {
      return withGitRepository(args.path, async (directory, repository) => {
        const parsed = await parseRepo(directory)
        parsed.title = new URL(repository.url).pathname.split('/').filter(Boolean).pop()?.replace(/\.git$/, '') || 'Repository'
        parsed.sections.unshift({ title: '仓库来源', loc: repository.url, text: `URL: ${repository.url}\nCommit: ${repository.commit}\n浅克隆快照；未执行源码或递归获取子模块。` })
        env.signal?.throwIfAborted()
        return store.withWorkspaceWrite(env.cwd, () => persistMaterial(args, env, parsed, 'repo', repository.url, repository))
      })
    }
    const abs = inWorkspace(env.cwd, args.path)
    await rejectMaterialLinks(env.cwd, abs)
    const info = await stat(abs).catch(() => null)
    if (!info) throw new Error(`no such file or directory: ${args.path}`)
    let kind
    let parsed
    if (info.isDirectory()) {
      kind = 'repo'
      parsed = await parseRepo(abs)
    } else {
      if (!info.isFile()) throw new Error(`unsupported file entry (expected regular file or directory): ${args.path}`)
      kind = KIND_BY_EXT[extname(abs).toLowerCase()]
      if (!kind) throw new Error(`unsupported file type ${extname(abs) || '(none)'}: supported are .pdf, .epub, .txt, .md, and directories (code repositories)`)
      const maxBytes = MAX_BYTES_BY_KIND[kind]
      if (info.size > maxBytes) throw new Error(`file is too large (${Math.round(info.size / 1048576)} MiB, limit ${Math.round(maxBytes / 1048576)} MiB)`)
      const bytes = await readFileBounded(abs, maxBytes, env.signal)
      if (kind === 'pdf') parsed = await parsePdf(bytes, { signal: env.signal })
      else if (kind === 'epub') parsed = parseEpub(new Uint8Array(bytes))
      else parsed = { title: '', sections: parseText(decodeText(bytes), basename(abs)) }
    }
    env.signal?.throwIfAborted()
    return store.withWorkspaceWrite(env.cwd, () => persistMaterial(args, env, parsed, kind, relative(env.cwd, abs) || '.'))
  },
}

const cleanSingleLine = value => String(value ?? '').replace(/[\r\n]+/g, ' ').trim()

export function renderMaterialReader(meta, blocks) {
  const title = cleanSingleLine(meta?.title || meta?.id || 'Material')
  const lines = [`《${title}》`]
  if (meta?.path) lines.push(`来源：${cleanSingleLine(meta.path)}`)
  lines.push('')
  const linesByBlock = new Map()
  for (const block of blocks ?? []) {
    const loc = block?.loc ? ` (${cleanSingleLine(block.loc)})` : ''
    const heading = cleanSingleLine(block?.title) || `第 ${block.n} 节`
    linesByBlock.set(block.n, lines.length + 1)
    lines.push(`=== [${block.n}] ${heading}${loc} ===`)
    const body = String(block?.text ?? '').replace(/\r\n?/g, '\n')
    lines.push(...body.split('\n'), '')
  }
  return { text: lines.join('\n'), linesByBlock }
}

async function persistMaterial(args, env, parsed, kind, relPath, repository) {
    const blocks = toBlocks(parsed.sections)
    if (!blocks.length) throw new Error('no readable text found in this material')

    const history = (await listMaterials(env.cwd, { includeHistory: true })).filter((m) => m.path === relPath)
    const hash = blockHash(blocks)
    let existing
    for (const material of history) {
      // Older imports have no hash. Compare their stored blocks without changing their refs.
      const oldHash = material.hash ?? blockHash(await readMaterialJson(env.cwd, join(store.paths(env.cwd).material(material.id), 'blocks.json'), []))
      if (oldHash === hash) { existing = material; break }
    }
    const id = existing?.id ?? store.newId('m')
    const dir = store.paths(env.cwd).material(id)
    const title = args.title || parsed.title || basename(relPath)
    const reader = renderMaterialReader({ id, title, path: relPath }, blocks)
    const meta = {
      id, kind, path: relPath, title,
      ...(repository ? { repository } : {}),
      chars: blocks.reduce((n, b) => n + b.text.length, 0),
      blocks: blocks.map(({ n, title: blockTitle, loc, text }) => ({
        n, title: blockTitle, loc, chars: text.length, readerLine: reader.linesByBlock.get(n),
      })),
      hash,
      revision: Math.max(0, ...history.map((m) => m.revision ?? 0)) + 1,
      ingestedAt: env.now().toISOString(),
    }
    const readerFile = join(dir, 'reader.txt')
    await rejectMaterialLinks(env.cwd, readerFile)
    const readerStat = await lstat(readerFile).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error))
    if (readerStat && !readerStat.isFile()) throw new Error('material reader path must be a regular file')
    env.signal?.throwIfAborted()
    if (!existing) await store.writeJson(join(dir, 'blocks.json'), blocks)
    if (!existing || !readerStat || existing.title !== title) await store.writeText(readerFile, reader.text)
    await store.writeJson(join(dir, 'meta.json'), meta)
    const hint = (blocks.length >= 8 || meta.chars >= 16000)
      ? `\n提示：这份材料篇幅较长，可先调用 material_preread(materialId="${id}") 粗读分章并起草第 1 阶段 2–4 个起步节点。`
      : ''
    return `${existing ? '已重新导入' : '已导入'}「${meta.title}」（${kind}，${blocks.length} 块，约 ${meta.chars} 字），id=${id}。${hint}\n\n${tocText(meta)}`
}

function tocText(meta, limit = 200) {
  const rows = meta.blocks.slice(0, limit).map((b) => `- ${meta.id}#${b.n} ${b.title}${b.loc && meta.kind === 'pdf' ? `（${b.loc}）` : ''} · ${b.chars} 字`)
  if (meta.blocks.length > limit) rows.push(`…另有 ${meta.blocks.length - limit} 块`)
  return rows.join('\n')
}

/** Latest import per path by default; old ids remain available through material_read. */
export async function listMaterials(cwd, { includeHistory = false } = {}) {
  const dir = store.paths(cwd).materialsDir
  await rejectMaterialLinks(cwd, dir)
  const names = await readdir(dir).catch((error) => (error.code === 'ENOENT' ? [] : Promise.reject(error)))
  const metas = []
  for (const name of names) {
    const meta = await readMaterialJson(dir, join(dir, name, 'meta.json'), null)
    if (meta) metas.push(meta)
  }
  metas.sort((a, b) => (b.revision ?? 0) - (a.revision ?? 0) || b.ingestedAt.localeCompare(a.ingestedAt) || a.id.localeCompare(b.id))
  if (includeHistory) return metas
  const seen = new Set()
  return metas.filter((meta) => {
    if (seen.has(meta.path)) return false
    seen.add(meta.path)
    return true
  })
}

export const materialList = {
  name: 'material_list',
  description: 'List imported materials, or show one material\'s table of contents when materialId is given.',
  parameters: { materialId: { type: 'string', description: '材料 id；给出时返回其目录' } },
  readOnly: true,
  async execute(args, env) {
    if (args.materialId) {
      const meta = await loadMaterial(env.cwd, args.materialId)
      return `「${meta.title}」（${meta.kind}，${meta.path}）\n\n${tocText(meta, 1000)}`
    }
    const metas = await listMaterials(env.cwd)
    if (!metas.length) return '尚未导入材料。'
    return metas.map((m) => `- ${m.id}「${m.title}」${m.kind}，${m.blocks.length} 块，${m.path}`).join('\n')
  },
}

/** Format a human-readable material citation ("《标题》 · 小节") without exposing raw internal IDs. */
export function formatBlockCitation(meta, block) {
  const materialTitle = String(meta?.title ?? '').trim()
  const blockTitle = String(block?.title ?? '').trim()
  const showLoc = meta?.kind === 'pdf' && block?.loc && !/^第\s*\d+/.test(blockTitle)
  const loc = showLoc ? `（${block.loc}）` : ''
  if (!materialTitle) return `${blockTitle}${loc}` || (meta?.id && block?.n ? `${meta.id}#${block.n}` : '')
  if (!blockTitle || blockTitle === materialTitle) {
    return `《${materialTitle}》${loc || (block?.n ? ` · 第 ${block.n} 节` : '')}`
  }
  if (blockTitle.startsWith(materialTitle + '（')) {
    return `《${materialTitle}》${blockTitle.slice(materialTitle.length)}${loc}`
  }
  return `《${materialTitle}》 · ${blockTitle}${loc}`
}

/** Resolve internal material block refs (m-xxxx#n) to human-readable titles; pass through URLs and unknown refs. */
export async function resolveSourceLabels(cwd, sources = []) {
  const labels = {}
  const cache = new Map()
  for (const raw of sources) {
    const ref = typeof raw === 'string' ? raw.trim() : ''
    if (!ref || ref in labels || /^https?:\/\//i.test(ref)) continue
    let parsed
    try { parsed = parseBlockRef(ref) } catch { continue }
    try {
      if (!cache.has(parsed.id)) {
        cache.set(parsed.id, await loadMaterial(cwd, parsed.id))
      }
      const meta = cache.get(parsed.id)
      const block = Array.isArray(meta?.blocks) ? meta.blocks.find((b) => b.n === parsed.n) : null
      if (block) labels[ref] = formatBlockCitation(meta, block)
    } catch {
      // Missing or unreadable material falls back gracefully to the raw ref.
    }
  }
  return labels
}

/** Pure read-only source jump descriptor for material block refs. Never writes to disk. */
export async function resolveSourceTargets(cwd, sources = []) {
  const targets = {}
  const cache = new Map()
  for (const raw of sources) {
    const ref = typeof raw === 'string' ? raw.trim() : ''
    if (!ref || ref in targets || /^https?:\/\//i.test(ref)) continue
    let parsed
    try { parsed = parseBlockRef(ref) } catch { continue }
    try {
      if (!cache.has(parsed.id)) {
        const meta = await loadMaterial(cwd, parsed.id)
        const dir = store.paths(cwd).material(parsed.id)
        const readerFile = join(dir, 'reader.txt')
        let hasReader = false
        try {
          await rejectMaterialLinks(cwd, readerFile)
          const entry = await lstat(readerFile).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error))
          hasReader = Boolean(entry && entry.isFile() && !entry.isSymbolicLink() && entry.nlink <= 1)
        } catch {
          hasReader = false
        }
        cache.set(parsed.id, { meta, hasReader })
      }
      const { meta, hasReader } = cache.get(parsed.id)
      const block = Array.isArray(meta?.blocks) ? meta.blocks.find((b) => b.n === parsed.n) : null
      if (!block) continue
      const line = Number.isInteger(block.readerLine) && block.readerLine >= 1 ? block.readerLine : null
      targets[ref] = {
        label: formatBlockCitation(meta, block),
        materialId: parsed.id,
        blockN: parsed.n,
        path: `.learn/materials/${parsed.id}/reader.txt`,
        line,
        ready: Boolean(hasReader && line),
      }
    } catch {
      // Missing, symlined, or unreadable material falls back gracefully.
    }
  }
  return targets
}

/** Lazily generate reader.txt + readerLine metadata for an existing material block ref under write lock. */
export async function ensureMaterialReader(cwd, rawRef) {
  const ref = typeof rawRef === 'string' ? rawRef.trim() : ''
  if (!ref || /^https?:\/\//i.test(ref)) {
    throw Object.assign(new Error('Invalid material reference.'), { status: 400 })
  }
  let parsed
  try {
    parsed = parseBlockRef(ref)
  } catch (err) {
    throw Object.assign(new Error(err.message), { status: 400 })
  }
  const { id, n } = parsed
  const dir = store.paths(cwd).material(id)
  const metaFile = join(dir, 'meta.json')
  const blocksFile = join(dir, 'blocks.json')
  const readerFile = join(dir, 'reader.txt')

  let meta
  try {
    meta = await loadMaterial(cwd, id)
  } catch (err) {
    if (/must not contain|outside|invalid/i.test(err.message)) throw Object.assign(new Error(err.message), { status: 400 })
    throw Object.assign(new Error(err.message), { status: 404 })
  }
  const blocks = await readMaterialJson(cwd, blocksFile, [])
  const block = blocks.find((b) => b.n === n)
  if (!block) throw Object.assign(new Error(`Material ${id} has no block ${n}.`), { status: 404 })

  await rejectMaterialLinks(cwd, metaFile)
  await rejectMaterialLinks(cwd, readerFile)
  const readerEntry = await lstat(readerFile).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error))
  if (readerEntry && (readerEntry.isSymbolicLink() || readerEntry.nlink > 1 || !readerEntry.isFile())) {
    throw Object.assign(new Error('material paths must not contain symbolic or hard links'), { status: 400 })
  }

  const metaBlock = Array.isArray(meta.blocks) ? meta.blocks.find((b) => b.n === n) : null
  let line = Number.isInteger(metaBlock?.readerLine) && metaBlock.readerLine >= 1 ? metaBlock.readerLine : null
  if (!readerEntry || !line) {
    const reader = renderMaterialReader(meta, blocks)
    line = reader.linesByBlock.get(n)
    await store.writeText(readerFile, reader.text)
    const nextBlocks = (Array.isArray(meta.blocks) ? meta.blocks : blocks).map((b) => ({
      ...b,
      readerLine: reader.linesByBlock.get(b.n) ?? b.readerLine,
    }))
    await store.writeJson(metaFile, { ...meta, blocks: nextBlocks })
  }

  return {
    ref: `${id}#${n}`,
    label: formatBlockCitation(meta, block),
    materialId: id,
    blockN: n,
    path: `.learn/materials/${id}/reader.txt`,
    line,
    ready: true,
  }
}

export const materialRead = {
  name: 'material_read',
  description:
    'Read material blocks by internal reference ("m-xxxx#3", or bare numbers together with materialId). Read only what the current knowledge point needs; ' +
    'base explanations and examples on these blocks, keep raw block ids for tool calls only, and cite the material title and section heading in learner-visible replies.',
  parameters: {
    materialId: { type: 'string', description: '默认材料 id（blocks 里写裸数字时使用）' },
    blocks: { type: 'array', required: true, items: { type: 'string' }, description: '块引用，如 ["m-ab12#3", "m-ab12#4"] 或 ["3","4"]' },
  },
  readOnly: true,
  async execute(args, env) {
    const out = []
    let total = 0
    const cache = new Map()
    for (const ref of args.blocks) {
      const { id, n } = parseBlockRef(ref, args.materialId)
      if (!cache.has(id)) {
        const meta = await loadMaterial(env.cwd, id)
        const blocks = await readMaterialJson(env.cwd, join(store.paths(env.cwd).material(id), 'blocks.json'), [])
        cache.set(id, { meta, blocks })
      }
      const { meta, blocks } = cache.get(id)
      const block = blocks.find((b) => b.n === n)
      if (!block) throw new Error(`material ${id} has no block ${n}`)
      if (total + block.text.length > READ_LIMIT && out.length) {
        out.push(`（已达单次读取上限，剩余块请再次调用：${args.blocks.slice(args.blocks.indexOf(ref)).join(', ')}）`)
        break
      }
      total += block.text.length
      out.push(`### ${formatBlockCitation(meta, block)} [${id}#${n}]\n\n${block.text}`)
    }
    return out.join('\n\n---\n\n')
  },
}

const indexMaterial = createMaterialIndexer()

export const materialSearch = {
  name: 'material_search',
  description: 'Find material blocks using Chinese/English word segmentation and BM25 length-normalized ranking. Returns internal block ids, material titles, and snippets; read blocks with material_read before citing their title and section to the learner.',
  parameters: {
    query: { type: 'string', required: true, description: '自然语言或关键词；支持连续中文与中英混合，按 BM25 相关度排序' },
    materialId: { type: 'string', description: '只搜某个材料' },
    limit: { type: 'integer', description: '最多返回几块，默认 10' },
  },
  readOnly: true,
  managesTransaction: true,
  async execute(args, env) {
    const terms = searchTerms(args.query)
    if (!terms.length) throw new Error('query is empty or contains only stop words')
    const limit = Number.isInteger(args.limit) ? Math.max(1, Math.min(100, args.limit)) : 10
    // Snapshot local results first. Never wait for an optional provider inside the workspace lock.
    const hits = await store.withWorkspaceRead(env.cwd, async () => {
      const metas = args.materialId ? [await loadMaterial(env.cwd, args.materialId)] : await listMaterials(env.cwd)
      const documents = []
      for (const meta of metas) {
        // Recheck the current blocks even when the metadata hash is unchanged.
        const file = join(store.paths(env.cwd).material(meta.id), 'blocks.json')
        const blocks = await readMaterialJson(env.cwd, file, [])
        const stats = indexMaterial(file, meta.revision, blocks)
        for (const [i, block] of blocks.entries()) {
          documents.push({ ref: `${meta.id}#${block.n}`, materialKind: meta.kind, meta, block, ...stats[i] })
        }
      }
      return rankIndexed(documents, terms, Math.max(20, limit))
    })
    if (!hits.length) return `没有匹配「${terms.join(' ')}」的块。`
    const ranked = await rerankMaterialBlocks({ cwd: env.cwd, query: args.query, hits, signal: env.signal })
    return ranked.slice(0, limit).map((h) => `- ${h.ref} ${formatBlockCitation(h.meta, h.block)}：…${h.snippet}…`).join('\n')
  },
}

/** Check local references against the same reader and check URL syntax without fetching. */
export async function validateSources(cwd, sources = []) {
  const refs = [...new Set(sources.map((source) => source.trim()))]
  for (const ref of refs) {
    if (/^https?:\/\//i.test(ref)) {
      new URL(ref)
    } else {
      await materialRead.execute({ blocks: [ref] }, { cwd })
    }
  }
  return refs
}

export const INGEST_TOOLS = [ingestMaterial, materialList, materialRead, materialSearch]
