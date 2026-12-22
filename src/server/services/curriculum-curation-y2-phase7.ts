import type { SemesterStatus } from './curriculum-service';
import type { Phase6ManifestOperation } from './curriculum-curation-y2-phase6';

export const PHASE7_MANIFEST_KEY = 'phase7-y2-annual-semesters';
export const PHASE7_MANIFEST_PHASE = 'phase7_annual_semesters';

export const PHASE7_SEMESTER_EVIDENCE_NOTE =
  'Confirmed annual (Annuel) per Algerian Year 2 Pharmacy curriculum (Badji Mokhtar University, Annaba) by project owner; Anglais confirmed S1.';

export const PHASE7_S1_MODULE_KEYS = ['anglais'] as const;

export const PHASE7_ANNUAL_MODULE_KEYS = [
  'biochimie',
  'biophysique',
  'botanique',
  'chimie analytique',
  'chimie minerale',
  'culture generale',
  'genetique',
  'physiopathologie',
] as const;

export interface Phase7ModuleSemesterInput {
  id: string;
  normalizedKey: string;
  proposedCode: string;
  titleFr: string;
  semester: number | null;
  semesterStatus: SemesterStatus;
  semesterEvidenceNote: string;
}

export interface Phase7ModuleSemesterSnapshotItem {
  stagingModuleId: string;
  normalizedKey: string;
  proposedCode: string;
  semester: number | null;
  semesterStatus: SemesterStatus;
  semesterEvidenceNote: string;
}

export interface Phase7ModuleSemesterUpdateSpec {
  id: string;
  normalizedKey: string;
  proposedCode: string;
  semester: number | null;
  semesterStatus: SemesterStatus;
  semesterEvidenceNote: string;
}

export interface Phase7AnnualSemestersComputationResult {
  beforeSnapshot: {
    draftId: string;
    capturedAt: string;
    moduleSemesters: Phase7ModuleSemesterSnapshotItem[];
    chapters: [];
    createdNewChapterIds: [];
    createdResourceIds: [];
  };
  moduleUpdates: Phase7ModuleSemesterUpdateSpec[];
  operations: Phase6ManifestOperation[];
  summary: {
    phase: string;
    manifestKey: string;
    s1ModulesCount: number;
    annualModulesCount: number;
    unconfirmedModulesCount: number;
    updatedModulesCount: number;
    updatedModuleCodes: string[];
    preservedS1ModuleCodes: string[];
    provenanceNote: string;
  };
}

export function buildPhase7AnnualSemestersUpdate(params: {
  draftId: string;
  modules: Phase7ModuleSemesterInput[];
  capturedAt?: string;
}): Phase7AnnualSemestersComputationResult {
  const { draftId, modules, capturedAt = new Date().toISOString() } = params;

  const annualKeySet = new Set<string>(PHASE7_ANNUAL_MODULE_KEYS);
  const s1KeySet = new Set<string>(PHASE7_S1_MODULE_KEYS);

  const moduleSemestersSnapshot: Phase7ModuleSemesterSnapshotItem[] = modules.map((m) => ({
    stagingModuleId: m.id,
    normalizedKey: m.normalizedKey,
    proposedCode: m.proposedCode,
    semester: m.semester ?? null,
    semesterStatus: m.semesterStatus,
    semesterEvidenceNote: m.semesterEvidenceNote ?? '',
  }));

  const moduleUpdates: Phase7ModuleSemesterUpdateSpec[] = [];
  const operations: Phase6ManifestOperation[] = [];
  const updatedModuleCodes: string[] = [];
  const preservedS1ModuleCodes: string[] = [];

  for (const mod of modules) {
    if (s1KeySet.has(mod.normalizedKey)) {
      preservedS1ModuleCodes.push(mod.proposedCode);
      continue;
    }

    if (!annualKeySet.has(mod.normalizedKey)) {
      continue;
    }

    const afterNote = PHASE7_SEMESTER_EVIDENCE_NOTE;
    moduleUpdates.push({
      id: mod.id,
      normalizedKey: mod.normalizedKey,
      proposedCode: mod.proposedCode,
      semester: null,
      semesterStatus: 'annual',
      semesterEvidenceNote: afterNote,
    });
    updatedModuleCodes.push(mod.proposedCode);

    operations.push({
      moduleKey: mod.normalizedKey,
      opType: 'set_module_semester',
      targetChapterId: mod.id,
      targetSlug: mod.proposedCode,
      details: `${mod.proposedCode} (${mod.titleFr}): ${mod.semesterStatus} -> annual (Annuel). ${afterNote}`,
      before: {
        semester: mod.semester ?? null,
        semesterStatus: mod.semesterStatus,
        semesterEvidenceNote: mod.semesterEvidenceNote ?? '',
      },
      after: {
        semester: null,
        semesterStatus: 'annual',
        semesterEvidenceNote: afterNote,
      },
    });
  }

  return {
    beforeSnapshot: {
      draftId,
      capturedAt,
      moduleSemesters: moduleSemestersSnapshot,
      chapters: [],
      createdNewChapterIds: [],
      createdResourceIds: [],
    },
    moduleUpdates,
    operations,
    summary: {
      phase: PHASE7_MANIFEST_PHASE,
      manifestKey: PHASE7_MANIFEST_KEY,
      s1ModulesCount: preservedS1ModuleCodes.length,
      annualModulesCount: moduleUpdates.length,
      unconfirmedModulesCount: 0,
      updatedModulesCount: moduleUpdates.length,
      updatedModuleCodes,
      preservedS1ModuleCodes,
      provenanceNote: PHASE7_SEMESTER_EVIDENCE_NOTE,
    },
  };
}
