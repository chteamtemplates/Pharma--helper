import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import {
  resolveDb,
  runWriteTransactionOn,
  type AppDatabase,
  type DatabaseConnection,
} from '../db/client';
import {
  auditLog,
  chapters,
  curriculumResources,
  curriculumStagingChapters,
  curriculumStagingDrafts,
  curriculumStagingManifests,
  curriculumStagingModules,
  curriculumStagingResources,
  curriculumStagingReviewItems,
  driveDiscoveryItems,
  driveDiscoveryScans,
  fullBackupRecords,
  modules,
} from '../db/schema';
import type {
  CurriculumDiscoveryInventory,
  DiscoveredFileEvidence,
  DiscoveredModulePromoBreakdown,
  DriveInspectionStatus,
  DriveResourceCategory,
} from '../../lib/driveDiscoveryHelpers';
import {
  auditPhase6ManifestReversibility,
  type ManifestReversibilityAudit,
  type StoredBeforeSnapshotInput,
} from '../../lib/stagingStats';
import type { SemesterStatus } from './curriculum-service';
import {
  buildCuratedYear2StagingPlan,
  type CuratedDemoMappingProposal,
  type CuratedSourceEvidenceEntry,
  type CuratedYear2StagingPlan,
  type CurationAction,
} from './curriculum-curation-y2';
import {
  buildPhase6Year2Curation,
  PHASE6_MANIFEST_KEY,
  PHASE6_MANIFEST_PHASE,
  type Phase6ComputationResult,
  type Phase6DriveItemInput,
  type Phase6ManifestOperation,
  type Phase6ModuleInput,
  type StagingChapterKind,
  type StagingCurationStatus,
  type StagingResourceKind,
} from './curriculum-curation-y2-phase6';
import {
  buildPhase6_2Year2Curation,
  PHASE6_2_MANIFEST_KEY,
  PHASE6_2_MANIFEST_PHASE,
  type Phase6_2ComputationResult,
  type Phase6_2ResourceInput,
  type Phase6_2ReviewItemInput,
  type StagingReviewDecisionStatus,
} from './curriculum-curation-y2-phase6-2';
import {
  buildPhase6_3DosimetrieReview,
  PHASE6_3_MANIFEST_KEY,
  PHASE6_3_MANIFEST_PHASE,
} from './curriculum-curation-y2-phase6-3';
import {
  buildPhase7AnnualSemestersUpdate,
  PHASE7_MANIFEST_KEY,
  PHASE7_MANIFEST_PHASE,
  type Phase7ModuleSemesterSnapshotItem,
} from './curriculum-curation-y2-phase7';

const MANIFEST_PHASE_RANK: Record<string, number> = {
  [PHASE6_MANIFEST_KEY]: 1,
  [PHASE6_2_MANIFEST_KEY]: 2,
  [PHASE6_3_MANIFEST_KEY]: 3,
  [PHASE7_MANIFEST_KEY]: 4,
};

