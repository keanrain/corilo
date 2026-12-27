import path from 'node:path';
import YAML from 'yaml';
import { assessCognitiveConflicts, isDecisionSlotEnabled } from './decision.mjs';

const fail = (status, message) => Object.assign(new Error(message), { status });
const HASH_RE = /^[a-f0-9]{64}$/;
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const RESERVED_ROOT_NAMES = new Set(['chat.md', 'later.md']);
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const CONTRAST_CUE_RE = /决定|改为|不再|放弃|替代|推翻|冲突|推倒|弃用|\bdeprecated\b|\binstead of\b|\bno longer\b|\bsupersedes\b|\breplace[sd]?\b|\bcontrary\b|\bconflict(?:s|ing)?\b/i;
const YMD_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FENCE_RE = /^(`{3,}|~{3,})/;

export const TRUST_TIERS = Object.freeze(['user', 'agent', 'external']);
export const TIMELINE_MARKER = '<!-- timeline -->';

export function normalizeTrustTier(raw, { filePath = '', fallback = null, strict = true } = {}) {
  if (raw === undefined || raw === null || raw === '') {
    return /^raw\//i.test(String(filePath || '')) ? 'external' : fallback;
  }
  if (typeof raw !== 'string') {
    if (strict) throw fail(400, 'trust_tier 仅支持 user、agent 或 external');
    return fallback;
  }
  const clean = raw.trim().toLowerCase();
  if (TRUST_TIERS.includes(clean)) return clean;
  if (strict) throw fail(400, 'trust_tier 仅支持 user、agent 或 external');
  return fallback;
}

export function formatTimelineEntry({ date, source, summary } = {}) {
  const day = date === undefined || date === null || date === '' ? formatDateYMD() : String(date).trim();
  if (!YMD_DATE_RE.test(day)) {
    throw fail(400, 'timeline date 需为 YYYY-MM-DD 格式');
  }
  const [y, m, d] = day.split('-').map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  if (parsed.getUTCFullYear() !== y || parsed.getUTCMonth() + 1 !== m || parsed.getUTCDate() !== d) {
    throw fail(400, 'timeline date 不是有效日期');
  }
  const cleanSource = typeof source === 'string' ? source.trim() : '';
  if (!cleanSource || /[\r\n]/.test(cleanSource) || [...cleanSource].length > 80) {
    throw fail(400, 'timeline source 需为单行非空文字（1–80 字符）');
  }
  const cleanSummary = typeof summary === 'string' ? summary.trim() : '';
  if (!cleanSummary || /[\r\n]/.test(cleanSummary) || [...cleanSummary].length > 400) {
    throw fail(400, 'timeline summary 需为单行非空文字（1–400 字符）');
  }
  return `- **${day}** | ${cleanSource} — ${cleanSummary}`;
}

function findBodyStartLine(lines) {
  if (lines.length === 0 || lines[0].trim() !== '---') return 0;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') return i + 1;
  }
  return 0;
}

export function appendTimelineEntry(markdownText, { date, source, summary } = {}) {
  if (typeof markdownText !== 'string') {
    throw fail(400, 'markdownText 必须是字符串');
  }
  const bullet = formatTimelineEntry({ date, source, summary });
  const normalized = markdownText.replace(/\r\n/g, '\n');
  const hadTrailingNewline = normalized.endsWith('\n');
  const lines = normalized === '' ? [] : normalized.split('\n');
  if (hadTrailingNewline) lines.pop();

  const startIdx = findBodyStartLine(lines);
  let activeFence = null;
  let markerIdx = -1;
  for (let i = startIdx; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();
    const fenceMatch = FENCE_RE.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!activeFence) {
        activeFence = { char: marker[0], len: marker.length };
      } else if (marker[0] === activeFence.char && marker.length >= activeFence.len && trimmed.slice(marker.length).trim() === '') {
        activeFence = null;
      }
      continue;
    }
    if (!activeFence && lines[i].trim() === TIMELINE_MARKER) {
      markerIdx = i;
      break;
    }
  }

  if (markerIdx === -1) {
    if (lines.length === 0) {
      return `${TIMELINE_MARKER}\n\n## Timeline\n\n${bullet}\n`;
    }
    let end = lines.length;
    while (end > 0 && lines[end - 1].trim() === '') end--;
    const head = lines.slice(0, end).join('\n');
    return `${head}\n\n${TIMELINE_MARKER}\n\n## Timeline\n\n${bullet}\n`;
  }

  let insertAt = lines.length;
  while (insertAt > markerIdx + 1 && lines[insertAt - 1].trim() === '') {
    insertAt--;
  }
  lines.splice(insertAt, 0, bullet);
  return `${lines.join('\n')}\n`;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'your', 'about', 'have', 'will',
  'not', 'but', 'are', 'was', 'were', 'been', 'being', 'what', 'when', 'where', 'which', 'while',
  'then', 'than', 'also', 'only', 'more', 'most', 'some', 'such', 'just', 'over', 'very', 'can',
  'could', 'should', 'would', 'may', 'might', 'does', 'did', 'note', 'notes', 'draft', 'canonical',
  '我们', '你们', '他们', '这个', '那个', '一种', '一个', '一些', '进行', '使用', '通过', '关于',
  '如果', '因为', '所以', '但是', '已经', '可以', '需要', '应该', '没有', '不是', '笔记', '草稿',
]);

