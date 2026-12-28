import crypto from 'node:crypto';
import type { DatabaseConnection } from '../db/client';
import { parseGoogleDriveUrl } from '../../lib/googleDriveUrl';
import { extractNumericOrder, normalizeForClassification } from '../../lib/revisionSort';

export type RevisionResourceType = 'cours' | 'td' | 'tp' | 'exam' | 'qcm_bank';
export type RevisionFileFormat = 'pdf' | 'pptx' | 'docx' | 'html' | 'other';
export type RevisionSessionType = 'normale' | 'rattrapage' | null;

export interface ModuleSyncCount {
  moduleId: string;
  moduleCode: string;
  moduleName: string;
  inserted: number;
  skipped: number;
}

export interface RevisionSyncResult {
  insertedTotal: number;
  skippedDuplicates: number;
  skippedUnmatched: number;
  skippedInvalidUrl: number;
  bySource: {
    curriculumResources: { scanned: number; inserted: number };
    documents: { scanned: number; inserted: number };
    driveDiscoveryItems: { scanned: number; inserted: number };
    curriculumStagingResources: { scanned: number; inserted: number };
  };
  byModule: ModuleSyncCount[];
}

export interface ModuleTabCounts {
  cours: number;
  td: number;
  tp: number;
  exam: number;
  qcm_bank: number;
}

export interface MovedResourceEntry {
  id: string;
  moduleCode: string;
  moduleName: string;
  title: string;
  fromType: RevisionResourceType;
  toType: RevisionResourceType;
}

export interface RevisionReclassifyResult {
  totalBefore: number;
  totalAfter: number;
  reclassifiedCount: number;
  updatedMetadataCount: number;
  deduplicatedCount: number;
  movedItemsCount: number;
  movedItems: MovedResourceEntry[];
  byModuleBeforeAfter: Array<{
    moduleId: string;
    moduleCode: string;
    moduleName: string;
    before: ModuleTabCounts;
    after: ModuleTabCounts;
    removedDuplicates: number;
  }>;
}

type ModuleRow = {
  id: string;
  code: string;
  slug: string | null;
  study_year: number;
  title_fr: string;
  official_name: string | null;
  official_code: string | null;
  is_active: number | boolean;
};

type ExistingResourceRow = {
  id: string;
  module_id: string;
  type: RevisionResourceType;
  title: string;
  chapter_order: number;
  exam_year: number | null;
  session_type: RevisionSessionType;
  file_url: string;
  preview_url: string | null;
  download_url: string | null;
  correction_url: string | null;
  file_format: RevisionFileFormat;
  file_size_mb: number | null;
  is_scanned: number;
  summary_md: string | null;
  is_published: number;
  created_at: string;
};

type SourceEvidence = {
  filename?: string | null;
  pathText?: string | null;
  resourceCategory?: string | null;
  resourceKind?: string | null;
  mimeType?: string | null;
  fileSizeBytes?: number | null;
  inspectionStatus?: string | null;
  summaryMd?: string | null;
};

function normalizeTitleKey(raw: string): string {
  return normalizeForClassification(
    String(raw ?? '').replace(/\.(pdf|pptx?|docx?|html?)$/i, '')
  );
}

function extractDriveIdSafe(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    return parseGoogleDriveUrl(rawUrl).driveFileId;
  } catch {
    return null;
  }
}

export function detectRevisionFileFormat(
  filenameOrTitle: string | null | undefined,
  mimeType?: string | null
): RevisionFileFormat {
  const mime = String(mimeType ?? '').toLowerCase();
  const name = String(filenameOrTitle ?? '').toLowerCase();

  if (
    name.endsWith('.pptx') ||
    name.endsWith('.ppt') ||
    mime.includes('presentation') ||
    mime.includes('powerpoint')
  ) {
    return 'pptx';
  }
  if (
    name.endsWith('.docx') ||
    name.endsWith('.doc') ||
    mime.includes('wordprocessingml') ||
    mime.includes('msword') ||
    mime.includes('google-apps.document')
  ) {
    return 'docx';
  }
  if (name.endsWith('.html') || name.endsWith('.htm') || mime.includes('text/html')) {
    return 'html';
  }
  if (name.endsWith('.pdf') || mime === 'application/pdf') {
    return 'pdf';
  }
  return 'pdf';
}

// Strict token matchers operating on accent-stripped, separator-normalized strings
const EXAM_CUE_RE =
  /(?:^|\s)(?:examen|examens|exam|exams|exam[0-9]{1,4}|emd|emds|emd[0-9]{1,2}|rattrapage|rattrapages|rattrap|epreuve|epreuves|sujet|sujets|annale|annales|controle|controles|interro|interros|interrogation|interrogations|partiel|partiels|session|concours|corrige emd|correction emd|corrige examen|correction examen)(?:\s|$)/;

const TP_CUE_RE =
  /(?:^|\s)(?:travaux pratiques|manipulation|manipulations|manip|manips|compte rendu|cr tp|tp(?:0?[1-9]|1[0-9]|20)?)(?:\s|$)/;