export interface StagingDraftSummaryDto {
  id: string;
  scanId: string | null;
  studyYear: number;
  title: string;
  status: 'draft' | 'in_review' | 'approved' | 'published' | 'rejected' | 'archived';
  isPublished: boolean;
  isActive: boolean;
  publishedAt: string | null;
  questionExtractionStatus: 'deferred' | 'pending' | 'completed';
  sourceReference: string;
  sourceUrl: string | null;
  summary: CuratedYear2StagingPlan['summary'] | Record<string, unknown>;
  modulesCount: number;
  chaptersCount: number;
  activeChaptersCount: number;
  resourcesCount: number;
  reviewItemsCount: number;
  manifestsCount: number;
  phase6Applied: boolean;
  phase6_2Applied: boolean;
  phase6_3Applied: boolean;
  phase7Applied: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StagingChapterDto {
  id: string;
  draftId: string;
  stagingModuleId: string;
  parentStagingChapterId: string | null;
  chapterKind: StagingChapterKind;
  curationStatus: StagingCurationStatus;
  supersededByChapterId: string | null;
  resolutionNote: string;
  qualityFlags: string[];
  slug: string;
  titleFr: string;
  titleAr: string;
  status: 'draft' | 'in_review' | 'approved' | 'rejected';
  isPublished: boolean;
  isActive: boolean;
  sortOrder: number;
  curationAction: CurationAction;
  curationNote: string;
  originalExtractedTitles: string[];
  promoOrigins: string[];
  sourceFileIds: string[];
  sourceFilenames: string[];
  sourceEvidence: CuratedSourceEvidenceEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface StagingResourceDto {
  id: string;
  draftId: string;
  stagingModuleId: string;
  linkedStagingChapterId: string | null;
  resourceKind: StagingResourceKind;
  titleFr: string;
  titleAr: string;
  driveFileId: string;
  filename: string;
  pathText: string;
  promoLabel: string | null;
  webViewLink: string | null;
  inspectionStatus: string;
  curationNote: string;
  sourceEvidence: Record<string, unknown>;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface StagingManifestDto {
  id: string;
  draftId: string;
  manifestKey: string;
  phase: string;
  status: 'applied' | 'reverted';
  actorUserId: string | null;
  summary: Record<string, unknown>;
  operationsCount: number;
  operations: Phase6ManifestOperation[];
  afterSummary: Record<string, unknown>;
  reversibilityAudit: ManifestReversibilityAudit;
  createdAt: string;
  revertedAt: string | null;
  revertedBy: string | null;
}

export interface StagingModuleDto {
  id: string;
  draftId: string;
  normalizedKey: string;
  proposedCode: string;
  officialName: string;
  titleFr: string;
  titleAr: string;
  studyYear: number;
  semester: number | null;
  semesterStatus: SemesterStatus;
  semesterEvidenceNote: string;
  status: 'draft' | 'in_review' | 'approved' | 'rejected';
  isPublished: boolean;
  isActive: boolean;
  sortOrder: number;
  aliases: string[];
  promos: string[];
  promoBreakdown: DiscoveredModulePromoBreakdown[];
  demoMapping: CuratedDemoMappingProposal | null;
  sourceFiles: Array<{
    driveFileId: string;
    name: string;
    pathText: string;
    promoLabel: string | null;
    category: string;
    inspectionStatus: string;
    detectedSemester: 1 | 2 | null;
    webViewLink: string | null;
  }>;
  evidenceSummary: string;
  chapters: StagingChapterDto[];
  resources: StagingResourceDto[];
  activeChaptersCount: number;
  nonActiveChaptersCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface StagingReviewItemDto {
  id: string;
  draftId: string;
  itemKind: 'excluded' | 'uncertain';
  decisionStatus:
    | 'excluded_from_year'
    | 'pending_manual_review'
    | 'resolved_included'
    | 'resolved_excluded';
  driveFileId: string;
  filename: string;
  pathText: string;
  promoLabel: string | null;
  tentativeModuleName: string | null;
  inspectionStatus: string;
  webViewLink: string | null;
  reason: string;
  evidence: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface StagingDraftDetailDto extends StagingDraftSummaryDto {
  modules: StagingModuleDto[];
  resources: StagingResourceDto[];
  reviewItems: StagingReviewItemDto[];
  manifests: StagingManifestDto[];
}

export class CurriculumStagingError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = 'STAGING_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface StoredPhase6BeforeSnapshot {
  draftId: string;
  draftSummaryJson: string;
  capturedAt: string;
  totalChapters?: number;
  existingResourceIds?: string[];
  createdNewChapterIds: string[];
  createdResourceIds: string[];
  chapters: Phase6ComputationResult['beforeSnapshot']['chapters'];
  reviewItems?: Phase6_2ComputationResult['beforeSnapshot']['reviewItems'];
  moduleSemesters?: Phase7ModuleSemesterSnapshotItem[];
}

interface StoredPublishRollbackState {
  publishedAt: string;
  publishedBy: string;
  deactivatedDemoModules: Array<{ id: string; code: string }>;
  promotedModuleIds: string[];
  promotedChapterIds: string[];
  promotedResourceIds: string[];
}

export class CurriculumStagingService {
  private readonly connection: DatabaseConnection | AppDatabase;
  private readonly db: AppDatabase;

  constructor(connection: DatabaseConnection | AppDatabase) {
    this.connection = connection;
    this.db = resolveDb(connection);
  }

  async listDrafts(): Promise<StagingDraftSummaryDto[]> {
    const drafts = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .orderBy(desc(curriculumStagingDrafts.createdAt))
      .all();

    const allModules = await this.db.select().from(curriculumStagingModules).all();
    const allChapters = await this.db.select().from(curriculumStagingChapters).all();
    const allResources = await this.db.select().from(curriculumStagingResources).all();
    const allReviewItems = await this.db.select().from(curriculumStagingReviewItems).all();
    const allManifests = await this.db.select().from(curriculumStagingManifests).all();

    const modCountMap = new Map<string, number>();
    for (const m of allModules) {
      modCountMap.set(m.draftId, (modCountMap.get(m.draftId) ?? 0) + 1);
    }
    const chapCountMap = new Map<string, number>();
    const activeChapCountMap = new Map<string, number>();
    for (const c of allChapters) {
      chapCountMap.set(c.draftId, (chapCountMap.get(c.draftId) ?? 0) + 1);
      if ((c.curationStatus ?? 'active') === 'active') {
        activeChapCountMap.set(c.draftId, (activeChapCountMap.get(c.draftId) ?? 0) + 1);
      }
    }
    const resCountMap = new Map<string, number>();
    for (const r of allResources) {
      resCountMap.set(r.draftId, (resCountMap.get(r.draftId) ?? 0) + 1);
    }
    const revCountMap = new Map<string, number>();
    for (const r of allReviewItems) {
      revCountMap.set(r.draftId, (revCountMap.get(r.draftId) ?? 0) + 1);
    }
    const manCountMap = new Map<string, number>();
    const phase6AppliedMap = new Map<string, boolean>();
    const phase6_2AppliedMap = new Map<string, boolean>();
    const phase6_3AppliedMap = new Map<string, boolean>();
    const phase7AppliedMap = new Map<string, boolean>();
    for (const man of allManifests) {
      manCountMap.set(man.draftId, (manCountMap.get(man.draftId) ?? 0) + 1);
      if (man.manifestKey === PHASE6_MANIFEST_KEY && man.status === 'applied') {
        phase6AppliedMap.set(man.draftId, true);
      }
      if (man.manifestKey === PHASE6_2_MANIFEST_KEY && man.status === 'applied') {
        phase6_2AppliedMap.set(man.draftId, true);
      }
      if (man.manifestKey === PHASE6_3_MANIFEST_KEY && man.status === 'applied') {
        phase6_3AppliedMap.set(man.draftId, true);
      }
      if (man.manifestKey === PHASE7_MANIFEST_KEY && man.status === 'applied') {
        phase7AppliedMap.set(man.draftId, true);
      }
    }

    return drafts.map((d) => ({
      id: d.id,
      scanId: d.scanId ?? null,
      studyYear: d.studyYear,
      title: d.title,
      status: Boolean(d.isPublished) ? 'published' : d.status,
      isPublished: Boolean(d.isPublished),
      isActive: Boolean(d.isActive),
      publishedAt: d.publishedAt ?? null,
      questionExtractionStatus: d.questionExtractionStatus,
      sourceReference: d.sourceReference,
      sourceUrl: d.sourceUrl ?? null,
      summary: safeJsonParse(d.summaryJson, {}),
      modulesCount: modCountMap.get(d.id) ?? 0,
      chaptersCount: chapCountMap.get(d.id) ?? 0,
      activeChaptersCount: activeChapCountMap.get(d.id) ?? 0,
      resourcesCount: resCountMap.get(d.id) ?? 0,
      reviewItemsCount: revCountMap.get(d.id) ?? 0,
      manifestsCount: manCountMap.get(d.id) ?? 0,
      phase6Applied: phase6AppliedMap.get(d.id) ?? false,
      phase6_2Applied: phase6_2AppliedMap.get(d.id) ?? false,
      phase6_3Applied: phase6_3AppliedMap.get(d.id) ?? false,
      phase7Applied: phase7AppliedMap.get(d.id) ?? false,
      createdBy: d.createdBy ?? null,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    }));
  }

  async getDraftDetail(draftId: string): Promise<StagingDraftDetailDto> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, draftId))
      .get();

    if (!draft) {
      throw new CurriculumStagingError('Staging draft not found', 404, 'DRAFT_NOT_FOUND');
    }

    const modRows = await this.db
      .select()
      .from(curriculumStagingModules)
      .where(eq(curriculumStagingModules.draftId, draftId))
      .orderBy(asc(curriculumStagingModules.sortOrder))
      .all();

    const chapRows = await this.db
      .select()
      .from(curriculumStagingChapters)
      .where(eq(curriculumStagingChapters.draftId, draftId))
      .orderBy(asc(curriculumStagingChapters.sortOrder))
      .all();

    const resRows = await this.db
      .select()
      .from(curriculumStagingResources)
      .where(eq(curriculumStagingResources.draftId, draftId))
      .orderBy(asc(curriculumStagingResources.resourceKind), asc(curriculumStagingResources.sortOrder))
      .all();

    const reviewRows = await this.db
      .select()
      .from(curriculumStagingReviewItems)
      .where(eq(curriculumStagingReviewItems.draftId, draftId))
      .orderBy(asc(curriculumStagingReviewItems.itemKind), asc(curriculumStagingReviewItems.filename))
      .all();

    const manifestRows = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(eq(curriculumStagingManifests.draftId, draftId))
      .orderBy(desc(curriculumStagingManifests.createdAt))
      .all();

    const chaptersByMod = new Map<string, StagingChapterDto[]>();
    let activeChaptersTotal = 0;
    for (const c of chapRows) {
      const curationStatus = (c.curationStatus ?? 'active') as StagingCurationStatus;
      if (curationStatus === 'active') activeChaptersTotal += 1;
      const list = chaptersByMod.get(c.stagingModuleId) ?? [];
      list.push({
        id: c.id,
        draftId: c.draftId,
        stagingModuleId: c.stagingModuleId,
        parentStagingChapterId: c.parentStagingChapterId ?? null,
        chapterKind: (c.chapterKind ?? 'lecture') as StagingChapterKind,
        curationStatus,
        supersededByChapterId: c.supersededByChapterId ?? null,
        resolutionNote: c.resolutionNote ?? '',
        qualityFlags: safeJsonParse<string[]>(c.qualityFlagsJson, []),
        slug: c.slug,
        titleFr: c.titleFr,
        titleAr: c.titleAr,
        status: c.status,
        isPublished: Boolean(c.isPublished),
        isActive: Boolean(c.isActive),
        sortOrder: c.sortOrder,
        curationAction: c.curationAction,
        curationNote: c.curationNote,
        originalExtractedTitles: safeJsonParse<string[]>(c.originalExtractedTitlesJson, []),
        promoOrigins: safeJsonParse<string[]>(c.promoOriginsJson, []),
        sourceFileIds: safeJsonParse<string[]>(c.sourceFileIdsJson, []),
        sourceFilenames: safeJsonParse<string[]>(c.sourceFilenamesJson, []),
        sourceEvidence: safeJsonParse<CuratedSourceEvidenceEntry[]>(c.sourceEvidenceJson, []),
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      });
      chaptersByMod.set(c.stagingModuleId, list);
    }

    const resourcesDto: StagingResourceDto[] = resRows.map((r) => ({
      id: r.id,
      draftId: r.draftId,
      stagingModuleId: r.stagingModuleId,
      linkedStagingChapterId: r.linkedStagingChapterId ?? null,
      resourceKind: r.resourceKind as StagingResourceKind,
      titleFr: r.titleFr,
      titleAr: r.titleAr,
      driveFileId: r.driveFileId,
      filename: r.filename,
      pathText: r.pathText,
      promoLabel: r.promoLabel ?? null,
      webViewLink: r.webViewLink ?? null,
      inspectionStatus: r.inspectionStatus,
      curationNote: r.curationNote,
      sourceEvidence: safeJsonParse<Record<string, unknown>>(r.sourceEvidenceJson, {}),
      sortOrder: r.sortOrder,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));

    const resourcesByMod = new Map<string, StagingResourceDto[]>();
    for (const r of resourcesDto) {
      const list = resourcesByMod.get(r.stagingModuleId) ?? [];
      list.push(r);
      resourcesByMod.set(r.stagingModuleId, list);
    }

    const modulesDto: StagingModuleDto[] = modRows.map((m) => {
      const chaps = chaptersByMod.get(m.id) ?? [];
      const activeCount = chaps.filter((c) => c.curationStatus === 'active').length;
      return {
        id: m.id,
        draftId: m.draftId,
        normalizedKey: m.normalizedKey,
        proposedCode: m.proposedCode,
        officialName: m.officialName,
        titleFr: m.titleFr,
        titleAr: m.titleAr,
        studyYear: m.studyYear,
        semester: m.semester ?? null,
        semesterStatus: m.semesterStatus,
        semesterEvidenceNote: m.semesterEvidenceNote,
        status: m.status,
        isPublished: Boolean(m.isPublished),
        isActive: Boolean(m.isActive),
        sortOrder: m.sortOrder,
        aliases: safeJsonParse<string[]>(m.aliasesJson, []),
        promos: safeJsonParse<string[]>(m.promosJson, []),
        promoBreakdown: safeJsonParse<DiscoveredModulePromoBreakdown[]>(m.promoBreakdownJson, []),
        demoMapping: m.demoMappingJson
          ? safeJsonParse<CuratedDemoMappingProposal | null>(m.demoMappingJson, null)
          : null,
        sourceFiles: safeJsonParse(m.sourceFilesJson, []),
        evidenceSummary: m.evidenceSummary,
        chapters: chaps,
        resources: resourcesByMod.get(m.id) ?? [],
        activeChaptersCount: activeCount,
        nonActiveChaptersCount: chaps.length - activeCount,
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
      };
    });

    const reviewDto: StagingReviewItemDto[] = reviewRows.map((r) => ({
      id: r.id,
      draftId: r.draftId,
      itemKind: r.itemKind,
      decisionStatus: r.decisionStatus,
      driveFileId: r.driveFileId,
      filename: r.filename,
      pathText: r.pathText,
      promoLabel: r.promoLabel ?? null,
      tentativeModuleName: r.tentativeModuleName ?? null,
      inspectionStatus: r.inspectionStatus,
      webViewLink: r.webViewLink ?? null,
      reason: r.reason,
      evidence: safeJsonParse<Record<string, unknown>>(r.evidenceJson, {}),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));

    const currentChapterIds = new Set(chapRows.map((c) => c.id));
    const currentResourceIds = new Set(resRows.map((r) => r.id));

    // Order manifests chronologically ascending to compute later-created IDs per manifest
    const chronological = [...manifestRows].sort(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) ||
        (MANIFEST_PHASE_RANK[a.manifestKey] ?? 99) - (MANIFEST_PHASE_RANK[b.manifestKey] ?? 99)
    );
    const parsedSnapshotsById = new Map<string, StoredBeforeSnapshotInput | null>();
    const laterChaptersByManifestId = new Map<string, Set<string>>();
    const laterResourcesByManifestId = new Map<string, Set<string>>();
    for (let i = 0; i < chronological.length; i += 1) {
      const m = chronological[i]!;
      parsedSnapshotsById.set(
        m.id,
        safeJsonParse<StoredBeforeSnapshotInput | null>(m.beforeSnapshotJson, null)
      );
    }
    for (let i = 0; i < chronological.length; i += 1) {
      const m = chronological[i]!;
      const laterChaps = new Set<string>();
      const laterRes = new Set<string>();
      for (let j = i + 1; j < chronological.length; j += 1) {
        const later = chronological[j]!;
        if (later.status !== 'applied') continue;
        const snap = parsedSnapshotsById.get(later.id);
        for (const cid of snap?.createdNewChapterIds ?? []) laterChaps.add(cid);
        for (const rid of snap?.createdResourceIds ?? []) laterRes.add(rid);
      }
      laterChaptersByManifestId.set(m.id, laterChaps);
      laterResourcesByManifestId.set(m.id, laterRes);
    }

    const manifestsDto: StagingManifestDto[] = [...chronological]
      .reverse()
      .map((man) => {
        const ops = safeJsonParse<Phase6ManifestOperation[]>(man.operationsJson, []);
        const parsedBefore = parsedSnapshotsById.get(man.id) ?? null;
        const reversibilityAudit = auditPhase6ManifestReversibility({
          manifestStatus: man.status,
          operations: ops,
          beforeSnapshot: parsedBefore,
          currentChapterIds,
          currentResourceIds,
          laterCreatedChapterIds: laterChaptersByManifestId.get(man.id),
          laterCreatedResourceIds: laterResourcesByManifestId.get(man.id),
        });
        return {
          id: man.id,
          draftId: man.draftId,
          manifestKey: man.manifestKey,
          phase: man.phase,
          status: man.status,
          actorUserId: man.actorUserId ?? null,
          summary: safeJsonParse<Record<string, unknown>>(man.summaryJson, {}),
          operationsCount: ops.length,
          operations: ops,
          afterSummary: safeJsonParse<Record<string, unknown>>(man.afterSummaryJson, {}),
          reversibilityAudit,
          createdAt: man.createdAt,
          revertedAt: man.revertedAt ?? null,
          revertedBy: man.revertedBy ?? null,
        };
      });

    return {
      id: draft.id,
      scanId: draft.scanId ?? null,
      studyYear: draft.studyYear,
      title: draft.title,
      status: Boolean(draft.isPublished) ? 'published' : draft.status,
      isPublished: Boolean(draft.isPublished),
      isActive: Boolean(draft.isActive),
      publishedAt: draft.publishedAt ?? null,
      questionExtractionStatus: draft.questionExtractionStatus,
      sourceReference: draft.sourceReference,
      sourceUrl: draft.sourceUrl ?? null,
      summary: safeJsonParse(draft.summaryJson, {}),
      modulesCount: modulesDto.length,
      chaptersCount: chapRows.length,
      activeChaptersCount: activeChaptersTotal,
      resourcesCount: resourcesDto.length,
      reviewItemsCount: reviewDto.length,
      manifestsCount: manifestsDto.length,
      phase6Applied: manifestsDto.some(
        (m) => m.manifestKey === PHASE6_MANIFEST_KEY && m.status === 'applied'
      ),
      phase6_2Applied: manifestsDto.some(
        (m) => m.manifestKey === PHASE6_2_MANIFEST_KEY && m.status === 'applied'
      ),
      phase6_3Applied: manifestsDto.some(
        (m) => m.manifestKey === PHASE6_3_MANIFEST_KEY && m.status === 'applied'
      ),
      phase7Applied: manifestsDto.some(
        (m) => m.manifestKey === PHASE7_MANIFEST_KEY && m.status === 'applied'
      ),
      createdBy: draft.createdBy ?? null,
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      modules: modulesDto,
      resources: resourcesDto,
      reviewItems: reviewDto,
      manifests: manifestsDto,
    };
  }

  /**
   * Idempotently stages the curated Year 2 curriculum from a completed Google Drive discovery scan
   * into the isolated `curriculum_staging_*` tables ONLY.
   * Does NOT modify live `modules`, `chapters`, `questions`, or discovery records.
   */
  async stageYear2FromDiscoveryScan(
    actorId: string,
    scanId: string
  ): Promise<{ created: boolean; draft: StagingDraftDetailDto }> {
    const scan = await this.db
      .select()
      .from(driveDiscoveryScans)
      .where(eq(driveDiscoveryScans.id, scanId))
      .get();

    if (!scan) {
      throw new CurriculumStagingError('Discovery scan not found', 404, 'SCAN_NOT_FOUND');
    }
    if (scan.studyYear !== 2) {
      throw new CurriculumStagingError(
        `Curated Year 2 staging requires studyYear=2 (scan has studyYear=${scan.studyYear})`,
        400,
        'UNSUPPORTED_STUDY_YEAR'
      );
    }

    // Idempotent check: reuse existing active/in_review draft for this scanId
    const existingDraft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.scanId, scanId))
      .get();

    if (existingDraft) {
      return {
        created: false,
        draft: await this.getDraftDetail(existingDraft.id),
      };
    }

    const inventory = safeJsonParse<CurriculumDiscoveryInventory | null>(scan.inventoryJson, null);
    if (!inventory || !Array.isArray(inventory.modules) || inventory.modules.length === 0) {
      throw new CurriculumStagingError(
        'Discovery scan inventory is empty or invalid',
        400,
        'INVALID_INVENTORY'
      );
    }

    const itemRows = await this.db
      .select()
      .from(driveDiscoveryItems)
      .where(eq(driveDiscoveryItems.scanId, scanId))
      .all();

    const evidenceItems: DiscoveredFileEvidence[] = itemRows.map((row) => ({
      driveFileId: row.driveFileId,
      name: row.name,
      mimeType: row.mimeType,
      itemKind: row.itemKind,
      pathText: row.pathText,
      promoLabel: row.promoLabel ?? null,
      moduleLabel: row.moduleLabel ?? null,
      resourceCategory: row.resourceCategory as DriveResourceCategory,
      detectedSemester:
        row.detectedSemester === 1 || row.detectedSemester === 2 ? row.detectedSemester : null,
      inspectionStatus: row.inspectionStatus as DriveInspectionStatus,
      inspectionNote: row.inspectionNote,
      extractedSummary: row.extractedSummary,
      extractedChapters: safeJsonParse<string[]>(row.extractedChaptersJson, []),
      extractedTopics: safeJsonParse<string[]>(row.extractedTopicsJson, []),
      extractedQuestionsCount: row.extractedQuestionsCount,
      hasCorrectionCue: Boolean(row.hasCorrectionCue),
      webViewLink: row.webViewLink ?? null,
      fileSizeBytes: row.fileSizeBytes ?? null,
    }));

    const plan = buildCuratedYear2StagingPlan({
      scanId: scan.id,
      studyYear: scan.studyYear,
      rootFolderName: scan.rootFolderName,
      rootFolderUrl: scan.rootFolderUrl ?? null,
      inventory,
      items: evidenceItems,
    });

    const draftId = `sdraft-y2-${scanId.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 24)}-${crypto
      .randomUUID()
      .slice(0, 6)}`;
    const now = new Date().toISOString();

    await runWriteTransactionOn(this.connection, async (tx) => {
      await tx
        .insert(curriculumStagingDrafts)
        .values({
          id: draftId,
          scanId: plan.scanId,
          studyYear: plan.studyYear,
          title: plan.title,
          status: 'in_review',
          isPublished: false,
          isActive: false,
          questionExtractionStatus: 'deferred',
          sourceReference: plan.sourceReference,
          sourceUrl: plan.sourceUrl,
          summaryJson: JSON.stringify(plan.summary),
          createdBy: actorId,
          createdAt: now,
          updatedAt: now,
        })
        .run();

      for (const mod of plan.modules) {
        const stagingModuleId = `smod-${crypto.randomUUID().slice(0, 12)}`;
        await tx
          .insert(curriculumStagingModules)
          .values({
            id: stagingModuleId,
            draftId,
            normalizedKey: mod.normalizedKey,
            proposedCode: mod.proposedCode,
            officialName: mod.officialName,
            titleFr: mod.titleFr,
            titleAr: mod.titleAr,
            studyYear: mod.studyYear,
            semester: mod.semester,
            semesterStatus: mod.semesterStatus,
            semesterEvidenceNote: mod.semesterEvidenceNote,
            status: 'in_review',
            isPublished: false,
            isActive: false,
            sortOrder: mod.sortOrder,
            aliasesJson: JSON.stringify(mod.aliases),
            promosJson: JSON.stringify(mod.promos),
            promoBreakdownJson: JSON.stringify(mod.promoBreakdown),
            demoMappingJson: mod.demoMapping ? JSON.stringify(mod.demoMapping) : null,
            sourceFilesJson: JSON.stringify(mod.sourceFiles),
            evidenceSummary: mod.evidenceSummary,
            createdAt: now,
            updatedAt: now,
          })
          .run();

        for (const chap of mod.chapters) {
          const stagingChapterId = `schap-${crypto.randomUUID().slice(0, 12)}`;
          await tx
            .insert(curriculumStagingChapters)
            .values({
              id: stagingChapterId,
              draftId,
              stagingModuleId,
              parentStagingChapterId: null,
              chapterKind: 'lecture',
              curationStatus: 'active',
              supersededByChapterId: null,
              resolutionNote: '',
              qualityFlagsJson: '[]',
              slug: chap.slug,
              titleFr: chap.titleFr,
              titleAr: chap.titleAr,
              status: 'in_review',
              isPublished: false,
              isActive: false,
              sortOrder: chap.sortOrder,
              curationAction: chap.curationAction,
              curationNote: chap.curationNote,
              originalExtractedTitlesJson: JSON.stringify(chap.originalExtractedTitles),
              promoOriginsJson: JSON.stringify(chap.promoOrigins),
              sourceFileIdsJson: JSON.stringify(chap.sourceFileIds),
              sourceFilenamesJson: JSON.stringify(chap.sourceFilenames),
              sourceEvidenceJson: JSON.stringify(chap.sourceEvidence),
              createdAt: now,
              updatedAt: now,
            })
            .run();
        }
      }

      for (const rev of plan.reviewItems) {
        const reviewId = `srev-${crypto.randomUUID().slice(0, 12)}`;
        await tx
          .insert(curriculumStagingReviewItems)
          .values({
            id: reviewId,
            draftId,
            itemKind: rev.itemKind,
            decisionStatus: rev.decisionStatus,
            driveFileId: rev.driveFileId,
            filename: rev.filename,
            pathText: rev.pathText,
            promoLabel: rev.promoLabel,
            tentativeModuleName: rev.tentativeModuleName,
            inspectionStatus: rev.inspectionStatus,
            webViewLink: rev.webViewLink,
            reason: rev.reason,
            evidenceJson: JSON.stringify(rev.evidence),
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'curriculum_staging.year2_staged',
          targetType: 'curriculum_staging_draft',
          targetId: draftId,
          metadataJson: JSON.stringify({
            scanId: plan.scanId,
            modulesCount: plan.summary.modulesCount,
            curatedChaptersCount: plan.summary.curatedChaptersCount,
            excludedReviewItemsCount: plan.summary.excludedReviewItemsCount,
            uncertainReviewItemsCount: plan.summary.uncertainReviewItemsCount,
            questionExtractionStatus: 'deferred',
            isPublished: false,
            isActive: false,
          }),
          createdAt: now,
        })
        .run();
    });

    return {
      created: true,
      draft: await this.getDraftDetail(draftId),
    };
  }

  /**
   * Executes Phase 6 high-confidence Year 2 curation on an existing unpublished staging draft
   * inside a single atomic transaction, recording a full reversible change manifest.
   * Never modifies live curriculum, questions, discovery scans/items, checkpoints, or user records.
   */
  async applyPhase6Year2Curation(
    actorId: string | null,
    draftId: string,
    options?: { requireVerifiedBackup?: boolean }
  ): Promise<{
    applied: boolean;
    alreadyApplied: boolean;
    manifestId: string;
    draft: StagingDraftDetailDto;
  }> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, draftId))
      .get();

    if (!draft) {
      throw new CurriculumStagingError('Staging draft not found', 404, 'DRAFT_NOT_FOUND');
    }
    if (draft.studyYear !== 2) {
      throw new CurriculumStagingError(
        `Phase 6 Year 2 curation requires studyYear=2 (received ${draft.studyYear})`,
        400,
        'UNSUPPORTED_STUDY_YEAR'
      );
    }
    if (Boolean(draft.isPublished) || Boolean(draft.isActive)) {
      throw new CurriculumStagingError(
        'Cannot run Phase 6 curation on a published or active staging draft',
        409,
        'DRAFT_ALREADY_PUBLISHED'
      );
    }

    const existingApplied = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, draftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_MANIFEST_KEY),
          eq(curriculumStagingManifests.status, 'applied')
        )
      )
      .get();

    if (existingApplied) {
      return {
        applied: false,
        alreadyApplied: true,
        manifestId: existingApplied.id,
        draft: await this.getDraftDetail(draftId),
      };
    }

    if (options?.requireVerifiedBackup) {
      const backups = await this.db
        .select()
        .from(fullBackupRecords)
        .orderBy(desc(fullBackupRecords.createdAt))
        .all();
      const postPhase5Backup = backups.find(
        (b) =>
          Boolean(b.integrityOk) &&
          Boolean(b.foreignKeysOk) &&
          Boolean(b.lastVerifiedAt) &&
          b.tablesCount > 0 &&
          b.createdAt >= draft.createdAt
      );
      if (!postPhase5Backup) {
        throw new CurriculumStagingError(
          'Precondition failed: no verified encrypted full backup created after Phase 5 staging was found.',
          409,
          'VERIFIED_POST_PHASE5_BACKUP_REQUIRED'
        );
      }
    }

    const modRows = await this.db
      .select()
      .from(curriculumStagingModules)
      .where(eq(curriculumStagingModules.draftId, draftId))
      .orderBy(asc(curriculumStagingModules.sortOrder))
      .all();

    const chapRows = await this.db
      .select()
      .from(curriculumStagingChapters)
      .where(eq(curriculumStagingChapters.draftId, draftId))
      .orderBy(asc(curriculumStagingChapters.sortOrder))
      .all();

    const driveRows = draft.scanId
      ? await this.db
          .select()
          .from(driveDiscoveryItems)
          .where(eq(driveDiscoveryItems.scanId, draft.scanId))
          .all()
      : [];

    const modKeyById = new Map(modRows.map((m) => [m.id, m.normalizedKey]));
    const chapsByMod = new Map<string, Phase6ModuleInput['chapters']>();
    for (const c of chapRows) {
      const modKey = modKeyById.get(c.stagingModuleId) ?? '';
      const list = chapsByMod.get(c.stagingModuleId) ?? [];
      list.push({
        id: c.id,
        draftId: c.draftId,
        stagingModuleId: c.stagingModuleId,
        moduleKey: modKey,
        parentStagingChapterId: c.parentStagingChapterId ?? null,
        chapterKind: (c.chapterKind ?? 'lecture') as StagingChapterKind,
        curationStatus: (c.curationStatus ?? 'active') as StagingCurationStatus,
        supersededByChapterId: c.supersededByChapterId ?? null,
        resolutionNote: c.resolutionNote ?? '',
        qualityFlags: safeJsonParse<string[]>(c.qualityFlagsJson, []),
        slug: c.slug,
        titleFr: c.titleFr,
        titleAr: c.titleAr,
        sortOrder: c.sortOrder,
        curationAction: c.curationAction,
        curationNote: c.curationNote,
        originalExtractedTitles: safeJsonParse<string[]>(c.originalExtractedTitlesJson, []),
        promoOrigins: safeJsonParse<string[]>(c.promoOriginsJson, []),
        sourceFileIds: safeJsonParse<string[]>(c.sourceFileIdsJson, []),
        sourceFilenames: safeJsonParse<string[]>(c.sourceFilenamesJson, []),
        sourceEvidence: safeJsonParse<CuratedSourceEvidenceEntry[]>(c.sourceEvidenceJson, []),
      });
      chapsByMod.set(c.stagingModuleId, list);
    }

    const phase6Modules: Phase6ModuleInput[] = modRows.map((m) => ({
      id: m.id,
      normalizedKey: m.normalizedKey,
      proposedCode: m.proposedCode,
      titleFr: m.titleFr,
      semesterStatus: m.semesterStatus,
      chapters: chapsByMod.get(m.id) ?? [],
    }));

    const driveItems: Phase6DriveItemInput[] = driveRows
      .filter((r) => r.itemKind === 'file')
      .map((r) => ({
        driveFileId: r.driveFileId,
        name: r.name,
        mimeType: r.mimeType,
        pathText: r.pathText,
        promoLabel: r.promoLabel ?? null,
        inspectionStatus: r.inspectionStatus,
        detectedSemester:
          r.detectedSemester === 1 || r.detectedSemester === 2 ? r.detectedSemester : null,
        extractedSummary: r.extractedSummary,
        webViewLink: r.webViewLink ?? null,
      }));

    const computed = buildPhase6Year2Curation({
      draftId,
      modules: phase6Modules,
      driveItems,
    });

    const manifestId = `sman-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const existingSummary = safeJsonParse<Record<string, unknown>>(draft.summaryJson, {});
    const updatedSummary = {
      ...existingSummary,
      curatedChaptersCount: computed.summary.activeChaptersCount,
      phase6: computed.summary,
    };

    const fullBeforeSnapshot: StoredPhase6BeforeSnapshot = {
      ...computed.beforeSnapshot,
      draftSummaryJson: draft.summaryJson,
      createdNewChapterIds: computed.newChapters.map((c) => c.id),
      createdResourceIds: computed.resources.map((r) => r.id),
    };

    await runWriteTransactionOn(this.connection, async (tx) => {
      // 1. Insert newly created structural/split/parent chapters
      for (const nc of computed.newChapters) {
        await tx
          .insert(curriculumStagingChapters)
          .values({
            id: nc.id,
            draftId: nc.draftId,
            stagingModuleId: nc.stagingModuleId,
            parentStagingChapterId: nc.parentStagingChapterId,
            chapterKind: nc.chapterKind,
            curationStatus: nc.curationStatus,
            supersededByChapterId: nc.supersededByChapterId,
            resolutionNote: nc.resolutionNote,
            qualityFlagsJson: JSON.stringify(nc.qualityFlags),
            slug: nc.slug,
            titleFr: nc.titleFr,
            titleAr: nc.titleAr,
            status: 'in_review',
            isPublished: false,
            isActive: false,
            sortOrder: nc.sortOrder,
            curationAction: nc.curationAction,
            curationNote: nc.curationNote,
            originalExtractedTitlesJson: JSON.stringify(nc.originalExtractedTitles),
            promoOriginsJson: JSON.stringify(nc.promoOrigins),
            sourceFileIdsJson: JSON.stringify(nc.sourceFileIds),
            sourceFilenamesJson: JSON.stringify(nc.sourceFilenames),
            sourceEvidenceJson: JSON.stringify(nc.sourceEvidence),
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      // 2. Update existing chapters in-place (preserving IDs and exact Drive provenance)
      for (const up of computed.chapterUpdates) {
        await tx
          .update(curriculumStagingChapters)
          .set({
            parentStagingChapterId: up.parentStagingChapterId,
            chapterKind: up.chapterKind,
            curationStatus: up.curationStatus,
            supersededByChapterId: up.supersededByChapterId,
            resolutionNote: up.resolutionNote,
            qualityFlagsJson: JSON.stringify(up.qualityFlags),
            titleFr: up.titleFr,
            sortOrder: up.sortOrder,
            curationAction: up.curationAction,
            curationNote: up.curationNote,
            originalExtractedTitlesJson: JSON.stringify(up.originalExtractedTitles),
            promoOriginsJson: JSON.stringify(up.promoOrigins),
            sourceFileIdsJson: JSON.stringify(up.sourceFileIds),
            sourceFilenamesJson: JSON.stringify(up.sourceFilenames),
            sourceEvidenceJson: JSON.stringify(up.sourceEvidence),
            updatedAt: now,
          })
          .where(eq(curriculumStagingChapters.id, up.id))
          .run();
      }

      // 3. Insert structured reference & exercise resources
      for (const res of computed.resources) {
        await tx
          .insert(curriculumStagingResources)
          .values({
            id: res.id,
            draftId: res.draftId,
            stagingModuleId: res.stagingModuleId,
            linkedStagingChapterId: res.linkedStagingChapterId,
            resourceKind: res.resourceKind,
            titleFr: res.titleFr,
            titleAr: res.titleAr,
            driveFileId: res.driveFileId,
            filename: res.filename,
            pathText: res.pathText,
            promoLabel: res.promoLabel,
            webViewLink: res.webViewLink,
            inspectionStatus: res.inspectionStatus,
            curationNote: res.curationNote,
            sourceEvidenceJson: JSON.stringify(res.sourceEvidence),
            sortOrder: res.sortOrder,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      // 4. Update draft summary while strictly keeping unpublished, inactive, questionExtractionStatus='deferred'
      await tx
        .update(curriculumStagingDrafts)
        .set({
          summaryJson: JSON.stringify(updatedSummary),
          updatedAt: now,
        })
        .where(eq(curriculumStagingDrafts.id, draftId))
        .run();

      // 5. Store reversible change manifest
      await tx
        .insert(curriculumStagingManifests)
        .values({
          id: manifestId,
          draftId,
          manifestKey: PHASE6_MANIFEST_KEY,
          phase: PHASE6_MANIFEST_PHASE,
          status: 'applied',
          actorUserId: actorId,
          summaryJson: JSON.stringify({
            operationsCount: computed.operations.length,
            beforeChaptersCount: computed.summary.beforeChaptersCount,
            activeChaptersCount: computed.summary.activeChaptersCount,
            mergedChaptersCount: computed.summary.mergedChaptersCount,
            convertedToReferenceCount: computed.summary.convertedToReferenceCount,
            newChaptersCreatedCount: computed.summary.newChaptersCreatedCount,
            referenceResourcesCount: computed.summary.referenceResourcesCount,
            exerciseResourcesCount: computed.summary.exerciseResourcesCount,
          }),
          operationsJson: JSON.stringify(computed.operations),
          beforeSnapshotJson: JSON.stringify(fullBeforeSnapshot),
          afterSummaryJson: JSON.stringify(computed.summary),
          createdAt: now,
        })
        .run();

      // 6. Record audit log
      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'curriculum_staging.year2_phase6_curated',
          targetType: 'curriculum_staging_draft',
          targetId: draftId,
          metadataJson: JSON.stringify({
            manifestId,
            activeChaptersCount: computed.summary.activeChaptersCount,
            mergedChaptersCount: computed.summary.mergedChaptersCount,
            convertedToReferenceCount: computed.summary.convertedToReferenceCount,
            referenceResourcesCount: computed.summary.referenceResourcesCount,
            exerciseResourcesCount: computed.summary.exerciseResourcesCount,
            isPublished: false,
            isActive: false,
          }),
          createdAt: now,
        })
        .run();
    });

    return {
      applied: true,
      alreadyApplied: false,
      manifestId,
      draft: await this.getDraftDetail(draftId),
    };
  }

  /**
   * Executes Phase 6.2 verified manual review resolutions on an existing Phase-6-curated Year 2
   * staging draft inside a single atomic transaction, recording a full reversible change manifest.
   * Preserves all Drive file IDs, filenames, Promo origins, and live curriculum isolation.
   */
  async applyPhase6_2ManualReviewCuration(
    actorId: string | null,
    draftId: string
  ): Promise<{
    applied: boolean;
    alreadyApplied: boolean;
    manifestId: string;
    draft: StagingDraftDetailDto;
  }> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, draftId))
      .get();

    if (!draft) {
      throw new CurriculumStagingError('Staging draft not found', 404, 'DRAFT_NOT_FOUND');
    }
    if (draft.studyYear !== 2) {
      throw new CurriculumStagingError(
        `Phase 6.2 Year 2 manual review requires studyYear=2 (received ${draft.studyYear})`,
        400,
        'UNSUPPORTED_STUDY_YEAR'
      );
    }
    if (Boolean(draft.isPublished) || Boolean(draft.isActive)) {
      throw new CurriculumStagingError(
        'Cannot run Phase 6.2 manual review on a published or active staging draft',
        409,
        'DRAFT_ALREADY_PUBLISHED'
      );
    }

    const existingApplied = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, draftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_2_MANIFEST_KEY),
          eq(curriculumStagingManifests.status, 'applied')
        )
      )
      .get();

    if (existingApplied) {
      return {
        applied: false,
        alreadyApplied: true,
        manifestId: existingApplied.id,
        draft: await this.getDraftDetail(draftId),
      };
    }

    const phase6Applied = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, draftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_MANIFEST_KEY),
          eq(curriculumStagingManifests.status, 'applied')
        )
      )
      .get();

    if (!phase6Applied) {
      throw new CurriculumStagingError(
        'Phase 6 high-confidence curation must be applied before executing Phase 6.2 manual review resolutions.',
        409,
        'PHASE6_REQUIRED_FIRST'
      );
    }

    const modRows = await this.db
      .select()
      .from(curriculumStagingModules)
      .where(eq(curriculumStagingModules.draftId, draftId))
      .orderBy(asc(curriculumStagingModules.sortOrder))
      .all();

    const chapRows = await this.db
      .select()
      .from(curriculumStagingChapters)
      .where(eq(curriculumStagingChapters.draftId, draftId))
      .orderBy(asc(curriculumStagingChapters.sortOrder))
      .all();

    const resRows = await this.db
      .select()
      .from(curriculumStagingResources)
      .where(eq(curriculumStagingResources.draftId, draftId))
      .orderBy(asc(curriculumStagingResources.sortOrder))
      .all();

    const reviewRows = await this.db
      .select()
      .from(curriculumStagingReviewItems)
      .where(eq(curriculumStagingReviewItems.draftId, draftId))
      .orderBy(asc(curriculumStagingReviewItems.filename))
      .all();

    const driveRows = draft.scanId
      ? await this.db
          .select()
          .from(driveDiscoveryItems)
          .where(eq(driveDiscoveryItems.scanId, draft.scanId))
          .all()
      : [];

    const modKeyById = new Map(modRows.map((m) => [m.id, m.normalizedKey]));
    const chapsByMod = new Map<string, Phase6ModuleInput['chapters']>();
    for (const c of chapRows) {
      const modKey = modKeyById.get(c.stagingModuleId) ?? '';
      const list = chapsByMod.get(c.stagingModuleId) ?? [];
      list.push({
        id: c.id,
        draftId: c.draftId,
        stagingModuleId: c.stagingModuleId,
        moduleKey: modKey,
        parentStagingChapterId: c.parentStagingChapterId ?? null,
        chapterKind: (c.chapterKind ?? 'lecture') as StagingChapterKind,
        curationStatus: (c.curationStatus ?? 'active') as StagingCurationStatus,
        supersededByChapterId: c.supersededByChapterId ?? null,
        resolutionNote: c.resolutionNote ?? '',
        qualityFlags: safeJsonParse<string[]>(c.qualityFlagsJson, []),
        slug: c.slug,
        titleFr: c.titleFr,
        titleAr: c.titleAr,
        sortOrder: c.sortOrder,
        curationAction: c.curationAction,
        curationNote: c.curationNote,
        originalExtractedTitles: safeJsonParse<string[]>(c.originalExtractedTitlesJson, []),
        promoOrigins: safeJsonParse<string[]>(c.promoOriginsJson, []),
        sourceFileIds: safeJsonParse<string[]>(c.sourceFileIdsJson, []),
        sourceFilenames: safeJsonParse<string[]>(c.sourceFilenamesJson, []),
        sourceEvidence: safeJsonParse<CuratedSourceEvidenceEntry[]>(c.sourceEvidenceJson, []),
      });
      chapsByMod.set(c.stagingModuleId, list);
    }

    const phase6Modules: Phase6ModuleInput[] = modRows.map((m) => ({
      id: m.id,
      normalizedKey: m.normalizedKey,
      proposedCode: m.proposedCode,
      titleFr: m.titleFr,
      semesterStatus: m.semesterStatus,
      chapters: chapsByMod.get(m.id) ?? [],
    }));

    const existingResources: Phase6_2ResourceInput[] = resRows.map((r) => ({
      id: r.id,
      stagingModuleId: r.stagingModuleId,
      driveFileId: r.driveFileId,
      resourceKind: r.resourceKind as StagingResourceKind,
    }));

    const phase6_2ReviewItems: Phase6_2ReviewItemInput[] = reviewRows.map((r) => ({
      id: r.id,
      draftId: r.draftId,
      itemKind: r.itemKind,
      decisionStatus: r.decisionStatus as StagingReviewDecisionStatus,
      driveFileId: r.driveFileId,
      filename: r.filename,
      pathText: r.pathText,
      promoLabel: r.promoLabel ?? null,
      tentativeModuleName: r.tentativeModuleName ?? null,
      inspectionStatus: r.inspectionStatus,
      webViewLink: r.webViewLink ?? null,
      reason: r.reason,
      evidence: safeJsonParse<Record<string, unknown>>(r.evidenceJson, {}),
    }));

    const driveItems: Phase6DriveItemInput[] = driveRows
      .filter((r) => r.itemKind === 'file')
      .map((r) => ({
        driveFileId: r.driveFileId,
        name: r.name,
        mimeType: r.mimeType,
        pathText: r.pathText,
        promoLabel: r.promoLabel ?? null,
        inspectionStatus: r.inspectionStatus,
        detectedSemester:
          r.detectedSemester === 1 || r.detectedSemester === 2 ? r.detectedSemester : null,
        extractedSummary: r.extractedSummary,
        webViewLink: r.webViewLink ?? null,
      }));

    const computed = buildPhase6_2Year2Curation({
      draftId,
      modules: phase6Modules,
      existingResources,
      reviewItems: phase6_2ReviewItems,
      driveItems,
    });

    const manifestId = `sman-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const existingSummary = safeJsonParse<Record<string, unknown>>(draft.summaryJson, {});
    const updatedSummary = {
      ...existingSummary,
      curatedChaptersCount: computed.summary.activeChaptersCount,
      excludedReviewItemsCount: computed.summary.totalExcludedCount,
      uncertainReviewItemsCount: computed.summary.pendingManualReviewCount,
      phase6_2: computed.summary,
    };

    const fullBeforeSnapshot: StoredPhase6BeforeSnapshot = {
      ...computed.beforeSnapshot,
      draftSummaryJson: draft.summaryJson,
      createdNewChapterIds: computed.newChapters.map((c) => c.id),
      createdResourceIds: computed.newResources.map((r) => r.id),
    };

    await runWriteTransactionOn(this.connection, async (tx) => {
      for (const nc of computed.newChapters) {
        await tx
          .insert(curriculumStagingChapters)
          .values({
            id: nc.id,
            draftId: nc.draftId,
            stagingModuleId: nc.stagingModuleId,
            parentStagingChapterId: nc.parentStagingChapterId,
            chapterKind: nc.chapterKind,
            curationStatus: nc.curationStatus,
            supersededByChapterId: nc.supersededByChapterId,
            resolutionNote: nc.resolutionNote,
            qualityFlagsJson: JSON.stringify(nc.qualityFlags),
            slug: nc.slug,
            titleFr: nc.titleFr,
            titleAr: nc.titleAr,
            status: 'in_review',
            isPublished: false,
            isActive: false,
            sortOrder: nc.sortOrder,
            curationAction: nc.curationAction,
            curationNote: nc.curationNote,
            originalExtractedTitlesJson: JSON.stringify(nc.originalExtractedTitles),
            promoOriginsJson: JSON.stringify(nc.promoOrigins),
            sourceFileIdsJson: JSON.stringify(nc.sourceFileIds),
            sourceFilenamesJson: JSON.stringify(nc.sourceFilenames),
            sourceEvidenceJson: JSON.stringify(nc.sourceEvidence),
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      for (const up of computed.chapterUpdates) {
        await tx
          .update(curriculumStagingChapters)
          .set({
            parentStagingChapterId: up.parentStagingChapterId,
            chapterKind: up.chapterKind,
            curationStatus: up.curationStatus,
            supersededByChapterId: up.supersededByChapterId,
            resolutionNote: up.resolutionNote,
            qualityFlagsJson: JSON.stringify(up.qualityFlags),
            titleFr: up.titleFr,
            sortOrder: up.sortOrder,
            curationAction: up.curationAction,
            curationNote: up.curationNote,
            originalExtractedTitlesJson: JSON.stringify(up.originalExtractedTitles),
            promoOriginsJson: JSON.stringify(up.promoOrigins),
            sourceFileIdsJson: JSON.stringify(up.sourceFileIds),
            sourceFilenamesJson: JSON.stringify(up.sourceFilenames),
            sourceEvidenceJson: JSON.stringify(up.sourceEvidence),
            updatedAt: now,
          })
          .where(eq(curriculumStagingChapters.id, up.id))
          .run();
      }

      for (const res of computed.newResources) {
        await tx
          .insert(curriculumStagingResources)
          .values({
            id: res.id,
            draftId: res.draftId,
            stagingModuleId: res.stagingModuleId,
            linkedStagingChapterId: res.linkedStagingChapterId,
            resourceKind: res.resourceKind,
            titleFr: res.titleFr,
            titleAr: res.titleAr,
            driveFileId: res.driveFileId,
            filename: res.filename,
            pathText: res.pathText,
            promoLabel: res.promoLabel,
            webViewLink: res.webViewLink,
            inspectionStatus: res.inspectionStatus,
            curationNote: res.curationNote,
            sourceEvidenceJson: JSON.stringify(res.sourceEvidence),
            sortOrder: res.sortOrder,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      for (const revUp of computed.reviewItemUpdates) {
        await tx
          .update(curriculumStagingReviewItems)
          .set({
            decisionStatus: revUp.decisionStatus,
            reason: revUp.reason,
            evidenceJson: JSON.stringify(revUp.evidence),
            updatedAt: now,
          })
          .where(eq(curriculumStagingReviewItems.id, revUp.id))
          .run();
      }

      await tx
        .update(curriculumStagingDrafts)
        .set({
          summaryJson: JSON.stringify(updatedSummary),
          updatedAt: now,
        })
        .where(eq(curriculumStagingDrafts.id, draftId))
        .run();

      await tx
        .insert(curriculumStagingManifests)
        .values({
          id: manifestId,
          draftId,
          manifestKey: PHASE6_2_MANIFEST_KEY,
          phase: PHASE6_2_MANIFEST_PHASE,
          status: 'applied',
          actorUserId: actorId,
          summaryJson: JSON.stringify({
            operationsCount: computed.operations.length,
            beforeChaptersCount: computed.summary.beforeChaptersCount,
            totalChapterRowsAfter: computed.summary.totalChapterRowsAfter,
            activeChaptersCount: computed.summary.activeChaptersCount,
            newChaptersCreatedCount: computed.summary.newChaptersCreatedCount,
            updatedChaptersCount: computed.summary.updatedChaptersCount,
            addedReferenceResourcesCount: computed.summary.addedReferenceResourcesCount,
            addedExerciseResourcesCount: computed.summary.addedExerciseResourcesCount,
            resolvedIncludedCount: computed.summary.resolvedIncludedCount,
            resolvedExcludedCount: computed.summary.resolvedExcludedCount,
            pendingManualReviewCount: computed.summary.pendingManualReviewCount,
          }),
          operationsJson: JSON.stringify(computed.operations),
          beforeSnapshotJson: JSON.stringify(fullBeforeSnapshot),
          afterSummaryJson: JSON.stringify(computed.summary),
          createdAt: now,
        })
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'curriculum_staging.year2_phase6_2_manual_review_applied',
          targetType: 'curriculum_staging_draft',
          targetId: draftId,
          metadataJson: JSON.stringify({
            manifestId,
            activeChaptersCount: computed.summary.activeChaptersCount,
            totalChapterRowsAfter: computed.summary.totalChapterRowsAfter,
            totalReferenceResourcesAfter: computed.summary.totalReferenceResourcesAfter,
            totalExerciseResourcesAfter: computed.summary.totalExerciseResourcesAfter,
            resolvedIncludedCount: computed.summary.resolvedIncludedCount,
            resolvedExcludedCount: computed.summary.resolvedExcludedCount,
            pendingManualReviewCount: computed.summary.pendingManualReviewCount,
            keptPendingDriveFileId: computed.summary.keptPendingDriveFileId,
            isPublished: false,
            isActive: false,
          }),
          createdAt: now,
        })
        .run();
    });

    return {
      applied: true,
      alreadyApplied: false,
      manifestId,
      draft: await this.getDraftDetail(draftId),
    };
  }

  /**
   * Reverts a Phase 6 or Phase 6.2 staging manifest back to its exact captured pre-manifest snapshot.
   * Enforces LIFO order: an earlier manifest cannot be reverted while a newer applied manifest is active.
   */
  async revertPhase6Manifest(
    actorId: string | null,
    draftId: string,
    manifestId: string
  ): Promise<{ reverted: boolean; draft: StagingDraftDetailDto }> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, draftId))
      .get();

    if (!draft) {
      throw new CurriculumStagingError('Staging draft not found', 404, 'DRAFT_NOT_FOUND');
    }
    if (Boolean(draft.isPublished) || Boolean(draft.isActive)) {
      throw new CurriculumStagingError(
        'Cannot revert manifest on a published or active staging draft',
        409,
        'DRAFT_ALREADY_PUBLISHED'
      );
    }

    const allDraftManifests = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(eq(curriculumStagingManifests.draftId, draftId))
      .all();

    const manifest = allDraftManifests.find((m) => m.id === manifestId);
    if (!manifest) {
      throw new CurriculumStagingError('Staging manifest not found', 404, 'MANIFEST_NOT_FOUND');
    }
    if (manifest.status === 'reverted') {
      throw new CurriculumStagingError('Staging manifest is already reverted', 409, 'MANIFEST_ALREADY_REVERTED');
    }

    const hasNewerAppliedManifest = allDraftManifests.some(
      (other) =>
        other.id !== manifest.id &&
        other.status === 'applied' &&
        (other.createdAt > manifest.createdAt ||
          (other.createdAt === manifest.createdAt &&
            (MANIFEST_PHASE_RANK[other.manifestKey] ?? 99) >
              (MANIFEST_PHASE_RANK[manifest.manifestKey] ?? 99)))
    );
    if (hasNewerAppliedManifest) {
      throw new CurriculumStagingError(
        'Cannot revert an earlier manifest while a newer applied manifest is still active. Revert newer manifests first.',
        409,
        'NEWER_MANIFEST_APPLIED'
      );
    }

    const beforeSnapshot = safeJsonParse<StoredPhase6BeforeSnapshot | null>(
      manifest.beforeSnapshotJson,
      null
    );
    if (!beforeSnapshot || !Array.isArray(beforeSnapshot.chapters)) {
      throw new CurriculumStagingError(
        'Manifest before-snapshot is missing or invalid',
        500,
        'INVALID_MANIFEST_SNAPSHOT'
      );
    }

    const now = new Date().toISOString();

    await runWriteTransactionOn(this.connection, async (tx) => {
      if (beforeSnapshot.createdResourceIds.length > 0) {
        await tx
          .delete(curriculumStagingResources)
          .where(inArray(curriculumStagingResources.id, beforeSnapshot.createdResourceIds))
          .run();
      }

      for (const ch of beforeSnapshot.chapters) {
        await tx
          .update(curriculumStagingChapters)
          .set({
            parentStagingChapterId: ch.parentStagingChapterId,
            chapterKind: ch.chapterKind,
            curationStatus: ch.curationStatus,
            supersededByChapterId: ch.supersededByChapterId,
            resolutionNote: ch.resolutionNote,
            qualityFlagsJson: JSON.stringify(ch.qualityFlags),
            titleFr: ch.titleFr,
            sortOrder: ch.sortOrder,
            curationAction: ch.curationAction,
            curationNote: ch.curationNote,
            originalExtractedTitlesJson: JSON.stringify(ch.originalExtractedTitles),
            promoOriginsJson: JSON.stringify(ch.promoOrigins),
            sourceFileIdsJson: JSON.stringify(ch.sourceFileIds),
            sourceFilenamesJson: JSON.stringify(ch.sourceFilenames),
            sourceEvidenceJson: JSON.stringify(ch.sourceEvidence),
            updatedAt: now,
          })
          .where(eq(curriculumStagingChapters.id, ch.id))
          .run();
      }

      if (beforeSnapshot.createdNewChapterIds.length > 0) {
        await tx
          .delete(curriculumStagingChapters)
          .where(inArray(curriculumStagingChapters.id, beforeSnapshot.createdNewChapterIds))
          .run();
      }

      if (Array.isArray(beforeSnapshot.reviewItems)) {
        for (const rev of beforeSnapshot.reviewItems) {
          await tx
            .update(curriculumStagingReviewItems)
            .set({
              itemKind: rev.itemKind,
              decisionStatus: rev.decisionStatus,
              reason: rev.reason,
              evidenceJson: rev.evidenceJson,
              updatedAt: now,
            })
            .where(eq(curriculumStagingReviewItems.id, rev.id))
            .run();
        }
      }

      if (Array.isArray(beforeSnapshot.moduleSemesters)) {
        for (const ms of beforeSnapshot.moduleSemesters) {
          await tx
            .update(curriculumStagingModules)
            .set({
              semester: ms.semester,
              semesterStatus: ms.semesterStatus,
              semesterEvidenceNote: ms.semesterEvidenceNote ?? '',
              updatedAt: now,
            })
            .where(eq(curriculumStagingModules.id, ms.stagingModuleId))
            .run();
        }
      }

      await tx
        .update(curriculumStagingDrafts)
        .set({
          summaryJson: beforeSnapshot.draftSummaryJson,
          updatedAt: now,
        })
        .where(eq(curriculumStagingDrafts.id, draftId))
        .run();

      await tx
        .update(curriculumStagingManifests)
        .set({
          status: 'reverted',
          revertedAt: now,
          revertedBy: actorId,
        })
        .where(eq(curriculumStagingManifests.id, manifestId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action:
            manifest.manifestKey === PHASE7_MANIFEST_KEY
              ? 'curriculum_staging.year2_phase7_reverted'
              : manifest.manifestKey === PHASE6_3_MANIFEST_KEY
                ? 'curriculum_staging.year2_phase6_3_reverted'
                : manifest.manifestKey === PHASE6_2_MANIFEST_KEY
                  ? 'curriculum_staging.year2_phase6_2_reverted'
                  : 'curriculum_staging.year2_phase6_reverted',
          targetType: 'curriculum_staging_draft',
          targetId: draftId,
          metadataJson: JSON.stringify({
            manifestId,
            manifestKey: manifest.manifestKey,
            restoredChaptersCount: beforeSnapshot.chapters.length,
            restoredReviewItemsCount: Array.isArray(beforeSnapshot.reviewItems)
              ? beforeSnapshot.reviewItems.length
              : 0,
            restoredModuleSemestersCount: Array.isArray(beforeSnapshot.moduleSemesters)
              ? beforeSnapshot.moduleSemesters.length
              : 0,
          }),
          createdAt: now,
        })
        .run();
    });

    return {
      reverted: true,
      draft: await this.getDraftDetail(draftId),
    };
  }

  /**
   * Startup reconciliation helper for Phase 6 Year 2 staging draft `sdraft-y2-dscan-80f2cb58-827-2f5ca5`.
   * Executes ONLY once when no Phase 6 manifest (applied OR reverted) exists yet and a verified
   * post-Phase-5 backup is present in `full_backup_records`.
   */
  async ensureTargetYear2Phase6ExecutedOnStartup(targetDraftId: string): Promise<{
    executed: boolean;
    reason: string;
    manifestId?: string;
    summary?: Record<string, unknown>;
  }> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, targetDraftId))
      .get();

    if (!draft) {
      return { executed: false, reason: 'target_draft_not_present' };
    }
    if (Boolean(draft.isPublished) || Boolean(draft.isActive)) {
      return { executed: false, reason: 'target_draft_already_published_or_active' };
    }

    const anyManifest = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, targetDraftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_MANIFEST_KEY)
        )
      )
      .get();

    if (anyManifest) {
      return {
        executed: false,
        reason: `manifest_already_exists:${anyManifest.status}`,
        manifestId: anyManifest.id,
      };
    }

    const result = await this.applyPhase6Year2Curation(null, targetDraftId, {
      requireVerifiedBackup: true,
    });

    return {
      executed: result.applied,
      reason: result.applied ? 'applied' : 'already_applied',
      manifestId: result.manifestId,
      summary: (result.draft.summary as Record<string, unknown>) ?? {},
    };
  }

  /**
   * Startup reconciliation helper for Phase 6.2 manual review resolutions on Year 2 staging draft
   * `sdraft-y2-dscan-80f2cb58-827-2f5ca5`. Executes ONLY once when Phase 6 is applied and no
   * Phase 6.2 manifest (applied OR reverted) exists yet.
   */
  async ensureTargetYear2Phase6_2ExecutedOnStartup(targetDraftId: string): Promise<{
    executed: boolean;
    reason: string;
    manifestId?: string;
    summary?: Record<string, unknown>;
  }> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, targetDraftId))
      .get();

    if (!draft) {
      return { executed: false, reason: 'target_draft_not_present' };
    }
    if (Boolean(draft.isPublished) || Boolean(draft.isActive)) {
      return { executed: false, reason: 'target_draft_already_published_or_active' };
    }

    const phase6Applied = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, targetDraftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_MANIFEST_KEY),
          eq(curriculumStagingManifests.status, 'applied')
        )
      )
      .get();

    if (!phase6Applied) {
      return { executed: false, reason: 'phase6_not_applied' };
    }

    const anyPhase6_2 = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, targetDraftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_2_MANIFEST_KEY)
        )
      )
      .get();

    if (anyPhase6_2) {
      return {
        executed: false,
        reason: `manifest_already_exists:${anyPhase6_2.status}`,
        manifestId: anyPhase6_2.id,
      };
    }

    const result = await this.applyPhase6_2ManualReviewCuration(null, targetDraftId);

    return {
      executed: result.applied,
      reason: result.applied ? 'applied' : 'already_applied',
      manifestId: result.manifestId,
      summary: (result.draft.summary as Record<string, unknown>) ?? {},
    };
  }

  /**
   * Executes Phase 6.3 final pending manual review resolution (`Biophysique coure 8.pdf`,
   * Chapitre IX : LA DOSIMETRIE et GAMMA) inside a single atomic transaction with full
   * beforeSnapshotJson reversibility. Preserves all Drive IDs, filenames, Promo origins,
   * and live curriculum isolation.
   */
  async applyPhase6_3DosimetrieReviewCuration(
    actorId: string | null,
    draftId: string
  ): Promise<{
    applied: boolean;
    alreadyApplied: boolean;
    manifestId: string;
    draft: StagingDraftDetailDto;
  }> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, draftId))
      .get();

    if (!draft) {
      throw new CurriculumStagingError('Staging draft not found', 404, 'DRAFT_NOT_FOUND');
    }
    if (draft.studyYear !== 2) {
      throw new CurriculumStagingError(
        `Phase 6.3 Year 2 manual review requires studyYear=2 (received ${draft.studyYear})`,
        400,
        'UNSUPPORTED_STUDY_YEAR'
      );
    }
    if (Boolean(draft.isPublished) || Boolean(draft.isActive)) {
      throw new CurriculumStagingError(
        'Cannot run Phase 6.3 manual review on a published or active staging draft',
        409,
        'DRAFT_ALREADY_PUBLISHED'
      );
    }

    const existingApplied = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, draftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_3_MANIFEST_KEY),
          eq(curriculumStagingManifests.status, 'applied')
        )
      )
      .get();

    if (existingApplied) {
      return {
        applied: false,
        alreadyApplied: true,
        manifestId: existingApplied.id,
        draft: await this.getDraftDetail(draftId),
      };
    }

    const phase6Applied = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, draftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_MANIFEST_KEY),
          eq(curriculumStagingManifests.status, 'applied')
        )
      )
      .get();

    if (!phase6Applied) {
      throw new CurriculumStagingError(
        'Phase 6 high-confidence curation must be applied before executing Phase 6.3 manual review resolution.',
        409,
        'PHASE6_REQUIRED_FIRST'
      );
    }

    const phase6_2Applied = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, draftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_2_MANIFEST_KEY),
          eq(curriculumStagingManifests.status, 'applied')
        )
      )
      .get();

    if (!phase6_2Applied) {
      throw new CurriculumStagingError(
        'Phase 6.2 manual review resolutions must be applied before executing Phase 6.3 manual review resolution.',
        409,
        'PHASE6_2_REQUIRED_FIRST'
      );
    }

    const modRows = await this.db
      .select()
      .from(curriculumStagingModules)
      .where(eq(curriculumStagingModules.draftId, draftId))
      .orderBy(asc(curriculumStagingModules.sortOrder))
      .all();

    const chapRows = await this.db
      .select()
      .from(curriculumStagingChapters)
      .where(eq(curriculumStagingChapters.draftId, draftId))
      .orderBy(asc(curriculumStagingChapters.sortOrder))
      .all();

    const resRows = await this.db
      .select()
      .from(curriculumStagingResources)
      .where(eq(curriculumStagingResources.draftId, draftId))
      .orderBy(asc(curriculumStagingResources.sortOrder))
      .all();

    const reviewRows = await this.db
      .select()
      .from(curriculumStagingReviewItems)
      .where(eq(curriculumStagingReviewItems.draftId, draftId))
      .orderBy(asc(curriculumStagingReviewItems.filename))
      .all();

    const driveRows = draft.scanId
      ? await this.db
          .select()
          .from(driveDiscoveryItems)
          .where(eq(driveDiscoveryItems.scanId, draft.scanId))
          .all()
      : [];

    const modKeyById = new Map(modRows.map((m) => [m.id, m.normalizedKey]));
    const chapsByMod = new Map<string, Phase6ModuleInput['chapters']>();
    for (const c of chapRows) {
      const modKey = modKeyById.get(c.stagingModuleId) ?? '';
      const list = chapsByMod.get(c.stagingModuleId) ?? [];
      list.push({
        id: c.id,
        draftId: c.draftId,
        stagingModuleId: c.stagingModuleId,
        moduleKey: modKey,
        parentStagingChapterId: c.parentStagingChapterId ?? null,
        chapterKind: (c.chapterKind ?? 'lecture') as StagingChapterKind,
        curationStatus: (c.curationStatus ?? 'active') as StagingCurationStatus,
        supersededByChapterId: c.supersededByChapterId ?? null,
        resolutionNote: c.resolutionNote ?? '',
        qualityFlags: safeJsonParse<string[]>(c.qualityFlagsJson, []),
        slug: c.slug,
        titleFr: c.titleFr,
        titleAr: c.titleAr,
        sortOrder: c.sortOrder,
        curationAction: c.curationAction,
        curationNote: c.curationNote,
        originalExtractedTitles: safeJsonParse<string[]>(c.originalExtractedTitlesJson, []),
        promoOrigins: safeJsonParse<string[]>(c.promoOriginsJson, []),
        sourceFileIds: safeJsonParse<string[]>(c.sourceFileIdsJson, []),
        sourceFilenames: safeJsonParse<string[]>(c.sourceFilenamesJson, []),
        sourceEvidence: safeJsonParse<CuratedSourceEvidenceEntry[]>(c.sourceEvidenceJson, []),
      });
      chapsByMod.set(c.stagingModuleId, list);
    }

    const phase6Modules: Phase6ModuleInput[] = modRows.map((m) => ({
      id: m.id,
      normalizedKey: m.normalizedKey,
      proposedCode: m.proposedCode,
      titleFr: m.titleFr,
      semesterStatus: m.semesterStatus,
      chapters: chapsByMod.get(m.id) ?? [],
    }));

    const existingResources: Phase6_2ResourceInput[] = resRows.map((r) => ({
      id: r.id,
      stagingModuleId: r.stagingModuleId,
      driveFileId: r.driveFileId,
      resourceKind: r.resourceKind as StagingResourceKind,
    }));

    const phase6_3ReviewItems: Phase6_2ReviewItemInput[] = reviewRows.map((r) => ({
      id: r.id,
      draftId: r.draftId,
      itemKind: r.itemKind,
      decisionStatus: r.decisionStatus as StagingReviewDecisionStatus,
      driveFileId: r.driveFileId,
      filename: r.filename,
      pathText: r.pathText,
      promoLabel: r.promoLabel ?? null,
      tentativeModuleName: r.tentativeModuleName ?? null,
      inspectionStatus: r.inspectionStatus,
      webViewLink: r.webViewLink ?? null,
      reason: r.reason,
      evidence: safeJsonParse<Record<string, unknown>>(r.evidenceJson, {}),
    }));

    const driveItems: Phase6DriveItemInput[] = driveRows
      .filter((r) => r.itemKind === 'file')
      .map((r) => ({
        driveFileId: r.driveFileId,
        name: r.name,
        mimeType: r.mimeType,
        pathText: r.pathText,
        promoLabel: r.promoLabel ?? null,
        inspectionStatus: r.inspectionStatus,
        detectedSemester:
          r.detectedSemester === 1 || r.detectedSemester === 2 ? r.detectedSemester : null,
        extractedSummary: r.extractedSummary,
        webViewLink: r.webViewLink ?? null,
      }));

    const computed = buildPhase6_3DosimetrieReview({
      draftId,
      modules: phase6Modules,
      existingResources,
      reviewItems: phase6_3ReviewItems,
      driveItems,
    });

    const manifestId = `sman-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const existingSummary = safeJsonParse<Record<string, unknown>>(draft.summaryJson, {});
    const updatedSummary = {
      ...existingSummary,
      curatedChaptersCount: computed.summary.activeChaptersCount,
      excludedReviewItemsCount: computed.summary.totalExcludedCount,
      uncertainReviewItemsCount: computed.summary.pendingManualReviewCount,
      phase6_3: computed.summary,
    };

    const fullBeforeSnapshot: StoredPhase6BeforeSnapshot = {
      ...computed.beforeSnapshot,
      draftSummaryJson: draft.summaryJson,
      createdNewChapterIds: computed.newChapters.map((c) => c.id),
      createdResourceIds: [],
    };

    await runWriteTransactionOn(this.connection, async (tx) => {
      for (const nc of computed.newChapters) {
        await tx
          .insert(curriculumStagingChapters)
          .values({
            id: nc.id,
            draftId: nc.draftId,
            stagingModuleId: nc.stagingModuleId,
            parentStagingChapterId: nc.parentStagingChapterId,
            chapterKind: nc.chapterKind,
            curationStatus: nc.curationStatus,
            supersededByChapterId: nc.supersededByChapterId,
            resolutionNote: nc.resolutionNote,
            qualityFlagsJson: JSON.stringify(nc.qualityFlags),
            slug: nc.slug,
            titleFr: nc.titleFr,
            titleAr: nc.titleAr,
            status: 'in_review',
            isPublished: false,
            isActive: false,
            sortOrder: nc.sortOrder,
            curationAction: nc.curationAction,
            curationNote: nc.curationNote,
            originalExtractedTitlesJson: JSON.stringify(nc.originalExtractedTitles),
            promoOriginsJson: JSON.stringify(nc.promoOrigins),
            sourceFileIdsJson: JSON.stringify(nc.sourceFileIds),
            sourceFilenamesJson: JSON.stringify(nc.sourceFilenames),
            sourceEvidenceJson: JSON.stringify(nc.sourceEvidence),
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      for (const up of computed.chapterUpdates) {
        await tx
          .update(curriculumStagingChapters)
          .set({
            parentStagingChapterId: up.parentStagingChapterId,
            chapterKind: up.chapterKind,
            curationStatus: up.curationStatus,
            supersededByChapterId: up.supersededByChapterId,
            resolutionNote: up.resolutionNote,
            qualityFlagsJson: JSON.stringify(up.qualityFlags),
            titleFr: up.titleFr,
            sortOrder: up.sortOrder,
            curationAction: up.curationAction,
            curationNote: up.curationNote,
            originalExtractedTitlesJson: JSON.stringify(up.originalExtractedTitles),
            promoOriginsJson: JSON.stringify(up.promoOrigins),
            sourceFileIdsJson: JSON.stringify(up.sourceFileIds),
            sourceFilenamesJson: JSON.stringify(up.sourceFilenames),
            sourceEvidenceJson: JSON.stringify(up.sourceEvidence),
            updatedAt: now,
          })
          .where(eq(curriculumStagingChapters.id, up.id))
          .run();
      }

      for (const revUp of computed.reviewItemUpdates) {
        await tx
          .update(curriculumStagingReviewItems)
          .set({
            decisionStatus: revUp.decisionStatus,
            reason: revUp.reason,
            evidenceJson: JSON.stringify(revUp.evidence),
            updatedAt: now,
          })
          .where(eq(curriculumStagingReviewItems.id, revUp.id))
          .run();
      }

      await tx
        .update(curriculumStagingDrafts)
        .set({
          summaryJson: JSON.stringify(updatedSummary),
          updatedAt: now,
        })
        .where(eq(curriculumStagingDrafts.id, draftId))
        .run();

      await tx
        .insert(curriculumStagingManifests)
        .values({
          id: manifestId,
          draftId,
          manifestKey: PHASE6_3_MANIFEST_KEY,
          phase: PHASE6_3_MANIFEST_PHASE,
          status: 'applied',
          actorUserId: actorId,
          summaryJson: JSON.stringify({
            operationsCount: computed.operations.length,
            beforeChaptersCount: computed.summary.beforeChaptersCount,
            totalChapterRowsAfter: computed.summary.totalChapterRowsAfter,
            activeChaptersCount: computed.summary.activeChaptersCount,
            newChaptersCreatedCount: computed.summary.newChaptersCreatedCount,
            updatedChaptersCount: computed.summary.updatedChaptersCount,
            resolvedIncludedCount: computed.summary.resolvedIncludedCount,
            resolvedExcludedCount: computed.summary.resolvedExcludedCount,
            pendingManualReviewCount: computed.summary.pendingManualReviewCount,
            targetChapterSlug: computed.targetChapterSlug,
            createdNewChapter: computed.createdNewChapter,
          }),
          operationsJson: JSON.stringify(computed.operations),
          beforeSnapshotJson: JSON.stringify(fullBeforeSnapshot),
          afterSummaryJson: JSON.stringify(computed.summary),
          createdAt: now,
        })
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'curriculum_staging.year2_phase6_3_dosimetrie_review_applied',
          targetType: 'curriculum_staging_draft',
          targetId: draftId,
          metadataJson: JSON.stringify({
            manifestId,
            activeChaptersCount: computed.summary.activeChaptersCount,
            totalChapterRowsAfter: computed.summary.totalChapterRowsAfter,
            totalReferenceResourcesAfter: computed.summary.totalReferenceResourcesAfter,
            totalExerciseResourcesAfter: computed.summary.totalExerciseResourcesAfter,
            flaggedChaptersCount: computed.summary.flaggedChaptersCount,
            resolvedIncludedCount: computed.summary.resolvedIncludedCount,
            resolvedExcludedCount: computed.summary.resolvedExcludedCount,
            pendingManualReviewCount: computed.summary.pendingManualReviewCount,
            resolvedDriveFileId: computed.summary.resolvedDriveFileId,
            targetChapterId: computed.targetChapterId,
            targetChapterSlug: computed.targetChapterSlug,
            createdNewChapter: computed.createdNewChapter,
            isPublished: false,
            isActive: false,
          }),
          createdAt: now,
        })
        .run();
    });

    return {
      applied: true,
      alreadyApplied: false,
      manifestId,
      draft: await this.getDraftDetail(draftId),
    };
  }

  /**
   * Startup reconciliation helper for Phase 6.3 final manual review resolution on Year 2 staging
   * draft `sdraft-y2-dscan-80f2cb58-827-2f5ca5`. Executes ONLY once when Phase 6 and Phase 6.2
   * are applied and no Phase 6.3 manifest (applied OR reverted) exists yet.
   */
  async ensureTargetYear2Phase6_3ExecutedOnStartup(targetDraftId: string): Promise<{
    executed: boolean;
    reason: string;
    manifestId?: string;
    summary?: Record<string, unknown>;
  }> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, targetDraftId))
      .get();

    if (!draft) {
      return { executed: false, reason: 'target_draft_not_present' };
    }
    if (Boolean(draft.isPublished) || Boolean(draft.isActive)) {
      return { executed: false, reason: 'target_draft_already_published_or_active' };
    }

    const phase6Applied = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, targetDraftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_MANIFEST_KEY),
          eq(curriculumStagingManifests.status, 'applied')
        )
      )
      .get();

    if (!phase6Applied) {
      return { executed: false, reason: 'phase6_not_applied' };
    }

    const phase6_2Applied = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, targetDraftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_2_MANIFEST_KEY),
          eq(curriculumStagingManifests.status, 'applied')
        )
      )
      .get();

    if (!phase6_2Applied) {
      return { executed: false, reason: 'phase6_2_not_applied' };
    }

    const anyPhase6_3 = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, targetDraftId),
          eq(curriculumStagingManifests.manifestKey, PHASE6_3_MANIFEST_KEY)
        )
      )
      .get();

    if (anyPhase6_3) {
      return {
        executed: false,
        reason: `manifest_already_exists:${anyPhase6_3.status}`,
        manifestId: anyPhase6_3.id,
      };
    }

    const result = await this.applyPhase6_3DosimetrieReviewCuration(null, targetDraftId);

    return {
      executed: result.applied,
      reason: result.applied ? 'applied' : 'already_applied',
      manifestId: result.manifestId,
      summary: (result.draft.summary as Record<string, unknown>) ?? {},
    };
  }

  /**
   * Phase 7 Step 1: Idempotently updates Year 2 staging modules (other than Y2-ANGLAIS which
   * remains S1) to `semesterStatus = 'annual'` with a reversible manifest (`phase7-y2-annual-semesters`).
   * NEVER auto-publishes the staging draft.
   */
  async applyPhase7AnnualSemesters(
    actorId: string | null,
    draftId: string
  ): Promise<{
    applied: boolean;
    alreadyApplied: boolean;
    manifestId: string;
    draft: StagingDraftDetailDto;
  }> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, draftId))
      .get();

    if (!draft) {
      throw new CurriculumStagingError('Staging draft not found', 404, 'DRAFT_NOT_FOUND');
    }
    if (draft.studyYear !== 2) {
      throw new CurriculumStagingError(
        `Phase 7 Year 2 annual semester assignment requires studyYear=2 (received ${draft.studyYear})`,
        400,
        'UNSUPPORTED_STUDY_YEAR'
      );
    }
    if (Boolean(draft.isPublished) || Boolean(draft.isActive)) {
      throw new CurriculumStagingError(
        'Cannot modify staging semesters on an already published or active staging draft',
        409,
        'DRAFT_ALREADY_PUBLISHED'
      );
    }

    const existingApplied = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, draftId),
          eq(curriculumStagingManifests.manifestKey, PHASE7_MANIFEST_KEY),
          eq(curriculumStagingManifests.status, 'applied')
        )
      )
      .get();

    if (existingApplied) {
      return {
        applied: false,
        alreadyApplied: true,
        manifestId: existingApplied.id,
        draft: await this.getDraftDetail(draftId),
      };
    }

    const modRows = await this.db
      .select()
      .from(curriculumStagingModules)
      .where(eq(curriculumStagingModules.draftId, draftId))
      .orderBy(asc(curriculumStagingModules.sortOrder))
      .all();

    const computed = buildPhase7AnnualSemestersUpdate({
      draftId,
      modules: modRows.map((m) => ({
        id: m.id,
        normalizedKey: m.normalizedKey,
        proposedCode: m.proposedCode,
        titleFr: m.titleFr,
        semester: m.semester ?? null,
        semesterStatus: m.semesterStatus,
        semesterEvidenceNote: m.semesterEvidenceNote,
      })),
    });

    const manifestId = `sman-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const existingSummary = safeJsonParse<Record<string, unknown>>(draft.summaryJson, {});
    const updatedSummary = {
      ...existingSummary,
      phase7: computed.summary,
    };

    const fullBeforeSnapshot: StoredPhase6BeforeSnapshot = {
      draftId,
      draftSummaryJson: draft.summaryJson,
      capturedAt: computed.beforeSnapshot.capturedAt,
      createdNewChapterIds: [],
      createdResourceIds: [],
      chapters: [],
      moduleSemesters: computed.beforeSnapshot.moduleSemesters,
    };

    await runWriteTransactionOn(this.connection, async (tx) => {
      for (const up of computed.moduleUpdates) {
        await tx
          .update(curriculumStagingModules)
          .set({
            semester: up.semester,
            semesterStatus: up.semesterStatus,
            semesterEvidenceNote: up.semesterEvidenceNote,
            updatedAt: now,
          })
          .where(eq(curriculumStagingModules.id, up.id))
          .run();
      }

      await tx
        .update(curriculumStagingDrafts)
        .set({
          summaryJson: JSON.stringify(updatedSummary),
          updatedAt: now,
        })
        .where(eq(curriculumStagingDrafts.id, draftId))
        .run();

      await tx
        .insert(curriculumStagingManifests)
        .values({
          id: manifestId,
          draftId,
          manifestKey: PHASE7_MANIFEST_KEY,
          phase: PHASE7_MANIFEST_PHASE,
          status: 'applied',
          actorUserId: actorId,
          summaryJson: JSON.stringify(computed.summary),
          operationsJson: JSON.stringify(computed.operations),
          beforeSnapshotJson: JSON.stringify(fullBeforeSnapshot),
          afterSummaryJson: JSON.stringify(computed.summary),
          createdAt: now,
        })
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'curriculum_staging.year2_phase7_annual_semesters_applied',
          targetType: 'curriculum_staging_draft',
          targetId: draftId,
          metadataJson: JSON.stringify({
            manifestId,
            s1ModulesCount: computed.summary.s1ModulesCount,
            annualModulesCount: computed.summary.annualModulesCount,
            updatedModuleCodes: computed.summary.updatedModuleCodes,
            preservedS1ModuleCodes: computed.summary.preservedS1ModuleCodes,
            isPublished: false,
            isActive: false,
          }),
          createdAt: now,
        })
        .run();
    });

    return {
      applied: true,
      alreadyApplied: false,
      manifestId,
      draft: await this.getDraftDetail(draftId),
    };
  }

  /**
   * Startup reconciliation helper for Phase 7 annual semester assignment on Year 2 staging draft.
   * Executes ONLY once when Phase 6/6.2/6.3 are applied and no Phase 7 manifest exists yet.
   * NEVER auto-publishes the draft.
   */
  async ensureTargetYear2Phase7SemestersExecutedOnStartup(targetDraftId: string): Promise<{
    executed: boolean;
    reason: string;
    manifestId?: string;
    summary?: Record<string, unknown>;
  }> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, targetDraftId))
      .get();

    if (!draft) {
      return { executed: false, reason: 'target_draft_not_present' };
    }
    if (Boolean(draft.isPublished) || Boolean(draft.isActive)) {
      return { executed: false, reason: 'target_draft_already_published_or_active' };
    }

    for (const requiredKey of [
      PHASE6_MANIFEST_KEY,
      PHASE6_2_MANIFEST_KEY,
      PHASE6_3_MANIFEST_KEY,
    ]) {
      const applied = await this.db
        .select()
        .from(curriculumStagingManifests)
        .where(
          and(
            eq(curriculumStagingManifests.draftId, targetDraftId),
            eq(curriculumStagingManifests.manifestKey, requiredKey),
            eq(curriculumStagingManifests.status, 'applied')
          )
        )
        .get();
      if (!applied) {
        return { executed: false, reason: `missing_prerequisite:${requiredKey}` };
      }
    }

    const anyPhase7 = await this.db
      .select()
      .from(curriculumStagingManifests)
      .where(
        and(
          eq(curriculumStagingManifests.draftId, targetDraftId),
          eq(curriculumStagingManifests.manifestKey, PHASE7_MANIFEST_KEY)
        )
      )
      .get();

    if (anyPhase7) {
      return {
        executed: false,
        reason: `manifest_already_exists:${anyPhase7.status}`,
        manifestId: anyPhase7.id,
      };
    }

    const result = await this.applyPhase7AnnualSemesters(null, targetDraftId);
    return {
      executed: result.applied,
      reason: result.applied ? 'applied' : 'already_applied',
      manifestId: result.manifestId,
      summary: (result.draft.summary as Record<string, unknown>) ?? {},
    };
  }

  /**
   * Atomically approves and publishes a reviewed staging draft into live `modules`,
   * `chapters`, and `curriculum_resources` tables, safely deactivating (`isActive = false`,
   * preserving `isDemoSeed = true`) any demo modules for the same study year.
   */
  async approveAndPublishStagingDraft(
    draftId: string,
    actorUserId: string
  ): Promise<{
    published: boolean;
    draft: StagingDraftDetailDto;
    publishSummary: {
      promotedModulesCount: number;
      promotedChaptersCount: number;
      promotedResourcesCount: number;
      deactivatedDemoModuleCodes: string[];
      publishedAt: string;
    };
  }> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, draftId))
      .get();

    if (!draft) {
      throw new CurriculumStagingError('Staging draft not found', 404, 'DRAFT_NOT_FOUND');
    }
    if (Boolean(draft.isPublished) || Boolean(draft.isActive)) {
      throw new CurriculumStagingError(
        'Staging draft is already published',
        409,
        'DRAFT_ALREADY_PUBLISHED'
      );
    }
    if (draft.status !== 'in_review' && draft.status !== 'approved') {
      throw new CurriculumStagingError(
        `Cannot publish a staging draft in status "${draft.status}"`,
        409,
        'INVALID_DRAFT_STATUS'
      );
    }

    const reviewRows = await this.db
      .select()
      .from(curriculumStagingReviewItems)
      .where(eq(curriculumStagingReviewItems.draftId, draftId))
      .all();

    const pendingCount = reviewRows.filter(
      (r) => r.decisionStatus === 'pending_manual_review'
    ).length;
    if (pendingCount > 0) {
      throw new CurriculumStagingError(
        `Cannot publish staging draft while ${pendingCount} pending manual review item(s) remain unresolved`,
        409,
        'PENDING_REVIEW_ITEMS_EXIST'
      );
    }

    const modRows = await this.db
      .select()
      .from(curriculumStagingModules)
      .where(eq(curriculumStagingModules.draftId, draftId))
      .orderBy(asc(curriculumStagingModules.sortOrder))
      .all();

    if (modRows.length === 0) {
      throw new CurriculumStagingError(
        'Staging draft has no staged modules to publish',
        409,
        'EMPTY_STAGING_DRAFT'
      );
    }

    const chapRows = await this.db
      .select()
      .from(curriculumStagingChapters)
      .where(eq(curriculumStagingChapters.draftId, draftId))
      .orderBy(asc(curriculumStagingChapters.sortOrder))
      .all();

    const activeChapRows = chapRows.filter((c) => (c.curationStatus ?? 'active') === 'active');
    const resRows = await this.db
      .select()
      .from(curriculumStagingResources)
      .where(eq(curriculumStagingResources.draftId, draftId))
      .orderBy(asc(curriculumStagingResources.resourceKind), asc(curriculumStagingResources.sortOrder))
      .all();

    const now = new Date().toISOString();
    const deactivatedDemoModules: Array<{ id: string; code: string }> = [];
    const promotedModuleIds: string[] = [];
    const promotedChapterIds: string[] = [];
    const promotedResourceIds: string[] = [];

    await runWriteTransactionOn(this.connection, async (tx) => {
      // 1. Safely deactivate existing active demo seed modules for the target studyYear (never DELETE)
      const existingYearModules = await tx
        .select()
        .from(modules)
        .where(eq(modules.studyYear, draft.studyYear))
        .all();

      for (const existingMod of existingYearModules) {
        if (Boolean(existingMod.isDemoSeed) && Boolean(existingMod.isActive)) {
          await tx
            .update(modules)
            .set({ isActive: false, updatedAt: now })
            .where(eq(modules.id, existingMod.id))
            .run();
          deactivatedDemoModules.push({ id: existingMod.id, code: existingMod.code });
        }
      }

      // 2. Promote / upsert all staged modules into live `modules`
      const existingByCode = new Map(existingYearModules.map((m) => [m.code, m]));
      const allLiveModules = await tx.select().from(modules).all();
      const allLiveByCode = new Map(allLiveModules.map((m) => [m.code, m]));
      const liveModuleIdByStagingId = new Map<string, string>();

      for (const stMod of modRows) {
        const existing = existingByCode.get(stMod.proposedCode) ?? allLiveByCode.get(stMod.proposedCode);
        const liveModuleId = existing?.id ?? `mod-pub-${stMod.proposedCode.toLowerCase()}`;
        const liveSemester = stMod.semesterStatus === 's2' ? 2 : 1;
        const manifestNote = `Published from staging draft ${draft.id} (${stMod.semesterEvidenceNote || 'Curated Year 2 program'})`;

        const modPayload = {
          code: stMod.proposedCode,
          officialName: stMod.officialName || stMod.titleFr,
          officialCode: stMod.proposedCode,
          studyYear: stMod.studyYear,
          semester: liveSemester,
          semesterStatus: stMod.semesterStatus,
          semesterEvidenceNote: stMod.semesterEvidenceNote,
          titleFr: stMod.titleFr,
          titleAr: stMod.titleAr || '',
          descriptionFr: stMod.evidenceSummary,
          descriptionAr: existing?.descriptionAr ?? '',
          sortOrder: stMod.sortOrder,
          sourceReference: draft.sourceReference,
          sourceUrl: draft.sourceUrl ?? null,
          verificationStatus: 'verified' as const,
          verifiedBy: actorUserId,
          verifiedAt: now,
          verificationNote: stMod.semesterEvidenceNote || 'Published from curated staging draft',
          sourceDraftId: draft.id,
          sourceManifestNote: manifestNote,
          promoOriginsJson: stMod.promosJson,
          isDemoSeed: false,
          isActive: true,
          updatedAt: now,
        };

        if (existing) {
          await tx.update(modules).set(modPayload).where(eq(modules.id, existing.id)).run();
        } else {
          await tx
            .insert(modules)
            .values({
              id: liveModuleId,
              ...modPayload,
              createdAt: now,
            })
            .run();
        }

        liveModuleIdByStagingId.set(stMod.id, liveModuleId);
        promotedModuleIds.push(liveModuleId);
      }

      // 3. Promote active chapters only (exclude merged / converted_to_reference / superseded)
      const existingLiveChapters =
        promotedModuleIds.length > 0
          ? await tx
              .select()
              .from(chapters)
              .where(inArray(chapters.moduleId, promotedModuleIds))
              .all()
          : [];

      const existingChapByModSlug = new Map(
        existingLiveChapters.map((c) => [`${c.moduleId}::${c.slug}`, c])
      );
      const liveChapterIdByStagingId = new Map<string, string>();
      const promotedChapSet = new Set<string>();

      // Pass 1: Upsert all active chapters with parentChapterId = null first to support arbitrary depth safely
      for (const stChap of activeChapRows) {
        const liveModuleId = liveModuleIdByStagingId.get(stChap.stagingModuleId);
        if (!liveModuleId) continue;

        const existingChap = existingChapByModSlug.get(`${liveModuleId}::${stChap.slug}`);
        const liveChapterId = existingChap?.id ?? `chap-pub-${stChap.id}`;
        const provenancePayload = {
          draftId: draft.id,
          stagingChapterId: stChap.id,
          curationAction: stChap.curationAction,
          curationNote: stChap.curationNote,
          promoOrigins: safeJsonParse<string[]>(stChap.promoOriginsJson, []),
          sourceFileIds: safeJsonParse<string[]>(stChap.sourceFileIdsJson, []),
          sourceFilenames: safeJsonParse<string[]>(stChap.sourceFilenamesJson, []),
          sourceEvidence: safeJsonParse<unknown[]>(stChap.sourceEvidenceJson, []),
        };

        const chapPayload = {
          moduleId: liveModuleId,
          parentChapterId: null,
          slug: stChap.slug,
          titleFr: stChap.titleFr,
          titleAr: stChap.titleAr || '',
          summaryFr: stChap.curationNote || '',
          summaryAr: existingChap?.summaryAr ?? '',
          sortOrder: stChap.sortOrder,
          sourceReference: draft.sourceReference,
          verificationStatus: 'verified' as const,
          verifiedBy: actorUserId,
          verifiedAt: now,
          verificationNote: stChap.curationNote || '',
          chapterKind: (stChap.chapterKind ?? 'lecture') as 'parent' | 'lecture' | 'subsection',
          qualityFlagsJson: stChap.qualityFlagsJson,
          provenanceJson: JSON.stringify(provenancePayload),
          sourceStagingChapterId: stChap.id,
          isDemoSeed: false,
          isActive: true,
          updatedAt: now,
        };

        if (existingChap) {
          await tx.update(chapters).set(chapPayload).where(eq(chapters.id, existingChap.id)).run();
        } else {
          await tx
            .insert(chapters)
            .values({
              id: liveChapterId,
              ...chapPayload,
              createdAt: now,
            })
            .run();
        }

        liveChapterIdByStagingId.set(stChap.id, liveChapterId);
        promotedChapSet.add(liveChapterId);
        promotedChapterIds.push(liveChapterId);
      }

      // Pass 2: Wire parentChapterId relationships across multi-level hierarchies
      for (const stChap of activeChapRows) {
        if (!stChap.parentStagingChapterId) continue;
        const liveChapterId = liveChapterIdByStagingId.get(stChap.id);
        const liveParentId = liveChapterIdByStagingId.get(stChap.parentStagingChapterId) ?? null;
        if (!liveChapterId || !liveParentId) continue;
        await tx
          .update(chapters)
          .set({ parentChapterId: liveParentId, updatedAt: now })
          .where(eq(chapters.id, liveChapterId))
          .run();
      }

      // Deactivate any leftover chapters on those promoted modules not in the active set
      for (const oldChap of existingLiveChapters) {
        if (!promotedChapSet.has(oldChap.id) && Boolean(oldChap.isActive)) {
          await tx
            .update(chapters)
            .set({ isActive: false, updatedAt: now })
            .where(eq(chapters.id, oldChap.id))
            .run();
        }
      }

      // 4. Promote / upsert staged reference & exercise resources into live `curriculum_resources`
      const existingLiveResources =
        promotedModuleIds.length > 0
          ? await tx
              .select()
              .from(curriculumResources)
              .where(inArray(curriculumResources.moduleId, promotedModuleIds))
              .all()
          : [];
      const existingResByKey = new Map(
        existingLiveResources.map((r) => [`${r.moduleId}::${r.driveFileId}::${r.resourceKind}`, r])
      );
      const promotedResSet = new Set<string>();

      for (const stRes of resRows) {
        const liveModuleId = liveModuleIdByStagingId.get(stRes.stagingModuleId);
        if (!liveModuleId) continue;
        const liveChapterId = stRes.linkedStagingChapterId
          ? (liveChapterIdByStagingId.get(stRes.linkedStagingChapterId) ?? null)
          : null;
        const existingRes = existingResByKey.get(
          `${liveModuleId}::${stRes.driveFileId}::${stRes.resourceKind}`
        );
        const liveResId = existingRes?.id ?? `cres-pub-${stRes.id}`;

        const resPayload = {
          moduleId: liveModuleId,
          chapterId: liveChapterId,
          resourceKind: stRes.resourceKind as 'reference' | 'exercise',
          title: stRes.titleFr,
          titleAr: stRes.titleAr || '',
          driveFileId: stRes.driveFileId,
          originalFilename: stRes.filename,
          promoLabel: stRes.promoLabel ?? null,
          webViewLink: stRes.webViewLink ?? null,
          curationNote: stRes.curationNote || '',
          sortOrder: stRes.sortOrder,
          isActive: true,
        };

        if (existingRes) {
          await tx
            .update(curriculumResources)
            .set(resPayload)
            .where(eq(curriculumResources.id, existingRes.id))
            .run();
        } else {
          await tx
            .insert(curriculumResources)
            .values({
              id: liveResId,
              ...resPayload,
              createdAt: now,
            })
            .run();
        }

        promotedResSet.add(liveResId);
        promotedResourceIds.push(liveResId);
      }

      for (const oldRes of existingLiveResources) {
        if (!promotedResSet.has(oldRes.id) && Boolean(oldRes.isActive)) {
          await tx
            .update(curriculumResources)
            .set({ isActive: false })
            .where(eq(curriculumResources.id, oldRes.id))
            .run();
        }
      }

      // 5. Update staging draft, modules, active chapters, and record reversible rollback state
      await tx
        .update(curriculumStagingModules)
        .set({
          status: 'approved',
          isPublished: true,
          isActive: true,
          updatedAt: now,
        })
        .where(eq(curriculumStagingModules.draftId, draftId))
        .run();

      for (const stChap of activeChapRows) {
        await tx
          .update(curriculumStagingChapters)
          .set({
            status: 'approved',
            isPublished: true,
            isActive: true,
            updatedAt: now,
          })
          .where(eq(curriculumStagingChapters.id, stChap.id))
          .run();
      }

      const existingSummary = safeJsonParse<Record<string, unknown>>(draft.summaryJson, {});
      const publishRollbackState: StoredPublishRollbackState = {
        publishedAt: now,
        publishedBy: actorUserId,
        deactivatedDemoModules,
        promotedModuleIds,
        promotedChapterIds,
        promotedResourceIds,
      };
      const updatedSummary = {
        ...existingSummary,
        publishRollbackState,
      };

      await tx
        .update(curriculumStagingDrafts)
        .set({
          status: 'approved',
          isPublished: true,
          isActive: true,
          publishedAt: now,
          summaryJson: JSON.stringify(updatedSummary),
          updatedAt: now,
        })
        .where(eq(curriculumStagingDrafts.id, draftId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'curriculum_staging.draft_published',
          targetType: 'curriculum_staging_draft',
          targetId: draftId,
          metadataJson: JSON.stringify({
            studyYear: draft.studyYear,
            promotedModulesCount: promotedModuleIds.length,
            promotedChaptersCount: promotedChapterIds.length,
            promotedResourcesCount: promotedResourceIds.length,
            deactivatedDemoModuleCodes: deactivatedDemoModules.map((d) => d.code),
            publishedAt: now,
          }),
          createdAt: now,
        })
        .run();
    });

    return {
      published: true,
      draft: await this.getDraftDetail(draftId),
      publishSummary: {
        promotedModulesCount: promotedModuleIds.length,
        promotedChaptersCount: promotedChapterIds.length,
        promotedResourcesCount: promotedResourceIds.length,
        deactivatedDemoModuleCodes: deactivatedDemoModules.map((d) => d.code),
        publishedAt: now,
      },
    };
  }

  /**
   * Reversibly unpublishes a published staging draft: deactivates (`isActive = false`) the
   * promoted modules/chapters/resources, reactivates previously deactivated Year demo seed modules,
   * and returns the staging draft back to `in_review` (`isPublished = false`, `isActive = false`).
   */
  async unpublishStagingDraft(
    draftId: string,
    actorUserId: string
  ): Promise<{
    unpublished: boolean;
    draft: StagingDraftDetailDto;
    unpublishSummary: {
      deactivatedModulesCount: number;
      deactivatedChaptersCount: number;
      deactivatedResourcesCount: number;
      restoredDemoModuleCodes: string[];
    };
  }> {
    const draft = await this.db
      .select()
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.id, draftId))
      .get();

    if (!draft) {
      throw new CurriculumStagingError('Staging draft not found', 404, 'DRAFT_NOT_FOUND');
    }
    if (!Boolean(draft.isPublished) && !Boolean(draft.isActive)) {
      throw new CurriculumStagingError(
        'Staging draft is not currently published',
        409,
        'DRAFT_NOT_PUBLISHED'
      );
    }

    const existingSummary = safeJsonParse<Record<string, unknown>>(draft.summaryJson, {});
    const rollbackState = existingSummary.publishRollbackState as
      | StoredPublishRollbackState
      | undefined;

    const now = new Date().toISOString();
    let deactivatedModulesCount = 0;
    let deactivatedChaptersCount = 0;
    let deactivatedResourcesCount = 0;
    const restoredDemoModuleCodes: string[] = [];

    await runWriteTransactionOn(this.connection, async (tx) => {
      const liveDraftModules = await tx
        .select()
        .from(modules)
        .where(eq(modules.sourceDraftId, draftId))
        .all();

      const targetModIds = Array.from(
        new Set([
          ...(rollbackState?.promotedModuleIds ?? []),
          ...liveDraftModules.map((m) => m.id),
        ])
      );

      if (targetModIds.length > 0) {
        const resRows = await tx
          .select()
          .from(curriculumResources)
          .where(inArray(curriculumResources.moduleId, targetModIds))
          .all();
        for (const r of resRows) {
          if (Boolean(r.isActive)) {
            await tx
              .update(curriculumResources)
              .set({ isActive: false })
              .where(eq(curriculumResources.id, r.id))
              .run();
            deactivatedResourcesCount += 1;
          }
        }

        const chapRows = await tx
          .select()
          .from(chapters)
          .where(inArray(chapters.moduleId, targetModIds))
          .all();
        for (const c of chapRows) {
          if (Boolean(c.isActive)) {
            await tx
              .update(chapters)
              .set({ isActive: false, updatedAt: now })
              .where(eq(chapters.id, c.id))
              .run();
            deactivatedChaptersCount += 1;
          }
        }

        for (const modId of targetModIds) {
          await tx
            .update(modules)
            .set({ isActive: false, updatedAt: now })
            .where(eq(modules.id, modId))
            .run();
          deactivatedModulesCount += 1;
        }
      }

      const demoIds = rollbackState?.deactivatedDemoModules?.map((d) => d.id) ?? [];
      if (demoIds.length > 0) {
        const demoMods = await tx
          .select()
          .from(modules)
          .where(inArray(modules.id, demoIds))
          .all();
        for (const dm of demoMods) {
          await tx
            .update(modules)
            .set({ isActive: true, updatedAt: now })
            .where(eq(modules.id, dm.id))
            .run();
          restoredDemoModuleCodes.push(dm.code);
        }
      } else {
        const demoMods = await tx
          .select()
          .from(modules)
          .where(and(eq(modules.studyYear, draft.studyYear), eq(modules.isDemoSeed, true)))
          .all();
        for (const dm of demoMods) {
          if (!Boolean(dm.isActive)) {
            await tx
              .update(modules)
              .set({ isActive: true, updatedAt: now })
              .where(eq(modules.id, dm.id))
              .run();
            restoredDemoModuleCodes.push(dm.code);
          }
        }
      }

      await tx
        .update(curriculumStagingModules)
        .set({
          status: 'in_review',
          isPublished: false,
          isActive: false,
          updatedAt: now,
        })
        .where(eq(curriculumStagingModules.draftId, draftId))
        .run();

      await tx
        .update(curriculumStagingChapters)
        .set({
          status: 'in_review',
          isPublished: false,
          isActive: false,
          updatedAt: now,
        })
        .where(eq(curriculumStagingChapters.draftId, draftId))
        .run();

      const nextSummary = { ...existingSummary };
      delete nextSummary.publishRollbackState;
      nextSummary.lastUnpublishedAt = now;

      await tx
        .update(curriculumStagingDrafts)
        .set({
          status: 'in_review',
          isPublished: false,
          isActive: false,
          publishedAt: null,
          summaryJson: JSON.stringify(nextSummary),
          updatedAt: now,
        })
        .where(eq(curriculumStagingDrafts.id, draftId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'curriculum_staging.draft_unpublished',
          targetType: 'curriculum_staging_draft',
          targetId: draftId,
          metadataJson: JSON.stringify({
            studyYear: draft.studyYear,
            deactivatedModulesCount,
            deactivatedChaptersCount,
            deactivatedResourcesCount,
            restoredDemoModuleCodes,
            unpublishedAt: now,
          }),
          createdAt: now,
        })
        .run();
    });

    return {
      unpublished: true,
      draft: await this.getDraftDetail(draftId),
      unpublishSummary: {
        deactivatedModulesCount,
        deactivatedChaptersCount,
        deactivatedResourcesCount,
        restoredDemoModuleCodes,
      },
    };
  }
}