function formatDateYMD(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function checkSignal(signal) {
  if (signal?.aborted) throw fail(409, '操作已取消');
}

function isInboxPath(notePath) {
  return typeof notePath === 'string' && /^inbox\//i.test(notePath);
}

function isReservedRootPath(notePath) {
  return typeof notePath === 'string' && !notePath.includes('/') && RESERVED_ROOT_NAMES.has(notePath.toLowerCase());
}

export function parseFrontmatter(text) {
  if (typeof text !== 'string') return { data: {}, body: '', hasFrontmatter: false };
  const match = FRONTMATTER_RE.exec(text);
  if (!match) return { data: {}, body: text, hasFrontmatter: false };
  try {
    const parsed = YAML.parse(match[1]);
    if (!isPlainObject(parsed)) return { data: {}, body: text, hasFrontmatter: false };
    return { data: parsed, body: text.slice(match[0].length), hasFrontmatter: true };
  } catch {
    return { data: {}, body: text, hasFrontmatter: false };
  }
}

export function formatFrontmatter(data, body = '') {
  const yamlText = YAML.stringify(data, { lineWidth: 0 }).trimEnd();
  const content = typeof body === 'string' ? body : '';
  if (!content) return `---\n${yamlText}\n---\n`;
  const leading = content.startsWith('\n') || content.startsWith('\r\n') ? content : `\n${content}`;
  return `---\n${yamlText}\n---${leading}`;
}

function cleanStringList(raw, { maxItems = 20, maxLen = 48, label = '标签' } = {}) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw fail(400, `${label}必须是数组`);
  if (raw.length > maxItems) throw fail(400, `${label}最多 ${maxItems} 项`);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') throw fail(400, `${label}项必须是字符串`);
    const trimmed = item.trim();
    if (!trimmed) continue;
    if ([...trimmed].length > maxLen) throw fail(400, `${label}项长度超过 ${maxLen} 字符`);
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function slugifyTitle(title) {
  let slug = String(title || '')
    .normalize('NFC')
    .replace(/[<>:"|?*\\/\x00-\x1f]/g, ' ')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-. ]+|[-. ]+$/g, '');
  if (!slug || slug.startsWith('.') || WINDOWS_RESERVED_RE.test(slug)) {
    slug = 'draft';
  }
  while (Buffer.byteLength(slug, 'utf8') > 120 && slug.length > 1) {
    slug = [...slug].slice(0, -1).join('').replace(/[-. ]+$/g, '') || 'draft';
  }
  return slug;
}

function deriveTitle(explicitTitle, frontmatter, body, fallbackPath = '') {
  if (typeof explicitTitle === 'string' && explicitTitle.trim()) return explicitTitle.trim();
  if (typeof frontmatter?.title === 'string' && frontmatter.title.trim()) return frontmatter.title.trim();
  const heading = /^#{1,3}\s+(.+)$/m.exec(body || '');
  if (heading?.[1]?.trim()) return heading[1].trim().slice(0, 160);
  if (fallbackPath) {
    return path.posix.basename(fallbackPath).replace(/\.(md|markdown)$/i, '').replace(/^\d{4}-\d{2}-\d{2}-/, '');
  }
  return '';
}

function normalizeTitleKey(value) {
  return String(value || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s\-_.,:;!?，。：；！？"'`()[\]{}]+/g, '');
}

function extractTokens({ title = '', body = '', domain = '', tags = [] }) {
  const headings = [...String(body || '').matchAll(/^#{1,3}\s+(.+)$/gm)].map(m => m[1]).join(' ');
  const combined = [title, domain, ...(Array.isArray(tags) ? tags : []), headings].join(' ');
  const scores = new Map();
  const addToken = (raw, weight = 1) => {
    const token = raw.trim().toLowerCase();
    if (!token || STOPWORDS.has(token)) return;
    scores.set(token, (scores.get(token) ?? 0) + weight);
  };

  for (const tag of Array.isArray(tags) ? tags : []) {
    if (typeof tag === 'string' && tag.trim().length >= 2) addToken(tag, 3);
  }
  if (typeof domain === 'string' && domain.trim().length >= 2) addToken(domain, 2);

  for (const match of combined.matchAll(/[a-z0-9][a-z0-9_-]{2,}/gi)) {
    addToken(match[0], 2);
  }
  for (const match of combined.matchAll(/[\p{Script=Han}]{2,}/gu)) {
    const run = match[0];
    if (run.length <= 4) {
      addToken(run, 3);
    } else {
      addToken(run.slice(0, 4), 2);
      for (let i = 0; i <= run.length - 2 && i < 12; i++) {
        addToken(run.slice(i, i + 2), 1);
      }
    }
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .map(([token]) => token)
    .slice(0, 12);
}

function bodyExcerpt(body, maxChars = 700) {
  const text = String(body || '').trim();
  return text.length > maxChars ? text.slice(0, maxChars).toWellFormed() : text.toWellFormed();
}

function validateTargetPath(store, targetPath, label = '目标路径') {
  if (typeof targetPath !== 'string' || !targetPath.trim()) throw fail(400, `${label}不能为空`);
  const clean = targetPath.trim();
  store.parts(clean);
  if (isInboxPath(clean)) throw fail(400, `${label}不能位于 inbox/ 目录下`);
  if (isReservedRootPath(clean)) throw fail(400, `${label}不能为保留文件 Chat.md 或 Later.md`);
  return clean;
}

export async function stageDraft(store, {
  title,
  body,
  tags,
  domain,
  source,
  targetHint,
  trustTier,
  signal,
} = {}) {
  checkSignal(signal);
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  if (!cleanTitle || [...cleanTitle].length > 160) {
    throw fail(400, '草稿标题需为 1–160 字符的非空字符串');
  }
  if (typeof body !== 'string') {
    throw fail(400, '草稿正文不能为空');
  }
  const parsedBody = parseFrontmatter(body);
  const cleanBody = parsedBody.hasFrontmatter ? parsedBody.body : body;
  if (!cleanBody.trim()) {
    throw fail(400, '草稿正文不能为空');
  }
  const cleanTags = cleanStringList(tags, { maxItems: 20, maxLen: 48, label: '标签' });
  const cleanDomain = domain === undefined || domain === null ? '' : String(domain).trim();
  if ([...cleanDomain].length > 80) throw fail(400, '领域长度超过 80 字符');
  const cleanSource = source === undefined || source === null ? '' : String(source).trim();
  if ([...cleanSource].length > 200) throw fail(400, '来源长度超过 200 字符');
  const cleanTargetHint = targetHint === undefined || targetHint === null || targetHint === ''
    ? ''
    : validateTargetPath(store, targetHint, '建议归档路径 target_hint');
  const resolvedTrustTier = trustTier !== undefined && trustTier !== null && trustTier !== ''
    ? normalizeTrustTier(trustTier, { strict: true })
    : normalizeTrustTier(parsedBody.data?.trust_tier, { fallback: 'agent', strict: true });

  const datePrefix = formatDateYMD();
  const slug = slugifyTitle(cleanTitle);
  const frontmatter = {
    ...(parsedBody.hasFrontmatter ? parsedBody.data : {}),
    title: cleanTitle,
    status: 'draft',
    trust_tier: resolvedTrustTier,
    created_at: datePrefix,
    ...(cleanDomain ? { domain: cleanDomain } : {}),
    ...(cleanTags.length > 0 ? { tags: cleanTags } : {}),
    ...(cleanSource ? { source: cleanSource } : {}),
    ...(cleanTargetHint ? { target_hint: cleanTargetHint } : {}),
  };
  const draftContent = formatFrontmatter(frontmatter, cleanBody);

  let saved = null;
  for (let suffix = 1; suffix <= 50; suffix++) {
    checkSignal(signal);
    const candidatePath = suffix === 1
      ? `inbox/${datePrefix}-${slug}.md`
      : `inbox/${datePrefix}-${slug}-${suffix}.md`;
    try {
      const result = await store.save({ path: candidatePath, text: draftContent, expected: null, signal });
      saved = { path: result.path, version: result.version };
      break;
    } catch (error) {
      if (error?.status === 409 && error?.occupied === true && !signal?.aborted) continue;
      throw error;
    }
  }
  if (!saved) {
    throw fail(409, '同日同名草稿已超过 50 份，请调整标题后重试');
  }

  const queryTokens = extractTokens({ title: cleanTitle, body: cleanBody, domain: cleanDomain, tags: cleanTags }).slice(0, 6);
  const relatedDrafts = [];
  if (queryTokens.length > 0) {
    try {
      const page = await store.browse({ query: 'inbox/', signal });
      const scored = [];
      for (const item of page?.items || []) {
        if (item.path === saved.path) continue;
        const lower = item.path.normalize('NFC').toLowerCase();
        const hits = queryTokens.filter(tok => lower.includes(tok)).length;
        if (hits > 0) scored.push({ path: item.path, score: hits });
      }
      scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
      for (const match of scored.slice(0, 3)) {
        relatedDrafts.push({ path: match.path, score: match.score });
      }
    } catch (error) {
      if (signal?.aborted) throw fail(409, '操作已取消');
    }
  }

  return {
    path: saved.path,
    version: saved.version,
    status: 'draft',
    trustTier: resolvedTrustTier,
    targetHint: cleanTargetHint || null,
    relatedDrafts,
  };
}

export async function checkCognitiveConflicts(store, {
  draftPath,
  title,
  text,
  domain,
  tags,
  excludePath,
  getDecisions,
  signal,
} = {}) {
  checkSignal(signal);
  let rawText = typeof text === 'string' ? text : '';
  let resolvedDraftPath = '';
  if (typeof draftPath === 'string' && draftPath.trim()) {
    resolvedDraftPath = draftPath.trim();
    const loaded = await store.read(resolvedDraftPath);
    if (!rawText) rawText = loaded.text;
  }
  const parsedProposed = parseFrontmatter(rawText);
  const proposedTitle = deriveTitle(title, parsedProposed.data, parsedProposed.body, resolvedDraftPath);
  const proposedDomain = typeof domain === 'string' && domain.trim()
    ? domain.trim()
    : (typeof parsedProposed.data?.domain === 'string' ? parsedProposed.data.domain.trim() : '');
  const proposedTags = tags !== undefined
    ? cleanStringList(tags, { maxItems: 20, maxLen: 48, label: '标签' })
    : (Array.isArray(parsedProposed.data?.tags) ? parsedProposed.data.tags.filter(t => typeof t === 'string' && t.trim()).map(t => t.trim()).slice(0, 20) : []);
  const proposedTrustTier = normalizeTrustTier(parsedProposed.data?.trust_tier, { filePath: resolvedDraftPath, strict: false });

  if (!proposedTitle && !parsedProposed.body.trim()) {
    throw fail(400, '请提供 draft_path，或提供非空的 title / text');
  }

  const excluded = new Set([resolvedDraftPath, excludePath].filter(Boolean));
  const tokens = extractTokens({
    title: proposedTitle,
    body: parsedProposed.body,
    domain: proposedDomain,
    tags: proposedTags,
  });
  const normalizedProposedTitle = normalizeTitleKey(proposedTitle);

  // Bounded browse (up to 3 pages / 300 entries)
  const candidateScores = new Map();
  const isCanonicalCandidate = filePath => (
    !excluded.has(filePath)
    && !isInboxPath(filePath)
    && !isReservedRootPath(filePath)
  );
  const addScore = (filePath, delta) => {
    if (!isCanonicalCandidate(filePath)) return;
    candidateScores.set(filePath, (candidateScores.get(filePath) ?? 0) + delta);
  };

  let cursor = null;
  let browsedCount = 0;
  for (let pageIdx = 0; pageIdx < 3; pageIdx++) {
    checkSignal(signal);
    const page = await store.browse({ ...(cursor ? { cursor } : {}), signal });
    const items = Array.isArray(page?.items) ? page.items : [];
    for (const item of items) {
      if (!isCanonicalCandidate(item.path)) continue;
      browsedCount++;
      const base = path.posix.basename(item.path).replace(/\.(md|markdown)$/i, '');
      const normalizedBase = normalizeTitleKey(base);
      if (normalizedProposedTitle && normalizedBase && normalizedBase === normalizedProposedTitle) {
        addScore(item.path, 10);
      }
      const lowerPath = item.path.normalize('NFC').toLowerCase();
      for (const tok of tokens) {
        if (lowerPath.includes(tok)) addScore(item.path, 2);
      }
    }
    if (!page?.hasMore || !page.nextCursor) break;
    cursor = page.nextCursor;
  }

  // Up to 4 targeted ripgrep searches using top tokens
  for (const tok of tokens.slice(0, 4)) {
    checkSignal(signal);
    if (Buffer.byteLength(tok, 'utf8') > 256 || /[\0\n\r]/.test(tok)) continue;
    try {
      const searchRes = await store.search({ query: tok, signal });
      for (const hit of searchRes?.items || []) {
        addScore(hit.path, hit.kind === 'filename' ? 3 : 2);
      }
    } catch (error) {
      if (signal?.aborted || error?.status === 409) throw error;
      // Ignore search limit/unavailable errors so conflict radar degrades gracefully.
    }
  }

  const rankedPaths = [...candidateScores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([filePath, score]) => ({ path: filePath, score }));

  const candidates = [];
  for (const entry of rankedPaths) {
    checkSignal(signal);
    try {
      const note = await store.read(entry.path);
      const parsed = parseFrontmatter(note.text);
      if (parsed.data?.status === 'archived') continue;
      candidates.push({
        path: entry.path,
        score: entry.score,
        title: deriveTitle('', parsed.data, parsed.body, entry.path),
        domain: typeof parsed.data?.domain === 'string' ? parsed.data.domain.trim() : '',
        tags: Array.isArray(parsed.data?.tags) ? parsed.data.tags.filter(t => typeof t === 'string').slice(0, 20) : [],
        trustTier: normalizeTrustTier(parsed.data?.trust_tier, { filePath: entry.path, strict: false }),
        excerpt: bodyExcerpt(parsed.body, 700),
      });
    } catch (error) {
      if (error?.status === 404 || error?.status === 413) continue;
      throw error;
    }
  }

  const proposedPayload = {
    title: proposedTitle,
    domain: proposedDomain,
    tags: proposedTags,
    trustTier: proposedTrustTier,
    excerpt: bodyExcerpt(parsedProposed.body, 700),
  };

  const maybeTrustWarning = candidateTier => (
    (proposedTrustTier === 'external' || proposedTrustTier === 'agent') && candidateTier === 'user'
      ? '新内容来源为外部/代理整理，与用户自写正式笔记相关，请人工确认后再覆盖或替代'
      : null
  );

  let decisionsAttempted = false;
  if (typeof getDecisions === 'function' && candidates.length > 0) {
    const decisionOpts = getDecisions('conflict');
    if (isDecisionSlotEnabled(decisionOpts?.config, 'conflict') && typeof decisionOpts?.service?.decide === 'function') {
      decisionsAttempted = true;
      const assessed = await assessCognitiveConflicts({
        proposed: proposedPayload,
        candidates,
        ...decisionOpts,
        signal,
      });
      if (assessed) {
        const annotated = assessed.conflicts.map(item => {
          const warning = maybeTrustWarning(item.candidateTrustTier ?? null);
          return warning ? { ...item, trustWarning: warning } : item;
        });
        const hasHighRiskConflicts = annotated.some(item => item.severity === 'high');
        return {
          radarMode: 'decisions',
          proposedTrustTier,
          hasHighRiskConflicts,
          checkedCount: browsedCount,
          candidatesChecked: candidates.length,
          conflicts: annotated,
        };
      }
    }
  }

  // Deterministic heuristic fallback (offline-ready, zero external calls)
  const proposedHasContrast = CONTRAST_CUE_RE.test(parsedProposed.body);
  const rank = { high: 3, medium: 2, low: 1 };
  const conflicts = [];
  for (const candidate of candidates) {
    const candidateTitleKey = normalizeTitleKey(candidate.title);
    const sameTitle = Boolean(normalizedProposedTitle && candidateTitleKey && normalizedProposedTitle === candidateTitleKey);
    const domainOverlap = Boolean(proposedDomain && candidate.domain && proposedDomain.toLowerCase() === candidate.domain.toLowerCase());
    const tagOverlap = proposedTags.some(t => candidate.tags.some(ct => ct.toLowerCase() === t.toLowerCase()));
    const hasContrast = proposedHasContrast || CONTRAST_CUE_RE.test(candidate.excerpt);

    let relation = null;
    let severity = null;
    let reason = '';
    if (sameTitle) {
      relation = 'duplicate_title';
      severity = 'high';
      reason = '与已有正式笔记标题完全相同，可能重复或需要合并/演进';
    } else if ((domainOverlap || tagOverlap || candidate.score >= 4) && hasContrast) {
      relation = 'related_review';
      severity = 'medium';
      reason = '主题相关且正文包含修订/替代/冲突线索，建议人工复核';
    } else if (candidate.score >= 3 || domainOverlap || tagOverlap) {
      relation = 'related_note';
      severity = 'low';
      reason = '与已有正式笔记主题相关，可补充关联或核对口径';
    }
    if (!relation) continue;
    const warning = maybeTrustWarning(candidate.trustTier ?? null);
    conflicts.push({
      path: candidate.path,
      title: candidate.title,
      candidateTrustTier: candidate.trustTier ?? null,
      relation,
      severity,
      score: candidate.score,
      reason,
      ...(warning ? { trustWarning: warning } : {}),
    });
  }
  conflicts.sort((a, b) => (rank[b.severity] - rank[a.severity]) || ((b.score ?? 0) - (a.score ?? 0)) || a.path.localeCompare(b.path));
  const hasHighRiskConflicts = conflicts.some(item => item.severity === 'high');
  return {
    radarMode: decisionsAttempted ? 'heuristic_fallback' : 'heuristic',
    proposedTrustTier,
    hasHighRiskConflicts,
    checkedCount: browsedCount,
    candidatesChecked: candidates.length,
    conflicts,
  };
}

export async function promoteDraft(store, {
  draftPath,
  draftVersion,
  targetPath,
  text,
  supersedes,
  trustTier,
  mode = 'preview',
  acknowledgeConflicts = false,
  keepDraft = false,
  archiveSuperseded = false,
  getDecisions,
  signal,
} = {}) {
  checkSignal(signal);
  if (typeof draftPath !== 'string' || !draftPath.trim()) throw fail(400, 'draft_path 不能为空');
  const cleanDraftPath = draftPath.trim();
  store.parts(cleanDraftPath);
  if (!isInboxPath(cleanDraftPath)) {
    throw fail(400, '只能晋升 inbox/ 目录下的草稿笔记');
  }
  if (typeof draftVersion !== 'string' || !HASH_RE.test(draftVersion)) {
    throw fail(400, 'draft_version 需为读取草稿时返回的 64 位 SHA-256 版本号');
  }
  const cleanTargetPath = validateTargetPath(store, targetPath, '目标正式路径 target_path');
  if (mode !== 'preview' && mode !== 'apply') {
    throw fail(400, 'mode 仅支持 preview 或 apply');
  }
  const cleanSupersedes = cleanStringList(supersedes, { maxItems: 20, maxLen: 256, label: 'supersedes' });
  for (const sup of cleanSupersedes) {
    store.parts(sup);
    if (sup === cleanTargetPath || sup === cleanDraftPath) {
      throw fail(400, 'supersedes 不能指向草稿自身或目标路径');
    }
  }
  const explicitTrustTier = trustTier !== undefined && trustTier !== null && trustTier !== ''
    ? normalizeTrustTier(trustTier, { strict: true })
    : null;

  const draft = await store.read(cleanDraftPath);
  if (draft.version !== draftVersion) {
    throw fail(409, '草稿已变化，请重新读取后再预览或晋升');
  }

  const supersededNotes = [];
  const missingSupersedes = [];
  for (const sup of cleanSupersedes) {
    checkSignal(signal);
    try {
      const loaded = await store.read(sup);
      supersededNotes.push({ path: sup, version: loaded.version, text: loaded.text });
    } catch (error) {
      if (error?.status === 404) {
        missingSupersedes.push(sup);
        continue;
      }
      throw error;
    }
  }

  let targetExists = false;
  try {
    await store.read(cleanTargetPath);
    targetExists = true;
  } catch (error) {
    if (error?.status !== 404) throw error;
  }

  const baseText = typeof text === 'string' && text.length > 0 ? text : draft.text;
  const parsed = parseFrontmatter(baseText);
  const nextMeta = { ...parsed.data };
  delete nextMeta.target_hint;
  nextMeta.status = 'canonical';
  nextMeta.promoted_from = cleanDraftPath;
  nextMeta.promoted_at = formatDateYMD();
  if (explicitTrustTier) {
    nextMeta.trust_tier = explicitTrustTier;
  } else if (nextMeta.trust_tier !== undefined && nextMeta.trust_tier !== null && nextMeta.trust_tier !== '') {
    nextMeta.trust_tier = normalizeTrustTier(nextMeta.trust_tier, { strict: true });
  }
  if (cleanSupersedes.length > 0) {
    nextMeta.supersedes = cleanSupersedes;
  }
  const resolvedTrustTier = normalizeTrustTier(nextMeta.trust_tier, { filePath: cleanTargetPath, strict: false });
  const proposedText = formatFrontmatter(nextMeta, parsed.body);
  const proposedTitle = deriveTitle('', nextMeta, parsed.body, cleanTargetPath);
  const proposedDomain = typeof nextMeta.domain === 'string' ? nextMeta.domain.trim() : '';
  const proposedTags = Array.isArray(nextMeta.tags) ? nextMeta.tags.filter(t => typeof t === 'string') : [];

  const radar = await checkCognitiveConflicts(store, {
    title: proposedTitle,
    text: proposedText,
    domain: proposedDomain,
    tags: proposedTags,
    excludePath: cleanDraftPath,
    getDecisions,
    signal,
  });

  const supersededSet = new Set(cleanSupersedes);
  const annotatedConflicts = radar.conflicts.map(item => (
    supersededSet.has(item.path) ? { ...item, coveredBySupersedes: true } : item
  ));
  const annotatedRadar = { ...radar, conflicts: annotatedConflicts };
  const hasUnacknowledgedHighRiskConflicts = annotatedConflicts.some(
    item => item.severity === 'high' && !item.coveredBySupersedes,
  );

  if (mode === 'preview') {
    return {
      mode: 'preview',
      applied: false,
      canApply: !targetExists && missingSupersedes.length === 0 && (!hasUnacknowledgedHighRiskConflicts || acknowledgeConflicts === true),
      targetExists,
      missingSupersedes,
      draftPath: cleanDraftPath,
      draftVersion,
      targetPath: cleanTargetPath,
      trustTier: resolvedTrustTier,
      proposedText,
      radar: annotatedRadar,
    };
  }

  if (targetExists) {
    throw fail(409, '目标路径已存在，未覆盖已有正式笔记');
  }
  if (missingSupersedes.length > 0) {
    throw fail(400, `supersedes 包含不存在的笔记路径：${missingSupersedes.join(', ')}`);
  }
  if (hasUnacknowledgedHighRiskConflicts && acknowledgeConflicts !== true) {
    return {
      mode: 'apply',
      applied: false,
      blockedByConflicts: true,
      draftPath: cleanDraftPath,
      draftVersion,
      targetPath: cleanTargetPath,
      trustTier: resolvedTrustTier,
      radar: annotatedRadar,
      message: '检测到高风险认知冲突或演进替代，请核对冲突后再传入 acknowledge_conflicts: true 确认晋升（可同时指定 supersedes）。',
    };
  }

  const saved = await store.save({
    path: cleanTargetPath,
    text: proposedText,
    expected: null,
    signal,
  });

  const archivedSuperseded = [];
  const archiveSupersededErrors = [];
  if (archiveSuperseded === true && supersededNotes.length > 0) {
    const archivedAt = formatDateYMD();
    for (const sup of supersededNotes) {
      checkSignal(signal);
      try {
        const supParsed = parseFrontmatter(sup.text);
        const supMeta = {
          ...supParsed.data,
          status: 'archived',
          superseded_by: cleanTargetPath,
          archived_at: archivedAt,
        };
        const updated = await store.save({
          path: sup.path,
          text: formatFrontmatter(supMeta, supParsed.body),
          expected: sup.version,
          signal,
        });
        archivedSuperseded.push({ path: updated.path, version: updated.version, status: 'archived' });
      } catch (error) {
        if (signal?.aborted) throw fail(409, '操作已取消');
        archiveSupersededErrors.push({ path: sup.path, error: error?.message || '归档失败' });
      }
    }
  }

  let trashed = null;
  if (!keepDraft) {
    try {
      trashed = await store.softTrash({
        path: cleanDraftPath,
        expected: draftVersion,
        signal,
      });
    } catch (error) {
      throw Object.assign(
        fail(error?.status ?? 503, `正式笔记已创建（${saved.path}），但归档源草稿未完成，请先核对两个路径，不要盲目重试`),
        { committed: true, path: saved.path, version: saved.version, draftPath: cleanDraftPath },
      );
    }
  }

  return {
    mode: 'apply',
    applied: true,
    path: saved.path,
    version: saved.version,
    trustTier: resolvedTrustTier,
    draftPath: cleanDraftPath,
    draftArchived: !keepDraft,
    trashPath: trashed?.trashPath ?? null,
    archivedSuperseded,
    ...(archiveSupersededErrors.length > 0 ? { archiveSupersededErrors } : {}),
    radar: annotatedRadar,
  };
}