const TD_CUE_RE =
  /(?:^|\s)(?:travaux diriges|serie|series|serie(?:0?[1-9]|1[0-9]|20)|feuille d exercices|fiche de td|fiche td|fiche d exercices|exo|exos|exo(?:0?[1-9]|1[0-9]|20)|exercice|exercices|corrige td|correction td|solution td|td(?:0?[1-9]|1[0-9]|20)?)(?:\s|$)/;

const COURS_EXPLICIT_RE =
  /(?:^|\s)(?:cours|cour|chapitre|chapitres|chap|ch(?:0?[1-9]|[1-9][0-9])?|lesson|lessons|lecon|lecons|polycopie|polycop|support de cours|support|diapo|diapos|diaporama|resume|resumes|fiche de revision|glossaire|lexique|annexe pharmacopee)(?:\s|$)/;

function matchTextCue(norm: string): 'exam' | 'tp' | 'td' | null {
  if (!norm) return null;
  if (EXAM_CUE_RE.test(norm)) return 'exam';
  if (TP_CUE_RE.test(norm)) return 'tp';
  if (TD_CUE_RE.test(norm)) return 'td';
  return null;
}

/**
 * Classifies a revision resource with strict priority order:
 *   1. `exam` cues in title/filename
 *   2. `tp` cues in title/filename (boundary-safe: ignores `http`, `type`, `atp`, etc.)
 *   3. `td` cues in title/filename (matches `1-1-TD6-Electrophorese.pdf`, `T.D`, `TD_02`, `serie`, `exo`)
 *   4. Explicit `cours` markers in title/filename (protects lectures inside mixed folders like "Cours & TD")
 *   5. `exam` / `tp` / `td` cues in folder `pathText`
 *   6. Explicit metadata `resourceCategory` (`exam`, `tp`, `td`, `cours`, `syllabus`)
 *   7. `resourceKind === 'exercise'` -> `td`, else `cours`
 */
export function classifyRevisionResourceType(params: {
  title?: string | null;
  filename?: string | null;
  pathText?: string | null;
  resourceCategory?: string | null;
  resourceKind?: string | null;
}): RevisionResourceType {
  const titleNorm = normalizeForClassification(
    [params.title, params.filename].filter(Boolean).join(' ')
  );

  // 1-3. Title & filename cues ALWAYS override generic source categories
  const titleMatch = matchTextCue(titleNorm);
  if (titleMatch) return titleMatch;

  // 4. Explicit lecture marker in title prevents misclassifying a lecture placed inside a mixed folder
  if (COURS_EXPLICIT_RE.test(titleNorm)) {
    return 'cours';
  }

  // 5. Folder path cues (excluding filename already inspected)
  const pathNorm = normalizeForClassification(params.pathText);
  const pathMatch = matchTextCue(pathNorm);
  if (pathMatch) return pathMatch;

  // 6. Metadata category fallback
  const category = String(params.resourceCategory ?? '').toLowerCase().trim();
  if (category === 'exam') return 'exam';
  if (category === 'tp') return 'tp';
  if (category === 'td') return 'td';
  if (category === 'cours' || category === 'syllabus') return 'cours';

  // 7. Generic resourceKind fallback
  if (String(params.resourceKind ?? '').toLowerCase() === 'exercise') {
    return 'td';
  }
  return 'cours';
}

export function detectExamMeta(
  type: RevisionResourceType,
  text: string
): { examYear: number | null; sessionType: RevisionSessionType } {
  if (type !== 'exam') return { examYear: null, sessionType: null };
  const norm = normalizeForClassification(text);
  const yearMatch = norm.match(/\b(20[1-3][0-9])\b/);
  const examYear = yearMatch ? Number(yearMatch[1]) : null;
  let sessionType: RevisionSessionType = null;
  if (/\b(?:rattrapage|rattrapages|rattrap)\b/.test(norm)) {
    sessionType = 'rattrapage';
  } else if (/\b(?:normale|emd|emds|emd[0-9]{1,2})\b/.test(norm)) {
    sessionType = 'normale';
  }
  return { examYear, sessionType };
}

function buildDriveViewUrl(
  driveFileId: string | null | undefined,
  webViewLink: string | null | undefined
): string | null {
  const link = String(webViewLink ?? '').trim();
  if (link) {
    try {
      return parseGoogleDriveUrl(link).viewUrl;
    } catch {
      // Fall back to driveFileId below if valid
    }
  }
  const fileId = String(driveFileId ?? '').trim();
  if (fileId && /^[a-zA-Z0-9_-]{10,}$/.test(fileId)) {
    return `https://drive.google.com/file/d/${fileId}/view`;
  }
  return null;
}

