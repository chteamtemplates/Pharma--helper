import crypto from 'node:crypto';
import type { DatabaseConnection } from '../db/client';
import { parseGoogleDriveUrl } from '../../lib/googleDriveUrl';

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
  module_id: string;
  title: string;
  file_url: string;
};

function normalizeText(raw: string | null | undefined): string {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTitleKey(raw: string): string {
  return normalizeText(raw);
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

export function classifyRevisionResourceType(params: {
  title?: string | null;
  filename?: string | null;
  pathText?: string | null;
  resourceCategory?: string | null;
  resourceKind?: string | null;
}): RevisionResourceType {
  const category = String(params.resourceCategory ?? '').toLowerCase().trim();
  const combined = normalizeText(
    [params.title, params.filename, params.pathText].filter(Boolean).join(' ')
  );

  // Explicit category wins for clear types
  if (category === 'exam') return 'exam';
  if (category === 'tp') return 'tp';
  if (category === 'td') return 'td';
  if (category === 'cours' || category === 'syllabus') {
    // Still guard against mislabeled exam files
    if (/\b(examen|emd|rattrapage|sujet d examen)\b/.test(combined)) return 'exam';
    return 'cours';
  }

  // Keyword heuristics across title + filename + folder path
  if (
    /\b(exam|examen|examens|emd|rattrapage|concours|epreuve|partiel|interro|annale|annales|session normale|session de rattrapage)\b/.test(
      combined
    )
  ) {
    return 'exam';
  }
  if (/\b(tp|travaux pratiques)\b/.test(combined)) {
    return 'tp';
  }
  if (
    /\b(td|travaux diriges|exo|exos|exercice|exercices|serie d exercices|fiche d exercices|solution td|corrige td)\b/.test(
      combined
    )
  ) {
    return 'td';
  }

  if (String(params.resourceKind ?? '').toLowerCase() === 'exercise') {
    return 'td';
  }
  return 'cours';
}

function detectExamMeta(
  type: RevisionResourceType,
  text: string
): { examYear: number | null; sessionType: RevisionSessionType } {
  if (type !== 'exam') return { examYear: null, sessionType: null };
  const norm = normalizeText(text);
  const yearMatch = norm.match(/\b(20[1-3]\d)\b/);
  const examYear = yearMatch ? Number(yearMatch[1]) : null;
  let sessionType: RevisionSessionType = null;
  if (/\brattrapage\b/.test(norm)) {
    sessionType = 'rattrapage';
  } else if (/\b(normale|emd)\b/.test(norm)) {
    sessionType = 'normale';
  }
  return { examYear, sessionType };
}

function buildDriveViewUrl(driveFileId: string | null | undefined, webViewLink: string | null | undefined): string | null {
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
      const nc = normalizeText(c);
      if (nc) byNormCode.set(nc, mod);
    }
    const names = [mod.title_fr, mod.official_name].filter(Boolean) as string[];
    for (const n of names) {
      const nn = normalizeText(n);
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
      const nc = normalizeText(hints.code);
      if (nc && byNormCode.has(nc)) {
        return byNormCode.get(nc)!;
      }
    }

    const normLabel = normalizeText(hints.label);
    if (!normLabel) return null;

    // 1. Exact normalized title match (preferring same study_year)
    const exact = byNormName.get(normLabel);
    if (exact && exact.length > 0) {
      if (hints.studyYear) {
        const yearMatch = exact.find((m) => m.study_year === hints.studyYear);
        if (yearMatch) return yearMatch;
      }
      if (exact.length === 1) return exact[0];
      return exact.find((m) => Boolean(m.is_active)) ?? exact[0];
    }

    // 2. Clean substring match (e.g. "Biochimie 2eme" -> "Biochimie", "Botanique Pharmaceutique" -> "Botanique")
    const candidates = allModules.filter((mod) => {
      if (hints.studyYear && mod.study_year !== hints.studyYear) return false;
      const modNorm = normalizeText(mod.title_fr);
      if (modNorm.length < 5) return false;
      return normLabel === modNorm || normLabel.includes(modNorm) || modNorm.includes(normLabel);
    });
    if (candidates.length === 1) return candidates[0];

    return null;
  };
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

  const existingRows = await conn.queryAll<ExistingResourceRow>(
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

    const { examYear, sessionType } = detectExamMeta(
      candidate.type,
      candidate.examText ?? title
    );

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
        Math.max(0, Math.floor(candidate.chapterOrder ?? 0)),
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

  // 1. curriculum_resources (highest priority: human-curated Bibliothèque items linked to modules)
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

  // 2. documents (only rows with valid http(s)/Drive source_url linked to a module)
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

  // 3. drive_discovery_items (organized scanned Drive files matched by module_label + scan study_year)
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

  // 4. curriculum_staging_resources (only non-rejected staging modules matching an existing module)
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