async function tableExists(conn: DatabaseConnection, tableName: string): Promise<boolean> {
  const row = await conn.queryGet<{ name?: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`,
    [tableName]
  );
  return Boolean(row?.name);
}

function buildModuleMatcher(allModules: ModuleRow[]) {
  const byId = new Map<string, ModuleRow>();
  const byNormName = new Map<string, ModuleRow[]>();
  const byNormCode = new Map<string, ModuleRow>();

  for (const mod of allModules) {
    byId.set(mod.id, mod);
    const codes = [mod.code, mod.official_code, mod.slug].filter(Boolean) as string[];
    for (const c of codes) {
      const nc = normalizeForClassification(c);
      if (nc) byNormCode.set(nc, mod);
    }
    const names = [mod.title_fr, mod.official_name].filter(Boolean) as string[];
    for (const n of names) {
      const nn = normalizeForClassification(n);
      if (!nn) continue;
      const list = byNormName.get(nn) ?? [];
      if (!list.some((m) => m.id === mod.id)) {
        list.push(mod);
        byNormName.set(nn, list);
      }
    }
  }

  return function matchModule(hints: {
    moduleId?: string | null;
    code?: string | null;
    label?: string | null;
    studyYear?: number | null;
  }): ModuleRow | null {
    if (hints.moduleId && byId.has(hints.moduleId)) {
      return byId.get(hints.moduleId)!;
    }

    if (hints.code) {
      const nc = normalizeForClassification(hints.code);
      if (nc && byNormCode.has(nc)) {
        return byNormCode.get(nc)!;
      }
    }

    const normLabel = normalizeForClassification(hints.label);
    if (!normLabel) return null;

    const exact = byNormName.get(normLabel);
    if (exact && exact.length > 0) {
      if (hints.studyYear) {
        const yearMatch = exact.find((m) => m.study_year === hints.studyYear);
        if (yearMatch) return yearMatch;
      }
      if (exact.length === 1) return exact[0];
      return exact.find((m) => Boolean(m.is_active)) ?? exact[0];
    }

    const candidates = allModules.filter((mod) => {
      if (hints.studyYear && mod.study_year !== hints.studyYear) return false;
      const modNorm = normalizeForClassification(mod.title_fr);
      if (modNorm.length < 5) return false;
      return normLabel === modNorm || normLabel.includes(modNorm) || modNorm.includes(normLabel);
    });
    if (candidates.length === 1) return candidates[0];

    return null;
  };
}

function emptyTabCounts(): ModuleTabCounts {
  return { cours: 0, td: 0, tp: 0, exam: 0, qcm_bank: 0 };
}

/**
 * Idempotently syncs existing organized resources from legacy/existing Pharma-Helper tables
 * (`curriculum_resources`, `documents`, `drive_discovery_items`, `curriculum_staging_resources`)
 * into `revision_resources` without modifying or deleting any existing table or row.
 */
export async function syncExistingContentToRevisionHub(
  conn: DatabaseConnection,
  opts?: { ensureSchema?: () => Promise<void> }
): Promise<RevisionSyncResult> {
  if (opts?.ensureSchema) {
    await opts.ensureSchema();
  }

  const allModules = await conn.queryAll<ModuleRow>(
    `SELECT id, code, slug, study_year, title_fr, official_name, official_code, is_active
     FROM modules
     ORDER BY study_year ASC, sort_order ASC, id ASC`
  );
  const matchModule = buildModuleMatcher(allModules);
  const moduleById = new Map(allModules.map((m) => [m.id, m]));

  const existingRows = await conn.queryAll<{ module_id: string; title: string; file_url: string }>(
    `SELECT module_id, title, file_url FROM revision_resources`
  );

  const seenUrls = new Set<string>();
  const seenDriveIds = new Set<string>();
  const seenTitles = new Set<string>();

  for (const row of existingRows) {
    seenUrls.add(`${row.module_id}|${row.file_url.trim().toLowerCase()}`);
    const did = extractDriveIdSafe(row.file_url);
    if (did) seenDriveIds.add(`${row.module_id}|${did}`);
    seenTitles.add(`${row.module_id}|${normalizeTitleKey(row.title)}`);
  }

  const moduleCounts = new Map<string, ModuleSyncCount>();
  const bumpModuleCount = (mod: ModuleRow, field: 'inserted' | 'skipped') => {
    let entry = moduleCounts.get(mod.id);
    if (!entry) {
      entry = {
        moduleId: mod.id,
        moduleCode: mod.code,
        moduleName: mod.title_fr,
        inserted: 0,
        skipped: 0,
      };
      moduleCounts.set(mod.id, entry);
    }
    entry[field] += 1;
  };

  const result: RevisionSyncResult = {
    insertedTotal: 0,
    skippedDuplicates: 0,
    skippedUnmatched: 0,
    skippedInvalidUrl: 0,
    bySource: {
      curriculumResources: { scanned: 0, inserted: 0 },
      documents: { scanned: 0, inserted: 0 },
      driveDiscoveryItems: { scanned: 0, inserted: 0 },
      curriculumStagingResources: { scanned: 0, inserted: 0 },
    },
    byModule: [],
  };

  const nowIso = new Date().toISOString();

  async function tryInsertCandidate(
    sourceKey: keyof RevisionSyncResult['bySource'],
    mod: ModuleRow | null,
    candidate: {
      title: string;
      type: RevisionResourceType;
      rawUrl: string | null;
      driveFileId?: string | null;
      chapterOrder?: number;
      fileFormat: RevisionFileFormat;
      fileSizeMb?: number | null;
      isScanned?: boolean;
      summaryMd?: string | null;
      examText?: string;
    }
  ) {
    result.bySource[sourceKey].scanned += 1;
    if (!mod) {
      result.skippedUnmatched += 1;
      return;
    }

    const title = candidate.title.trim();
    if (!title) {
      result.skippedInvalidUrl += 1;
      return;
    }

    const candidateUrl = buildDriveViewUrl(candidate.driveFileId, candidate.rawUrl);
    if (!candidateUrl) {
      result.skippedInvalidUrl += 1;
      return;
    }

    let parsedUrl: ReturnType<typeof parseGoogleDriveUrl>;
    try {
      parsedUrl = parseGoogleDriveUrl(candidateUrl);
    } catch {
      result.skippedInvalidUrl += 1;
      return;
    }

    const urlKey = `${mod.id}|${parsedUrl.viewUrl.trim().toLowerCase()}`;
    const driveIdKey = parsedUrl.driveFileId ? `${mod.id}|${parsedUrl.driveFileId}` : null;
    const titleKey = `${mod.id}|${normalizeTitleKey(title)}`;

    if (
      seenUrls.has(urlKey) ||
      (driveIdKey !== null && seenDriveIds.has(driveIdKey)) ||
      seenTitles.has(titleKey)
    ) {
      result.skippedDuplicates += 1;
      bumpModuleCount(mod, 'skipped');
      return;
    }

    const { examYear, sessionType } = detectExamMeta(candidate.type, candidate.examText ?? title);
    const extractedNum = extractNumericOrder(candidate.examText ?? title, candidate.type).groupNum;
    const chapterOrder =
      extractedNum !== null ? extractedNum : Math.max(0, Math.floor(candidate.chapterOrder ?? 0));

    const id = `rr-${crypto.randomUUID()}`;
    await conn.execute(
      `INSERT INTO "revision_resources" (
        "id", "module_id", "type", "title", "chapter_order",
        "exam_year", "session_type",
        "file_url", "preview_url", "download_url", "correction_url",
        "file_format", "file_size_mb", "is_scanned", "is_external_shared",
        "summary_md", "is_published", "created_at", "updated_at"
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 0, ?, 1, ?, ?)`,
      [
        id,
        mod.id,
        candidate.type,
        title,
        chapterOrder,
        examYear,
        sessionType,
        parsedUrl.viewUrl,
        parsedUrl.previewUrl,
        parsedUrl.downloadUrl,
        candidate.fileFormat,
        candidate.fileSizeMb ?? null,
        candidate.isScanned ? 1 : 0,
        candidate.summaryMd?.trim() ? candidate.summaryMd.trim() : null,
        nowIso,
        nowIso,
      ]
    );

    seenUrls.add(urlKey);
    if (driveIdKey) seenDriveIds.add(driveIdKey);
    seenTitles.add(titleKey);

    result.insertedTotal += 1;
    result.bySource[sourceKey].inserted += 1;
    bumpModuleCount(mod, 'inserted');
  }

  // 1. curriculum_resources
  if (await tableExists(conn, 'curriculum_resources')) {
    const rows = await conn.queryAll<{
      module_id: string;
      resource_kind: string;
      title: string;
      drive_file_id: string;
      original_filename: string;
      web_view_link: string | null;
      curation_note: string | null;
      sort_order: number;
      is_active: number | boolean;
    }>(
      `SELECT module_id, resource_kind, title, drive_file_id, original_filename,
              web_view_link, curation_note, sort_order, is_active
       FROM curriculum_resources
       WHERE is_active = 1
       ORDER BY module_id ASC, resource_kind ASC, sort_order ASC`
    );
    for (const row of rows) {
      const mod = moduleById.get(row.module_id) ?? null;
      const type = classifyRevisionResourceType({
        title: row.title,
        filename: row.original_filename,
        resourceKind: row.resource_kind,
      });
      await tryInsertCandidate('curriculumResources', mod, {
        title: row.title || row.original_filename,
        type,
        rawUrl: row.web_view_link,
        driveFileId: row.drive_file_id,
        chapterOrder: Number(row.sort_order ?? 0),
        fileFormat: detectRevisionFileFormat(row.original_filename || row.title),
        summaryMd: row.curation_note || null,
        examText: `${row.title} ${row.original_filename}`,
      });
    }
  }

  // 2. documents
  if (await tableExists(conn, 'documents')) {
    const rows = await conn.queryAll<{
      module_id: string | null;
      title: string;
      source_url: string | null;
      status: string;
    }>(
      `SELECT module_id, title, source_url, status
       FROM documents
       WHERE module_id IS NOT NULL
         AND source_url IS NOT NULL
         AND trim(source_url) != ''
         AND status != 'archived'`
    );
    for (const row of rows) {
      const mod = row.module_id ? (moduleById.get(row.module_id) ?? null) : null;
      const type = classifyRevisionResourceType({ title: row.title });
      await tryInsertCandidate('documents', mod, {
        title: row.title,
        type,
        rawUrl: row.source_url,
        fileFormat: detectRevisionFileFormat(row.title),
        examText: row.title,
      });
    }
  }

  // 3. drive_discovery_items
  if (await tableExists(conn, 'drive_discovery_items')) {
    const hasScans = await tableExists(conn, 'drive_discovery_scans');
    const rows = await conn.queryAll<{
      drive_file_id: string;
      name: string;
      mime_type: string;
      path_text: string;
      module_label: string | null;
      resource_category: string;
      file_size_bytes: number | null;
      web_view_link: string | null;
      inspection_status: string;
      extracted_summary: string | null;
      scan_study_year: number | null;
    }>(
      hasScans
        ? `SELECT i.drive_file_id, i.name, i.mime_type, i.path_text, i.module_label,
                  i.resource_category, i.file_size_bytes, i.web_view_link,
                  i.inspection_status, i.extracted_summary,
                  s.study_year AS scan_study_year
           FROM drive_discovery_items i
           LEFT JOIN drive_discovery_scans s ON s.id = i.scan_id
           WHERE i.item_kind = 'file'
             AND i.inspection_status NOT IN ('skipped_folder')
           ORDER BY i.module_label ASC, i.path_text ASC, i.name ASC`
        : `SELECT drive_file_id, name, mime_type, path_text, module_label,
                  resource_category, file_size_bytes, web_view_link,
                  inspection_status, extracted_summary,
                  NULL AS scan_study_year
           FROM drive_discovery_items
           WHERE item_kind = 'file'
             AND inspection_status NOT IN ('skipped_folder')
           ORDER BY module_label ASC, path_text ASC, name ASC`
    );
    for (const row of rows) {
      const mod = matchModule({
        label: row.module_label,
        studyYear: row.scan_study_year,
      });
      const type = classifyRevisionResourceType({
        title: row.name,
        filename: row.name,
        pathText: row.path_text,
        resourceCategory: row.resource_category,
      });
      const sizeMb =
        typeof row.file_size_bytes === 'number' && row.file_size_bytes > 0
          ? Math.round((row.file_size_bytes / (1024 * 1024)) * 100) / 100
          : null;
      await tryInsertCandidate('driveDiscoveryItems', mod, {
        title: row.name.replace(/\.(pdf|pptx?|docx?|html?)$/i, '').trim() || row.name,
        type,
        rawUrl: row.web_view_link,
        driveFileId: row.drive_file_id,
        fileFormat: detectRevisionFileFormat(row.name, row.mime_type),
        fileSizeMb: sizeMb,
        isScanned: row.inspection_status === 'scanned_pdf_review',
        summaryMd: row.extracted_summary || null,
        examText: `${row.name} ${row.path_text}`,
      });
    }
  }

  // 4. curriculum_staging_resources
  if (
    (await tableExists(conn, 'curriculum_staging_resources')) &&
    (await tableExists(conn, 'curriculum_staging_modules'))
  ) {
    const rows = await conn.queryAll<{
      resource_kind: string;
      title_fr: string;
      drive_file_id: string;
      filename: string;
      path_text: string;
      web_view_link: string | null;
      inspection_status: string;
      sort_order: number;
      mod_code: string | null;
      mod_title_fr: string | null;
      mod_official_name: string | null;
      mod_study_year: number | null;
    }>(
      `SELECT r.resource_kind, r.title_fr, r.drive_file_id, r.filename, r.path_text,
              r.web_view_link, r.inspection_status, r.sort_order,
              m.proposed_code AS mod_code, m.title_fr AS mod_title_fr,
              m.official_name AS mod_official_name, m.study_year AS mod_study_year
       FROM curriculum_staging_resources r
       INNER JOIN curriculum_staging_modules m ON m.id = r.staging_module_id
       WHERE m.status != 'rejected'
       ORDER BY m.study_year ASC, r.sort_order ASC`
    );
    for (const row of rows) {
      const mod =
        matchModule({ code: row.mod_code, studyYear: row.mod_study_year }) ??
        matchModule({ label: row.mod_official_name, studyYear: row.mod_study_year }) ??
        matchModule({ label: row.mod_title_fr, studyYear: row.mod_study_year });
      const type = classifyRevisionResourceType({
        title: row.title_fr,
        filename: row.filename,
        pathText: row.path_text,
        resourceKind: row.resource_kind,
      });
      await tryInsertCandidate('curriculumStagingResources', mod, {
        title: row.title_fr || row.filename,
        type,
        rawUrl: row.web_view_link,
        driveFileId: row.drive_file_id,
        chapterOrder: Number(row.sort_order ?? 0),
        fileFormat: detectRevisionFileFormat(row.filename || row.title_fr),
        isScanned: row.inspection_status === 'scanned_pdf_review',
        examText: `${row.title_fr} ${row.filename} ${row.path_text}`,
      });
    }
  }

  result.byModule = Array.from(moduleCounts.values()).sort((a, b) =>
    a.moduleCode.localeCompare(b.moduleCode)
  );
  return result;
}

/**
 * Re-evaluates ALL existing `revision_resources` rows against the strict classifier
 * and their original source rows (`drive_discovery_items`, `curriculum_resources`,
 * `curriculum_staging_resources`, `documents`), updates `type` / `chapter_order` /
 * `exam_year` / `session_type` / `file_format` / `file_size_mb` / `is_scanned`,
 * and safely merges duplicate rows inside the same module without touching source tables.
 */
export async function reclassifyAndDeduplicateRevisionHub(
  conn: DatabaseConnection,
  opts?: { ensureSchema?: () => Promise<void> }
): Promise<RevisionReclassifyResult> {
  if (opts?.ensureSchema) {
    await opts.ensureSchema();
  }

  const allModules = await conn.queryAll<ModuleRow>(
    `SELECT id, code, slug, study_year, title_fr, official_name, official_code, is_active
     FROM modules`
  );
  const moduleById = new Map(allModules.map((m) => [m.id, m]));

  // Build evidence lookup maps from original source tables
  const evidenceByDriveId = new Map<string, SourceEvidence>();
  const evidenceByModTitle = new Map<string, SourceEvidence>();

  const registerEvidence = (
    driveId: string | null | undefined,
    moduleId: string | null | undefined,
    titleOrName: string | null | undefined,
    ev: SourceEvidence
  ) => {
    const cleanDid = String(driveId ?? '').trim();
    if (cleanDid) {
      const prev = evidenceByDriveId.get(cleanDid) ?? {};
      evidenceByDriveId.set(cleanDid, {
        filename: prev.filename || ev.filename,
        pathText: prev.pathText || ev.pathText,
        resourceCategory: prev.resourceCategory || ev.resourceCategory,
        resourceKind: prev.resourceKind || ev.resourceKind,
        mimeType: prev.mimeType || ev.mimeType,
        fileSizeBytes: prev.fileSizeBytes ?? ev.fileSizeBytes,
        inspectionStatus: prev.inspectionStatus || ev.inspectionStatus,
        summaryMd: prev.summaryMd || ev.summaryMd,
      });
    }
    if (moduleId && titleOrName) {
      const key = `${moduleId}|${normalizeTitleKey(titleOrName)}`;
      const prev = evidenceByModTitle.get(key) ?? {};
      evidenceByModTitle.set(key, {
        filename: prev.filename || ev.filename,
        pathText: prev.pathText || ev.pathText,
        resourceCategory: prev.resourceCategory || ev.resourceCategory,
        resourceKind: prev.resourceKind || ev.resourceKind,
        mimeType: prev.mimeType || ev.mimeType,
        fileSizeBytes: prev.fileSizeBytes ?? ev.fileSizeBytes,
        inspectionStatus: prev.inspectionStatus || ev.inspectionStatus,
        summaryMd: prev.summaryMd || ev.summaryMd,
      });
    }
  };

  if (await tableExists(conn, 'curriculum_resources')) {
    const rows = await conn.queryAll<{
      module_id: string;
      resource_kind: string;
      title: string;
      drive_file_id: string;
      original_filename: string;
      curation_note: string | null;
    }>(
      `SELECT module_id, resource_kind, title, drive_file_id, original_filename, curation_note
       FROM curriculum_resources`
    );
    for (const r of rows) {
      registerEvidence(r.drive_file_id, r.module_id, r.title, {
        filename: r.original_filename,
        resourceKind: r.resource_kind,
        summaryMd: r.curation_note,
      });
    }
  }

  if (await tableExists(conn, 'drive_discovery_items')) {
    const rows = await conn.queryAll<{
      drive_file_id: string;
      name: string;
      mime_type: string;
      path_text: string;
      resource_category: string;
      file_size_bytes: number | null;
      inspection_status: string;
      extracted_summary: string | null;
    }>(
      `SELECT drive_file_id, name, mime_type, path_text, resource_category,
              file_size_bytes, inspection_status, extracted_summary
       FROM drive_discovery_items
       WHERE item_kind = 'file'`
    );
    for (const r of rows) {
      registerEvidence(r.drive_file_id, null, r.name, {
        filename: r.name,
        pathText: r.path_text,
        resourceCategory: r.resource_category,
        mimeType: r.mime_type,
        fileSizeBytes: r.file_size_bytes,
        inspectionStatus: r.inspection_status,
        summaryMd: r.extracted_summary,
      });
    }
  }

  if (await tableExists(conn, 'curriculum_staging_resources')) {
    const rows = await conn.queryAll<{
      drive_file_id: string;
      title_fr: string;
      filename: string;
      path_text: string;
      resource_kind: string;
      inspection_status: string;
    }>(
      `SELECT drive_file_id, title_fr, filename, path_text, resource_kind, inspection_status
       FROM curriculum_staging_resources`
    );
    for (const r of rows) {
      registerEvidence(r.drive_file_id, null, r.title_fr, {
        filename: r.filename,
        pathText: r.path_text,
        resourceKind: r.resource_kind,
        inspectionStatus: r.inspection_status,
      });
    }
  }

  const allResources = await conn.queryAll<ExistingResourceRow>(
    `SELECT id, module_id, type, title, chapter_order, exam_year, session_type,
            file_url, preview_url, download_url, correction_url,
            file_format, file_size_mb, is_scanned, summary_md, is_published, created_at
     FROM revision_resources
     ORDER BY module_id ASC, created_at ASC, id ASC`
  );

  // Track linked questions and progress counts so we keep the most-used row during dedup
  const linkedQCounts = new Map<string, number>();
  const qRows = await conn.queryAll<{ resource_id: string; cnt: number }>(
    `SELECT resource_id, count(*) AS cnt FROM questions WHERE resource_id IS NOT NULL GROUP BY resource_id`
  );
  for (const r of qRows) linkedQCounts.set(r.resource_id, Number(r.cnt));

  const progressCounts = new Map<string, number>();
  const pRows = await conn.queryAll<{ resource_id: string; cnt: number }>(
    `SELECT resource_id, count(*) AS cnt FROM user_resource_progress GROUP BY resource_id`
  );
  for (const r of pRows) progressCounts.set(r.resource_id, Number(r.cnt));

  const beforeByMod = new Map<string, ModuleTabCounts>();
  const afterByMod = new Map<string, ModuleTabCounts>();
  const removedByMod = new Map<string, number>();

  for (const row of allResources) {
    const b = beforeByMod.get(row.module_id) ?? emptyTabCounts();
    b[row.type] += 1;
    beforeByMod.set(row.module_id, b);
  }

  // Deduplication groups inside each module (Drive file ID first, then normalized title + size)
  const scoreKeeper = (r: ExistingResourceRow): number => {
    let score = 0;
    if (r.correction_url) score += 20;
    if (r.summary_md) score += 10;
    if (r.file_size_mb !== null) score += 5;
    if (r.chapter_order > 0) score += 4;
    if (r.is_published) score += 3;
    if (!/\.(pdf|pptx?|docx?|html?)$/i.test(r.title)) score += 2;
    score += (linkedQCounts.get(r.id) ?? 0) * 50;
    score += (progressCounts.get(r.id) ?? 0) * 15;
    return score;
  };

  const keeperByDriveKey = new Map<string, ExistingResourceRow>();
  const keeperByTitleKey = new Map<string, ExistingResourceRow>();
  const duplicateMergeTargets = new Map<string, string>(); // duplicateId -> keeperId

  const orderedForDedup = [...allResources].sort((a, b) => scoreKeeper(b) - scoreKeeper(a));

  for (const row of orderedForDedup) {
    const did = extractDriveIdSafe(row.file_url);
    const driveKey = did ? `${row.module_id}|${did}` : null;
    const normTitle = normalizeTitleKey(row.title);
    const titleKey = normTitle ? `${row.module_id}|${normTitle}` : null;

    if (driveKey && keeperByDriveKey.has(driveKey)) {
      duplicateMergeTargets.set(row.id, keeperByDriveKey.get(driveKey)!.id);
      continue;
    }
    if (titleKey && keeperByTitleKey.has(titleKey)) {
      const existingKeeper = keeperByTitleKey.get(titleKey)!;
      // Only merge by title when Drive IDs match or at least one is missing or file sizes match
      const existingDid = extractDriveIdSafe(existingKeeper.file_url);
      const sameSize =
        row.file_size_mb !== null &&
        existingKeeper.file_size_mb !== null &&
        Math.abs(row.file_size_mb - existingKeeper.file_size_mb) < 0.05;
      if (!did || !existingDid || did === existingDid || sameSize) {
        duplicateMergeTargets.set(row.id, existingKeeper.id);
        continue;
      }
    }

    if (driveKey) keeperByDriveKey.set(driveKey, row);
    if (titleKey) keeperByTitleKey.set(titleKey, row);
  }

  let deduplicatedCount = 0;
  for (const [dupId, keeperId] of duplicateMergeTargets.entries()) {
    const dupRow = allResources.find((r) => r.id === dupId);
    if (!dupRow) continue;

    // Safely re-point questions & merge progress onto keeper before deleting duplicate
    await conn.execute(`UPDATE questions SET resource_id = ? WHERE resource_id = ?`, [
      keeperId,
      dupId,
    ]);
    await conn.execute(
      `INSERT OR IGNORE INTO user_resource_progress (user_id, resource_id, status, last_opened_at, completed_at)
       SELECT user_id, ?, status, last_opened_at, completed_at
       FROM user_resource_progress
       WHERE resource_id = ?`,
      [keeperId, dupId]
    );
    await conn.execute(`DELETE FROM user_resource_progress WHERE resource_id = ?`, [dupId]);
    await conn.execute(`DELETE FROM revision_resources WHERE id = ?`, [dupId]);

    deduplicatedCount += 1;
    removedByMod.set(dupRow.module_id, (removedByMod.get(dupRow.module_id) ?? 0) + 1);
  }

  // Reclassify remaining rows
  const nowIso = new Date().toISOString();
  const movedItems: MovedResourceEntry[] = [];
  let movedItemsCount = 0;
  let reclassifiedCount = 0;
  let updatedMetadataCount = 0;

  for (const row of allResources) {
    if (duplicateMergeTargets.has(row.id)) continue;

    const mod = moduleById.get(row.module_id);
    const did = extractDriveIdSafe(row.file_url);
    const ev =
      (did ? evidenceByDriveId.get(did) : undefined) ??
      evidenceByModTitle.get(`${row.module_id}|${normalizeTitleKey(row.title)}`) ??
      {};

    // Preserve explicit qcm_bank type if manually created
    const nextType: RevisionResourceType =
      row.type === 'qcm_bank'
        ? 'qcm_bank'
        : classifyRevisionResourceType({
            title: row.title,
            filename: ev.filename,
            pathText: ev.pathText,
            resourceCategory: ev.resourceCategory,
            resourceKind: ev.resourceKind,
          });

    const examText = [row.title, ev.filename, ev.pathText].filter(Boolean).join(' ');
    const { examYear: detectedYear, sessionType: detectedSession } = detectExamMeta(
      nextType,
      examText
    );
    const nextExamYear = nextType === 'exam' ? (detectedYear ?? row.exam_year ?? null) : null;
    const nextSessionType =
      nextType === 'exam' ? (detectedSession ?? row.session_type ?? null) : null;

    const numericOrder = extractNumericOrder(ev.filename || row.title, nextType).groupNum;
    const fallbackNumericOrder = extractNumericOrder(row.title, nextType).groupNum;
    const nextChapterOrder =
      fallbackNumericOrder !== null
        ? fallbackNumericOrder
        : numericOrder !== null
          ? numericOrder
          : row.chapter_order;

    const nextFormat =
      row.file_format === 'other' || !row.file_format
        ? detectRevisionFileFormat(ev.filename || row.title, ev.mimeType)
        : row.file_format;

    const nextSizeMb =
      row.file_size_mb !== null
        ? row.file_size_mb
        : typeof ev.fileSizeBytes === 'number' && ev.fileSizeBytes > 0
          ? Math.round((ev.fileSizeBytes / (1024 * 1024)) * 100) / 100
          : null;

    const nextIsScanned =
      row.is_scanned === 1 || ev.inspectionStatus === 'scanned_pdf_review' ? 1 : 0;

    const typeChanged = nextType !== row.type;
    const metaChanged =
      nextExamYear !== row.exam_year ||
      nextSessionType !== row.session_type ||
      nextChapterOrder !== row.chapter_order ||
      nextFormat !== row.file_format ||
      nextSizeMb !== row.file_size_mb ||
      nextIsScanned !== row.is_scanned;

    if (typeChanged || metaChanged) {
      await conn.execute(
        `UPDATE revision_resources
         SET type = ?, chapter_order = ?, exam_year = ?, session_type = ?,
             file_format = ?, file_size_mb = ?, is_scanned = ?, updated_at = ?
         WHERE id = ?`,
        [
          nextType,
          nextChapterOrder,
          nextExamYear,
          nextSessionType,
          nextFormat,
          nextSizeMb,
          nextIsScanned,
          nowIso,
          row.id,
        ]
      );
      if (typeChanged) {
        reclassifiedCount += 1;
        movedItemsCount += 1;
        if (movedItems.length < 200) {
          movedItems.push({
            id: row.id,
            moduleCode: mod?.code ?? row.module_id,
            moduleName: mod?.title_fr ?? row.module_id,
            title: row.title,
            fromType: row.type,
            toType: nextType,
          });
        }
      } else {
        updatedMetadataCount += 1;
      }
    }

    const a = afterByMod.get(row.module_id) ?? emptyTabCounts();
    a[nextType] += 1;
    afterByMod.set(row.module_id, a);
  }

  const allModIds = new Set([...beforeByMod.keys(), ...afterByMod.keys()]);
  const byModuleBeforeAfter = Array.from(allModIds)
    .map((moduleId) => {
      const mod = moduleById.get(moduleId);
      return {
        moduleId,
        moduleCode: mod?.code ?? moduleId,
        moduleName: mod?.title_fr ?? moduleId,
        before: beforeByMod.get(moduleId) ?? emptyTabCounts(),
        after: afterByMod.get(moduleId) ?? emptyTabCounts(),
        removedDuplicates: removedByMod.get(moduleId) ?? 0,
      };
    })
    .sort((a, b) => a.moduleCode.localeCompare(b.moduleCode));

  return {
    totalBefore: allResources.length,
    totalAfter: allResources.length - deduplicatedCount,
    reclassifiedCount,
    updatedMetadataCount,
    deduplicatedCount,
    movedItemsCount,
    movedItems,
    byModuleBeforeAfter,
  };
}
