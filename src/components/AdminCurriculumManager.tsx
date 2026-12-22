import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Edit2,
  ExternalLink,
  FileUp,
  FolderTree,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField, TextArea } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import { QuestionSourceTriagePanel } from './QuestionSourceTriagePanel';
import {
  apiFetch,
  ApiClientError,
  type ChapterItem,
  type CurriculumImportApplyResult,
  type CurriculumImportBatchItem,
  type CurriculumImportPreviewResult,
  type ModuleItem,
  type SemesterStatus,
  type StagingDraftDetailItem,
  type StagingDraftSummaryItem,
  type UniversityItem,
  type VerificationStatus,
} from '../lib/api';
import {
  formatModuleSemesterLabel,
  getChapterDisplayTitle,
  getModuleDisplayTitle,
  getModuleSecondaryTitle,
  matchesModuleSemesterFilter,
  resolveModuleSemesterStatus,
} from '../lib/curriculumDisplay';
import {
  auditPhase6ManifestReversibility,
  computeStagingDraftStats,
  computeStagingModuleStats,
  resolveMergedChapterDestinations,
  type ManifestOperationReversibilityGap,
} from '../lib/stagingStats';

interface AdminCurriculumManagerProps {
  universities: UniversityItem[];
  onCurriculumChanged: () => Promise<void>;
  onNavigateToReviewQueue?: () => void;
}

const BLANK_CSV_TEMPLATE =
  'universityCode,studyYear,semester,moduleCode,officialCode,officialName,titleFr,titleAr,coefficient,sourceReference,sourceUrl,chapterSlug,chapterTitleFr,chapterTitleAr,subchapterSlug,subchapterTitleFr,subchapterTitleAr\n';

const BLANK_JSON_TEMPLATE = JSON.stringify(
  {
    universityCode: '',
    sourceReference: '',
    sourceUrl: '',
    modules: [
      {
        studyYear: 1,
        semester: 1,
        moduleCode: '',
        officialCode: '',
        officialName: '',
        titleFr: '',
        titleAr: '',
        coefficient: null,
        chapters: [
          {
            slug: '',
            titleFr: '',
            titleAr: '',
            subchapters: [
              {
                slug: '',
                titleFr: '',
                titleAr: '',
              },
            ],
          },
        ],
      },
    ],
  },
  null,
  2
);

export function AdminCurriculumManager({
  universities,
  onCurriculumChanged,
  onNavigateToReviewQueue,
}: AdminCurriculumManagerProps) {
  const { locale, t } = useI18n();
  const [subtab, setSubtab] = useState<'directory' | 'import' | 'staging' | 'questionSources'>(
    'directory'
  );

  const [modules, setModules] = useState<ModuleItem[]>([]);
  const [batches, setBatches] = useState<CurriculumImportBatchItem[]>([]);
  const [stagingDrafts, setStagingDrafts] = useState<StagingDraftSummaryItem[]>([]);
  const [selectedDraftId, setSelectedDraftId] = useState<string>('');
  const [selectedDraftDetail, setSelectedDraftDetail] = useState<StagingDraftDetailItem | null>(null);
  const [stagingLoading, setStagingLoading] = useState(false);
  const [stagingActionBusy, setStagingActionBusy] = useState(false);
  const [showSupersededStaging, setShowSupersededStaging] = useState(true);
  const [expandedStagingModules, setExpandedStagingModules] = useState<Record<string, boolean>>({});
  const [collapsedStagingParents, setCollapsedStagingParents] = useState<Record<string, boolean>>({});
  const [stagingModuleViewFilter, setStagingModuleViewFilter] = useState<
    Record<string, 'all' | 'hierarchy' | 'flagged' | 'historical'>
  >({});
  const [highlightedStagingChapterId, setHighlightedStagingChapterId] = useState<string | null>(null);
  const [expandedManifestOps, setExpandedManifestOps] = useState<Record<string, boolean>>({});
  const [manifestOpModuleFilter, setManifestOpModuleFilter] = useState<Record<string, string>>({});
  const [publishDialogOpen, setPublishDialogOpen] = useState(false);
  const [unpublishDialogOpen, setUnpublishDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Filters
  const [yearFilter, setYearFilter] = useState<number | 'all'>('all');
  const [semesterFilter, setSemesterFilter] = useState<'all' | '1' | '2' | SemesterStatus>('all');
  const [universityFilter, setUniversityFilter] = useState<string>('all');
  const [originFilter, setOriginFilter] = useState<'all' | 'official' | 'demo'>('all');
  const [statusFilter, setStatusFilter] = useState<VerificationStatus | 'all'>('all');

  // Module dialog state
  const [modDialogOpen, setModDialogOpen] = useState(false);
  const [editingMod, setEditingMod] = useState<ModuleItem | null>(null);
  const [modCode, setModCode] = useState('');
  const [modOfficialCode, setModOfficialCode] = useState('');
  const [modOfficialName, setModOfficialName] = useState('');
  const [modYear, setModYear] = useState('1');
  const [modSemesterStatus, setModSemesterStatus] = useState<SemesterStatus>('s1');
  const [modSemesterEvidenceNote, setModSemesterEvidenceNote] = useState('');
  const [modCoeff, setModCoeff] = useState('');
  const [modUniversityId, setModUniversityId] = useState('');
  const [modTitleFr, setModTitleFr] = useState('');
  const [modTitleAr, setModTitleAr] = useState('');
  const [modDescFr, setModDescFr] = useState('');
  const [modDescAr, setModDescAr] = useState('');
  const [modSourceRef, setModSourceRef] = useState('');
  const [modSourceUrl, setModSourceUrl] = useState('');

  // Chapter / Subchapter create & edit dialog state
  const [chapDialogOpen, setChapDialogOpen] = useState(false);
  const [chapTargetModule, setChapTargetModule] = useState<ModuleItem | null>(null);
  const [editingChap, setEditingChap] = useState<ChapterItem | null>(null);
  const [chapParentId, setChapParentId] = useState('');
  const [chapSlug, setChapSlug] = useState('');
  const [chapOfficialCode, setChapOfficialCode] = useState('');
  const [chapSortOrder, setChapSortOrder] = useState('0');
  const [chapTitleFr, setChapTitleFr] = useState('');
  const [chapTitleAr, setChapTitleAr] = useState('');
  const [chapSummaryFr, setChapSummaryFr] = useState('');
  const [chapSummaryAr, setChapSummaryAr] = useState('');
  const [chapSourceRef, setChapSourceRef] = useState('');

  // Review / Verification dialog state
  const [reviewTarget, setReviewTarget] = useState<{
    entityType: 'module' | 'chapter';
    entityId: string;
    label: string;
    currentStatus: VerificationStatus;
    sourceReference: string;
    sourceUrl: string;
    verificationNote: string;
  } | null>(null);
  const [reviewSourceRef, setReviewSourceRef] = useState('');
  const [reviewSourceUrl, setReviewSourceUrl] = useState('');
  const [reviewNote, setReviewNote] = useState('');

  // Import state
  const [importFormat, setImportFormat] = useState<'csv' | 'json'>('csv');
  const [importDefaultUniversityId, setImportDefaultUniversityId] = useState('');
  const [importSourceRef, setImportSourceRef] = useState('');
  const [importSourceUrl, setImportSourceUrl] = useState('');
  const [importContent, setImportContent] = useState('');
  const [previewResult, setPreviewResult] = useState<CurriculumImportPreviewResult | null>(null);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Rollback confirm dialog state
  const [rollbackTarget, setRollbackTarget] = useState<CurriculumImportBatchItem | null>(null);
  const [rollbackReason, setRollbackReason] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [modRes, batchRes, stagingRes] = await Promise.all([
        apiFetch<{ modules: ModuleItem[] }>('/api/curriculum/modules?includeInactive=true'),
        apiFetch<{ batches: CurriculumImportBatchItem[] }>(
          '/api/admin/curriculum/import/batches'
        ),
        apiFetch<{ drafts: StagingDraftSummaryItem[] }>('/api/admin/curriculum-staging'),
      ]);
      setModules(modRes.modules);
      setBatches(batchRes.batches);
      setStagingDrafts(stagingRes.drafts);
      if (stagingRes.drafts.length > 0) {
        setSelectedDraftId((prev) =>
          prev && stagingRes.drafts.some((d) => d.id === prev) ? prev : stagingRes.drafts[0]!.id
        );
      } else {
        setSelectedDraftId('');
        setSelectedDraftDetail(null);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Failed to load curriculum directory'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const refreshStagingDetail = useCallback(async (draftId: string) => {
    setStagingLoading(true);
    try {
      const [detailRes, listRes] = await Promise.all([
        apiFetch<{ draft: StagingDraftDetailItem }>(`/api/admin/curriculum-staging/${draftId}`),
        apiFetch<{ drafts: StagingDraftSummaryItem[] }>('/api/admin/curriculum-staging'),
      ]);
      setSelectedDraftDetail(detailRes.draft);
      setStagingDrafts(listRes.drafts);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Failed to load staging draft details'
      );
    } finally {
      setStagingLoading(false);
    }
  }, []);

  useEffect(() => {
    if (subtab !== 'staging' || !selectedDraftId) return;
    let active = true;
    setStagingLoading(true);
    apiFetch<{ draft: StagingDraftDetailItem }>(`/api/admin/curriculum-staging/${selectedDraftId}`)
      .then((res) => {
        if (active) setSelectedDraftDetail(res.draft);
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(
            err instanceof ApiClientError ? err.message : 'Failed to load staging draft details'
          );
        }
      })
      .finally(() => {
        if (active) setStagingLoading(false);
      });
    return () => {
      active = false;
    };
  }, [subtab, selectedDraftId]);

  async function handleApplyPhase6Curation(draftId: string) {
    setErrorMsg(null);
    setNoticeMsg(null);
    setStagingActionBusy(true);
    try {
      const res = await apiFetch<{ draft: StagingDraftDetailItem }>(
        `/api/admin/curriculum-staging/${draftId}/apply-phase6`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setSelectedDraftDetail(res.draft);
      await refreshStagingDetail(draftId);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Phase 6 curation failed');
    } finally {
      setStagingActionBusy(false);
    }
  }

  async function handleApplyPhase6_2Curation(draftId: string) {
    setErrorMsg(null);
    setNoticeMsg(null);
    setStagingActionBusy(true);
    try {
      const res = await apiFetch<{ draft: StagingDraftDetailItem }>(
        `/api/admin/curriculum-staging/${draftId}/apply-phase6-2`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setSelectedDraftDetail(res.draft);
      await refreshStagingDetail(draftId);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Phase 6.2 manual review failed');
    } finally {
      setStagingActionBusy(false);
    }
  }

  async function handleApplyPhase6_3Curation(draftId: string) {
    setErrorMsg(null);
    setNoticeMsg(null);
    setStagingActionBusy(true);
    try {
      const res = await apiFetch<{ draft: StagingDraftDetailItem }>(
        `/api/admin/curriculum-staging/${draftId}/apply-phase6-3`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setSelectedDraftDetail(res.draft);
      await refreshStagingDetail(draftId);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Phase 6.3 manual review failed');
    } finally {
      setStagingActionBusy(false);
    }
  }

  async function handleRevertStagingManifest(draftId: string, manifestId: string) {
    setErrorMsg(null);
    setNoticeMsg(null);
    setStagingActionBusy(true);
    try {
      const res = await apiFetch<{ draft: StagingDraftDetailItem }>(
        `/api/admin/curriculum-staging/${draftId}/manifests/${manifestId}/revert`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setSelectedDraftDetail(res.draft);
      await refreshStagingDetail(draftId);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Manifest revert failed');
    } finally {
      setStagingActionBusy(false);
    }
  }

  async function handleApplyPhase7Semesters(draftId: string) {
    setErrorMsg(null);
    setNoticeMsg(null);
    setStagingActionBusy(true);
    try {
      const res = await apiFetch<{ draft: StagingDraftDetailItem }>(
        `/api/admin/curriculum-staging/${draftId}/apply-phase7`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setSelectedDraftDetail(res.draft);
      await refreshStagingDetail(draftId);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Phase 7 semester update failed');
    } finally {
      setStagingActionBusy(false);
    }
  }

  async function handleConfirmPublishDraft() {
    if (!selectedDraftDetail) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    setStagingActionBusy(true);
    try {
      const res = await apiFetch<{
        published: boolean;
        draft: StagingDraftDetailItem;
        publishSummary: {
          promotedModulesCount: number;
          promotedChaptersCount: number;
          promotedResourcesCount: number;
        };
      }>(`/api/admin/curriculum-staging/${selectedDraftDetail.id}/publish`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setPublishDialogOpen(false);
      setSelectedDraftDetail(res.draft);
      setNoticeMsg(
        t('admin.stagingPublishedNotice', {
          modules: res.publishSummary.promotedModulesCount,
          chapters: res.publishSummary.promotedChaptersCount,
          resources: res.publishSummary.promotedResourcesCount,
        })
      );
      await refreshStagingDetail(selectedDraftDetail.id);
      await loadData();
      await onCurriculumChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Staging publish failed');
    } finally {
      setStagingActionBusy(false);
    }
  }

  async function handleConfirmUnpublishDraft() {
    if (!selectedDraftDetail) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    setStagingActionBusy(true);
    try {
      const res = await apiFetch<{
        unpublished: boolean;
        draft: StagingDraftDetailItem;
      }>(`/api/admin/curriculum-staging/${selectedDraftDetail.id}/unpublish`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setUnpublishDialogOpen(false);
      setSelectedDraftDetail(res.draft);
      setNoticeMsg(t('admin.stagingUnpublishedNotice'));
      await refreshStagingDetail(selectedDraftDetail.id);
      await loadData();
      await onCurriculumChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Staging unpublish failed');
    } finally {
      setStagingActionBusy(false);
    }
  }

  const readinessStats = useMemo(() => {
    const official = modules.filter((m) => !m.isDemoSeed);
    const verified = official.filter((m) => m.verificationStatus === 'verified');
    const demo = modules.filter((m) => m.isDemoSeed);
    return {
      officialCount: official.length,
      verifiedCount: verified.length,
      demoCount: demo.length,
    };
  }, [modules]);

  const visibleModules = useMemo(() => {
    return modules.filter((m) => {
      if (yearFilter !== 'all' && m.studyYear !== yearFilter) return false;
      if (!matchesModuleSemesterFilter(m, semesterFilter)) return false;
      if (universityFilter === 'common_core' && m.universityId !== null) return false;
      if (
        universityFilter !== 'all' &&
        universityFilter !== 'common_core' &&
        m.universityId !== universityFilter
      ) {
        return false;
      }
      if (originFilter === 'official' && m.isDemoSeed) return false;
      if (originFilter === 'demo' && !m.isDemoSeed) return false;
      if (statusFilter !== 'all' && m.verificationStatus !== statusFilter) return false;
      return true;
    });
  }, [modules, yearFilter, semesterFilter, universityFilter, originFilter, statusFilter]);

  function verificationLabel(status: VerificationStatus): string {
    switch (status) {
      case 'verified':
        return t('common.verificationVerified');
      case 'in_review':
        return t('common.verificationInReview');
      case 'rejected':
        return t('common.verificationRejected');
      default:
        return t('common.verificationDraft');
    }
  }

  function verificationToneClass(status: VerificationStatus): string {
    switch (status) {
      case 'verified':
        return 'text-[var(--ph-primary)] font-medium';
      case 'rejected':
        return 'text-[var(--ph-danger)] font-medium';
      case 'in_review':
        return 'text-[var(--ph-accent)] font-medium';
      default:
        return 'text-[var(--ph-text-subtle)]';
    }
  }

  function openCreateModule() {
    setEditingMod(null);
    setModCode('');
    setModOfficialCode('');
    setModOfficialName('');
    setModYear(yearFilter === 'all' ? '1' : String(yearFilter));
    setModSemesterStatus(
      semesterFilter === '2' || semesterFilter === 's2'
        ? 's2'
        : semesterFilter === 'annual'
          ? 'annual'
          : semesterFilter === 'unconfirmed'
            ? 'unconfirmed'
            : 's1'
    );
    setModSemesterEvidenceNote('');
    setModCoeff('');
    setModUniversityId(
      universityFilter !== 'all' && universityFilter !== 'common_core' ? universityFilter : ''
    );
    setModTitleFr('');
    setModTitleAr('');
    setModDescFr('');
    setModDescAr('');
    setModSourceRef('');
    setModSourceUrl('');
    setModDialogOpen(true);
  }

  function openEditModule(mod: ModuleItem) {
    setEditingMod(mod);
    setModCode(mod.code);
    setModOfficialCode(mod.officialCode ?? '');
    setModOfficialName(mod.officialName ?? '');
    setModYear(String(mod.studyYear));
    setModSemesterStatus(resolveModuleSemesterStatus(mod));
    setModSemesterEvidenceNote(mod.semesterEvidenceNote ?? '');
    setModCoeff(mod.coefficient !== null ? String(mod.coefficient) : '');
    setModUniversityId(mod.universityId ?? '');
    setModTitleFr(mod.titleFr);
    setModTitleAr(mod.titleAr);
    setModDescFr(mod.descriptionFr);
    setModDescAr(mod.descriptionAr);
    setModSourceRef(mod.sourceReference ?? '');
    setModSourceUrl(mod.sourceUrl ?? '');
    setModDialogOpen(true);
  }

  async function handleSaveModule(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const trimmedCoeff = modCoeff.trim();
      const coeffValue = trimmedCoeff === '' ? null : Number(trimmedCoeff);
      const payload: Record<string, unknown> = {
        code: modCode.trim().toUpperCase(),
        officialCode: modOfficialCode.trim() || null,
        officialName: modOfficialName.trim(),
        studyYear: Number(modYear),
        semesterStatus: modSemesterStatus,
        semesterEvidenceNote: modSemesterEvidenceNote.trim(),
        semester: modSemesterStatus === 's2' ? 2 : modSemesterStatus === 's1' ? 1 : null,
        coefficient: coeffValue,
        titleFr: modTitleFr.trim(),
        titleAr: modTitleAr.trim(),
        descriptionFr: modDescFr.trim(),
        descriptionAr: modDescAr.trim(),
        sourceReference: modSourceRef.trim(),
        sourceUrl: modSourceUrl.trim() || null,
      };
      if (!editingMod?.isDemoSeed) {
        payload.universityId = modUniversityId || null;
      }
      if (editingMod) {
        await apiFetch(`/api/admin/modules/${editingMod.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/admin/modules', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setModDialogOpen(false);
      await loadData();
      await onCurriculumChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Module save failed');
    }
  }

  async function handleDeleteModule(moduleId: string) {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await apiFetch(`/api/admin/modules/${moduleId}`, { method: 'DELETE' });
      await loadData();
      await onCurriculumChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Module delete failed');
    }
  }

  function openCreateChapter(mod: ModuleItem, parentChapterId: string | null = null) {
    setChapTargetModule(mod);
    setEditingChap(null);
    setChapParentId(parentChapterId ?? '');
    setChapSlug('');
    setChapOfficialCode('');
    setChapSortOrder('0');
    setChapTitleFr('');
    setChapTitleAr('');
    setChapSummaryFr('');
    setChapSummaryAr('');
    setChapSourceRef(mod.sourceReference ?? '');
    setChapDialogOpen(true);
  }

  function openEditChapter(mod: ModuleItem, chap: ChapterItem) {
    setChapTargetModule(mod);
    setEditingChap(chap);
    setChapParentId(chap.parentChapterId ?? '');
    setChapSlug(chap.slug);
    setChapOfficialCode(chap.officialCode ?? '');
    setChapSortOrder(String(chap.sortOrder ?? 0));
    setChapTitleFr(chap.titleFr);
    setChapTitleAr(chap.titleAr);
    setChapSummaryFr(chap.summaryFr);
    setChapSummaryAr(chap.summaryAr);
    setChapSourceRef(chap.sourceReference ?? '');
    setChapDialogOpen(true);
  }

  async function handleSaveChapter(e: React.FormEvent) {
    e.preventDefault();
    if (!chapTargetModule) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const payload = {
        moduleId: chapTargetModule.id,
        parentChapterId: chapParentId || null,
        slug: chapSlug.trim().toLowerCase(),
        officialCode: chapOfficialCode.trim() || null,
        sortOrder: Number(chapSortOrder) || 0,
        titleFr: chapTitleFr.trim(),
        titleAr: chapTitleAr.trim(),
        summaryFr: chapSummaryFr.trim(),
        summaryAr: chapSummaryAr.trim(),
        sourceReference: chapSourceRef.trim(),
      };
      if (editingChap) {
        await apiFetch(`/api/admin/chapters/${editingChap.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/admin/chapters', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setChapDialogOpen(false);
      await loadData();
      await onCurriculumChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Chapter save failed');
    }
  }

  async function handleDeleteChapter(chapterId: string) {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await apiFetch(`/api/admin/chapters/${chapterId}`, { method: 'DELETE' });
      await loadData();
      await onCurriculumChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Chapter delete failed');
    }
  }

  function openReviewModule(mod: ModuleItem) {
    setReviewTarget({
      entityType: 'module',
      entityId: mod.id,
      label: `${mod.officialCode ?? mod.code} — ${getModuleDisplayTitle(mod, locale)}`,
      currentStatus: mod.verificationStatus,
      sourceReference: mod.sourceReference ?? '',
      sourceUrl: mod.sourceUrl ?? '',
      verificationNote: mod.verificationNote ?? '',
    });
    setReviewSourceRef(mod.sourceReference ?? '');
    setReviewSourceUrl(mod.sourceUrl ?? '');
    setReviewNote(mod.verificationNote ?? '');
  }

  function openReviewChapter(chap: ChapterItem) {
    setReviewTarget({
      entityType: 'chapter',
      entityId: chap.id,
      label: `${chap.officialCode ?? chap.slug} — ${getChapterDisplayTitle(chap, locale)}`,
      currentStatus: chap.verificationStatus,
      sourceReference: chap.sourceReference ?? '',
      sourceUrl: '',
      verificationNote: chap.verificationNote ?? '',
    });
    setReviewSourceRef(chap.sourceReference ?? '');
    setReviewSourceUrl('');
    setReviewNote(chap.verificationNote ?? '');
  }

  async function handleReviewDecision(decision: 'approve' | 'send_to_review' | 'reject') {
    if (!reviewTarget) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await apiFetch('/api/admin/curriculum/review', {
        method: 'POST',
        body: JSON.stringify({
          entityType: reviewTarget.entityType,
          entityId: reviewTarget.entityId,
          decision,
          sourceReference: reviewSourceRef.trim() || undefined,
          sourceUrl: reviewSourceUrl.trim() || null,
          verificationNote: reviewNote.trim() || undefined,
        }),
      });
      setReviewTarget(null);
      await loadData();
      await onCurriculumChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Review update failed');
    }
  }

  function handleLoadBlankTemplate() {
    setPreviewResult(null);
    if (importFormat === 'csv') {
      setImportContent(BLANK_CSV_TEMPLATE);
    } else {
      setImportContent(BLANK_JSON_TEMPLATE);
    }
  }

  function handleUploadFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.json')) {
      setImportFormat('json');
    } else if (lower.endsWith('.csv')) {
      setImportFormat('csv');
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportContent(reader.result);
        setPreviewResult(null);
      }
    };
    reader.readAsText(file);
  }

  async function handlePreviewImport() {
    setErrorMsg(null);
    setNoticeMsg(null);
    setImporting(true);
    try {
      const result = await apiFetch<CurriculumImportPreviewResult>(
        '/api/admin/curriculum/import/preview',
        {
          method: 'POST',
          body: JSON.stringify({
            format: importFormat,
            content: importContent,
            universityId: importDefaultUniversityId || null,
            sourceReference: importSourceRef.trim() || undefined,
            sourceUrl: importSourceUrl.trim() || null,
          }),
        }
      );
      setPreviewResult(result);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Import preview failed');
    } finally {
      setImporting(false);
    }
  }

  async function handleApplyImport() {
    setErrorMsg(null);
    setNoticeMsg(null);
    setImporting(true);
    try {
      const result = await apiFetch<CurriculumImportApplyResult>(
        '/api/admin/curriculum/import/apply',
        {
          method: 'POST',
          body: JSON.stringify({
            format: importFormat,
            content: importContent,
            universityId: importDefaultUniversityId || null,
            sourceReference: importSourceRef.trim() || undefined,
            sourceUrl: importSourceUrl.trim() || null,
          }),
        }
      );
      setPreviewResult(result);
      setNoticeMsg(
        `${result.batch.createdModulesCount} module(s), ${result.batch.createdChaptersCount} chapter(s), ${result.batch.createdSubchaptersCount} subchapter(s) staged (in_review).`
      );
      await loadData();
      await onCurriculumChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Import apply failed');
    } finally {
      setImporting(false);
    }
  }

  async function handleApproveBatch(batchId: string) {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await apiFetch(`/api/admin/curriculum/import/batches/${batchId}/approve`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await loadData();
      await onCurriculumChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Batch approval failed');
    }
  }

  async function handleConfirmRollback(e: React.FormEvent) {
    e.preventDefault();
    if (!rollbackTarget) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await apiFetch(`/api/admin/curriculum/import/batches/${rollbackTarget.id}/rollback`, {
        method: 'POST',
        body: JSON.stringify({ reason: rollbackReason.trim() }),
      });
      setRollbackTarget(null);
      setRollbackReason('');
      await loadData();
      await onCurriculumChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Batch rollback failed');
    }
  }

  const editingChapHasSubchapters = Boolean(
    editingChap?.subchapters && editingChap.subchapters.length > 0
  );
  const availableParentChapters = useMemo(() => {
    if (!chapTargetModule) return [];
    return chapTargetModule.chapters.filter((c) => c.id !== editingChap?.id);
  }, [chapTargetModule, editingChap]);

  return (
    <div className="space-y-5">
      {/* Honest Readiness Banner */}
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-2">
        <div className="flex flex-col gap-3">
          <div>
            <h2 className="text-base font-semibold">{t('admin.currReadinessBannerTitle')}</h2>
            <p className="text-xs font-mono-tabular text-[var(--ph-text-muted)] mt-1">
              {t('admin.currReadinessOfficialCount', {
                count: readinessStats.officialCount,
                verified: readinessStats.verifiedCount,
                demo: readinessStats.demoCount,
              })}
            </p>
          </div>
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)] self-start">
            <button
              type="button"
              onClick={() => setSubtab('directory')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                subtab === 'directory'
                  ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                  : 'text-[var(--ph-text-muted)]'
              }`}
            >
              {t('admin.currSubtabDirectory')}
            </button>
            <button
              type="button"
              onClick={() => setSubtab('staging')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                subtab === 'staging'
                  ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                  : 'text-[var(--ph-text-muted)]'
              }`}
            >
              {t('admin.currSubtabStaging')} ({stagingDrafts.length})
            </button>
            <button
              type="button"
              onClick={() => setSubtab('import')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                subtab === 'import'
                  ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                  : 'text-[var(--ph-text-muted)]'
              }`}
            >
              {t('admin.currSubtabImport')}
            </button>
            <button
              type="button"
              onClick={() => setSubtab('questionSources')}
              data-testid="curr-subtab-question-sources"
              className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                subtab === 'questionSources'
                  ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                  : 'text-[var(--ph-text-muted)]'
              }`}
            >
              {t('admin.currSubtabQuestionSources')}
            </button>
          </div>
        </div>
        {readinessStats.officialCount === 0 ? (
          <p className="text-xs text-[var(--ph-accent)] pt-1">{t('admin.currNoSourceWarning')}</p>
        ) : null}
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      {noticeMsg ? (
        <div
          role="status"
          className="rounded-lg border border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] px-4 py-3 text-sm text-[var(--ph-primary)]"
        >
          {noticeMsg}
        </div>
      ) : null}

      {subtab === 'directory' ? (
        <div className="space-y-5">
          {/* Filters & Actions */}
          <div className="flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)]">
                <button
                  type="button"
                  onClick={() => setYearFilter('all')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                    yearFilter === 'all'
                      ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                      : 'text-[var(--ph-text-muted)]'
                  }`}
                >
                  {t('common.allYears')}
                </button>
                {[1, 2, 3, 4, 5, 6].map((year) => (
                  <button
                    key={year}
                    type="button"
                    onClick={() => setYearFilter(year)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md tabular-nums cursor-pointer ${
                      yearFilter === year
                        ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                        : 'text-[var(--ph-text-muted)]'
                    }`}
                  >
                    {t('common.year')} {year}
                  </button>
                ))}
              </div>

              <Button onClick={openCreateModule}>
                <Plus className="w-4 h-4" />
                <span>{t('admin.addModule')}</span>
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <SelectField
                aria-label={t('common.semester')}
                value={semesterFilter}
                onChange={(e) =>
                  setSemesterFilter(e.target.value as 'all' | '1' | '2' | SemesterStatus)
                }
                className="h-9 text-xs"
              >
                <option value="all">{t('common.allSemesters')}</option>
                <option value="1">{t('common.semester')} 1</option>
                <option value="2">{t('common.semester')} 2</option>
                <option value="annual">{t('common.semesterAnnual')}</option>
                <option value="unconfirmed">{t('common.semesterUnconfirmed')}</option>
              </SelectField>

              <SelectField
                aria-label={t('admin.currUniversityFilterLabel')}
                value={universityFilter}
                onChange={(e) => setUniversityFilter(e.target.value)}
                className="h-9 text-xs"
              >
                <option value="all">{t('common.allUniversities')}</option>
                <option value="common_core">{t('common.commonCoreBadge')}</option>
                {universities.map((u) => (
                  <option key={u.id} value={u.id}>
                    {locale === 'ar' ? u.nameAr : u.nameFr}
                  </option>
                ))}
              </SelectField>

              <SelectField
                aria-label={t('admin.currOriginFilterLabel')}
                value={originFilter}
                onChange={(e) => setOriginFilter(e.target.value as 'all' | 'official' | 'demo')}
                className="h-9 text-xs"
              >
                <option value="all">{t('common.originAll')}</option>
                <option value="official">{t('common.originOfficial')}</option>
                <option value="demo">{t('common.originDemo')}</option>
              </SelectField>

              <SelectField
                aria-label={t('admin.currStatusFilterLabel')}
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as VerificationStatus | 'all')}
                className="h-9 text-xs"
              >
                <option value="all">{t('admin.statusAll')}</option>
                <option value="verified">{t('common.verificationVerified')}</option>
                <option value="in_review">{t('common.verificationInReview')}</option>
                <option value="draft">{t('common.verificationDraft')}</option>
                <option value="rejected">{t('common.verificationRejected')}</option>
              </SelectField>
            </div>
          </div>

          {loading ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
              {t('common.loading')}
            </div>
          ) : visibleModules.length === 0 ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
              {t('common.noResults')}
            </div>
          ) : (
            <div className="space-y-4">
              {visibleModules.map((mod) => {
                const secondaryTitle = getModuleSecondaryTitle(mod, locale);
                return (
                  <div
                    key={mod.id}
                    className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                      <div className="space-y-1.5 min-w-0">
                        <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                          <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                            {mod.officialCode ?? mod.code}
                          </span>
                          {mod.officialCode && mod.officialCode !== mod.code ? (
                            <span className="font-mono-tabular">({mod.code})</span>
                          ) : null}
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {t('common.year')} {mod.studyYear}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {formatModuleSemesterLabel(mod, t)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {mod.coefficient !== null
                              ? `${t('common.coefficient')} ${mod.coefficient}`
                              : t('common.coefficientUndocumented')}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {mod.universityId
                              ? locale === 'ar'
                                ? mod.universityNameAr
                                : mod.universityNameFr
                              : t('common.commonCoreBadge')}
                          </span>
                          <span aria-hidden="true">·</span>
                          {mod.isDemoSeed ? (
                            <span className="text-[var(--ph-accent)] font-medium">
                              DEMO · {t('common.demoBadge')}
                            </span>
                          ) : (
                            <span className={verificationToneClass(mod.verificationStatus)}>
                              {verificationLabel(mod.verificationStatus)}
                              {!mod.isActive ? ` (${t('admin.usersStatusInactive')})` : ''}
                            </span>
                          )}
                        </div>

                        <h3 className="text-base font-semibold">
                          {getModuleDisplayTitle(mod, locale)}
                        </h3>
                        {secondaryTitle ? (
                          <p className="text-xs text-[var(--ph-text-muted)]">{secondaryTitle}</p>
                        ) : null}
                        {mod.officialName &&
                        mod.officialName !== getModuleDisplayTitle(mod, locale) ? (
                          <p className="text-xs text-[var(--ph-text-subtle)]">
                            {t('admin.currOfficialName')}: {mod.officialName}
                          </p>
                        ) : null}

                        {mod.sourceReference || mod.verifiedAt ? (
                          <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2 pt-0.5">
                            {mod.sourceReference ? (
                              <span>
                                {t('common.sourceRefLabel')}: {mod.sourceReference}
                              </span>
                            ) : null}
                            {mod.sourceUrl ? (
                              <a
                                href={mod.sourceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[var(--ph-primary)] hover:underline"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>URL</span>
                              </a>
                            ) : null}
                            {mod.verifiedAt ? (
                              <span>
                                · {t('common.verifiedAtLabel')}:{' '}
                                <span className="font-mono-tabular">
                                  {mod.verifiedAt.slice(0, 10)}
                                </span>
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => openCreateChapter(mod, null)}
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{t('admin.addChapter')}</span>
                        </Button>
                        {!mod.isDemoSeed ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openReviewModule(mod)}
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>{t('admin.currReviewBtn')}</span>
                          </Button>
                        ) : null}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => openEditModule(mod)}
                          aria-label={`Edit ${mod.code}`}
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => handleDeleteModule(mod.id)}
                          aria-label={`Delete ${mod.code}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>

                    {mod.chapters.length > 0 ? (
                      <div className="border-t border-[var(--ph-border)] pt-3 space-y-2.5">
                        {mod.chapters.map((chap) => (
                          <div key={chap.id} className="space-y-1.5">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 py-1 text-sm">
                              <div className="min-w-0">
                                <span className="font-medium">
                                  {getChapterDisplayTitle(chap, locale)}
                                </span>
                                <span className="ms-2 text-xs font-mono-tabular text-[var(--ph-text-subtle)]">
                                  ({chap.officialCode ? `${chap.officialCode} · ` : ''}
                                  {chap.slug})
                                </span>
                                {!chap.isDemoSeed ? (
                                  <span
                                    className={`ms-2 text-xs ${verificationToneClass(chap.verificationStatus)}`}
                                  >
                                    · {verificationLabel(chap.verificationStatus)}
                                  </span>
                                ) : null}
                              </div>

                              <div className="flex flex-wrap items-center gap-2 shrink-0 text-xs">
                                <button
                                  type="button"
                                  onClick={() => openCreateChapter(mod, chap.id)}
                                  className="text-[var(--ph-primary)] hover:underline cursor-pointer"
                                >
                                  + {t('admin.currAddSubchapter')}
                                </button>
                                {!chap.isDemoSeed ? (
                                  <button
                                    type="button"
                                    onClick={() => openReviewChapter(chap)}
                                    className="text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] hover:underline cursor-pointer"
                                  >
                                    {t('admin.currReviewBtn')}
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  onClick={() => openEditChapter(mod, chap)}
                                  className="text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] hover:underline cursor-pointer"
                                >
                                  {t('common.edit')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteChapter(chap.id)}
                                  aria-label={`Delete chapter ${chap.slug}`}
                                  className="text-[var(--ph-danger)] hover:underline cursor-pointer"
                                >
                                  {t('common.delete')}
                                </button>
                              </div>
                            </div>

                            {chap.subchapters && chap.subchapters.length > 0 ? (
                              <div className="ps-5 border-s border-[var(--ph-border)] space-y-1">
                                {chap.subchapters.map((sub) => (
                                  <div
                                    key={sub.id}
                                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 py-0.5 text-xs"
                                  >
                                    <div className="min-w-0 text-[var(--ph-text-muted)]">
                                      <span className="font-medium text-[var(--ph-text)]">
                                        ↳ {getChapterDisplayTitle(sub, locale)}
                                      </span>
                                      <span className="ms-2 font-mono-tabular text-[var(--ph-text-subtle)]">
                                        ({sub.officialCode ? `${sub.officialCode} · ` : ''}
                                        {sub.slug})
                                      </span>
                                      {!sub.isDemoSeed ? (
                                        <span
                                          className={`ms-2 ${verificationToneClass(sub.verificationStatus)}`}
                                        >
                                          · {verificationLabel(sub.verificationStatus)}
                                        </span>
                                      ) : null}
                                    </div>
                                    <div className="flex items-center gap-2 shrink-0">
                                      {!sub.isDemoSeed ? (
                                        <button
                                          type="button"
                                          onClick={() => openReviewChapter(sub)}
                                          className="text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] hover:underline cursor-pointer"
                                        >
                                          {t('admin.currReviewBtn')}
                                        </button>
                                      ) : null}
                                      <button
                                        type="button"
                                        onClick={() => openEditChapter(mod, sub)}
                                        className="text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] hover:underline cursor-pointer"
                                      >
                                        {t('common.edit')}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteChapter(sub.id)}
                                        aria-label={`Delete subchapter ${sub.slug}`}
                                        className="text-[var(--ph-danger)] hover:underline cursor-pointer"
                                      >
                                        {t('common.delete')}
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : subtab === 'import' ? (
        /* CSV / JSON Import & Batches Sub-tab */
        <div className="space-y-6">
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label htmlFor="curr-imp-format" className="block text-xs font-medium mb-1">
                  {t('admin.currImportFormat')}
                </label>
                <SelectField
                  id="curr-imp-format"
                  value={importFormat}
                  onChange={(e) => {
                    setImportFormat(e.target.value as 'csv' | 'json');
                    setPreviewResult(null);
                  }}
                >
                  <option value="csv">CSV</option>
                  <option value="json">JSON</option>
                </SelectField>
              </div>
              <div>
                <label htmlFor="curr-imp-univ" className="block text-xs font-medium mb-1">
                  {t('admin.currImportDefaultUniv')}
                </label>
                <SelectField
                  id="curr-imp-univ"
                  value={importDefaultUniversityId}
                  onChange={(e) => {
                    setImportDefaultUniversityId(e.target.value);
                    setPreviewResult(null);
                  }}
                >
                  <option value="">{t('admin.universityCommonCoreOption')}</option>
                  {universities.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.code} — {locale === 'ar' ? u.nameAr : u.nameFr}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <label htmlFor="curr-imp-source" className="block text-xs font-medium mb-1">
                  {t('admin.currImportDefaultSource')}
                </label>
                <Input
                  id="curr-imp-source"
                  placeholder="Arrêté ministériel..."
                  value={importSourceRef}
                  onChange={(e) => {
                    setImportSourceRef(e.target.value);
                    setPreviewResult(null);
                  }}
                />
              </div>
              <div>
                <label htmlFor="curr-imp-url" className="block text-xs font-medium mb-1">
                  {t('admin.currImportDefaultUrl')}
                </label>
                <Input
                  id="curr-imp-url"
                  type="url"
                  placeholder="https://..."
                  value={importSourceUrl}
                  onChange={(e) => {
                    setImportSourceUrl(e.target.value);
                    setPreviewResult(null);
                  }}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.json,text/csv,application/json"
                onChange={handleUploadFile}
                className="hidden"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <FileUp className="w-4 h-4" />
                <span>{t('admin.currImportUploadBtn')}</span>
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={handleLoadBlankTemplate}>
                <FolderTree className="w-4 h-4" />
                <span>{t('admin.currImportTemplateBtn')}</span>
              </Button>
            </div>

            <div>
              <label htmlFor="curr-imp-content" className="block text-xs font-medium mb-1">
                {t('admin.currImportContent')}
              </label>
              <TextArea
                id="curr-imp-content"
                rows={9}
                className="font-mono text-xs"
                value={importContent}
                onChange={(e) => {
                  setImportContent(e.target.value);
                  setPreviewResult(null);
                }}
                placeholder={
                  importFormat === 'csv'
                    ? 'universityCode,studyYear,semester,moduleCode,officialName,titleFr,coefficient,sourceReference,...'
                    : '{"modules": [...]}'
                }
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                disabled={importing || !importContent.trim()}
                onClick={handlePreviewImport}
              >
                {t('admin.currImportPreviewBtn')}
              </Button>
              <Button
                type="button"
                disabled={importing || !previewResult || previewResult.validCount === 0}
                onClick={handleApplyImport}
              >
                {t('admin.currImportApplyBtn')}
              </Button>
            </div>

            {previewResult ? (
              <div className="border-t border-[var(--ph-border)] pt-4 space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3">
                    <p className="text-[11px] text-[var(--ph-text-muted)]">
                      {t('admin.currImportNewModules')}
                    </p>
                    <p className="mt-1 text-xl font-bold font-mono-tabular text-[var(--ph-primary)]">
                      {previewResult.summary.newModulesCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3">
                    <p className="text-[11px] text-[var(--ph-text-muted)]">
                      {t('admin.currImportNewChapters')}
                    </p>
                    <p className="mt-1 text-xl font-bold font-mono-tabular">
                      {previewResult.summary.newChaptersCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3">
                    <p className="text-[11px] text-[var(--ph-text-muted)]">
                      {t('admin.currImportNewSubchapters')}
                    </p>
                    <p className="mt-1 text-xl font-bold font-mono-tabular">
                      {previewResult.summary.newSubchaptersCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3">
                    <p className="text-[11px] text-[var(--ph-text-muted)]">
                      {t('admin.currImportDuplicates')}
                    </p>
                    <p className="mt-1 text-xl font-bold font-mono-tabular text-[var(--ph-accent)]">
                      {previewResult.duplicateCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3">
                    <p className="text-[11px] text-[var(--ph-text-muted)]">
                      {t('admin.currImportInvalid')}
                    </p>
                    <p className="mt-1 text-xl font-bold font-mono-tabular text-[var(--ph-danger)]">
                      {previewResult.invalidCount}
                    </p>
                  </div>
                </div>

                <div className="overflow-x-auto rounded-lg border border-[var(--ph-border)]">
                  <table className="w-full text-xs text-start">
                    <thead className="bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)]">
                      <tr>
                        <th className="px-3 py-2 text-start font-medium">#</th>
                        <th className="px-3 py-2 text-start font-medium">
                          {t('admin.colStatus')}
                        </th>
                        <th className="px-3 py-2 text-start font-medium">
                          {t('common.universityLabel')}
                        </th>
                        <th className="px-3 py-2 text-start font-medium">{t('admin.moduleCode')}</th>
                        <th className="px-3 py-2 text-start font-medium">
                          {t('common.chapters')} / {t('common.subchapters')}
                        </th>
                        <th className="px-3 py-2 text-start font-medium">
                          {t('common.sourceRefLabel')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--ph-border)]">
                      {previewResult.items.map((item) => (
                        <tr key={item.rowIndex}>
                          <td className="px-3 py-2 font-mono-tabular">{item.rowIndex}</td>
                          <td className="px-3 py-2">
                            <span
                              className={
                                item.status === 'valid'
                                  ? 'text-[var(--ph-primary)] font-medium'
                                  : item.status === 'duplicate'
                                    ? 'text-[var(--ph-accent)] font-medium'
                                    : 'text-[var(--ph-danger)] font-medium'
                              }
                            >
                              {item.status}
                              {item.duplicateReason ? ` (${item.duplicateReason})` : ''}
                            </span>
                            {item.errors.length > 0 ? (
                              <div className="text-[11px] text-[var(--ph-danger)] mt-0.5">
                                {item.errors.join(' · ')}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2 font-mono-tabular">
                            {item.universityCode ?? 'COMMON'} · Y{item.studyYear ?? '?'} S
                            {item.semester ?? '?'}
                          </td>
                          <td className="px-3 py-2">
                            <span className="font-mono-tabular font-medium">{item.moduleCode}</span>
                            {item.titleFr || item.officialName || item.titleAr ? (
                              <span className="ms-1.5 text-[var(--ph-text-muted)]">
                                {item.titleFr || item.officialName || item.titleAr}
                              </span>
                            ) : null}
                          </td>
                          <td className="px-3 py-2 text-[var(--ph-text-muted)]">
                            {item.chapterTitle || item.chapterSlug || '—'}
                            {item.subchapterTitle || item.subchapterSlug
                              ? ` → ${item.subchapterTitle || item.subchapterSlug}`
                              : ''}
                          </td>
                          <td className="px-3 py-2 text-[var(--ph-text-subtle)]">
                            {item.sourceReference || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </div>

          {/* Import Batches History & Rollback */}
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3">
            <h3 className="text-base font-semibold">{t('admin.currBatchesTitle')}</h3>
            {batches.length === 0 ? (
              <p className="text-sm text-[var(--ph-text-muted)]">{t('admin.currBatchEmpty')}</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-[var(--ph-border)]">
                <table className="w-full text-xs text-start">
                  <thead className="bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)]">
                    <tr>
                      <th className="px-3 py-2 text-start font-medium">ID</th>
                      <th className="px-3 py-2 text-start font-medium">
                        {t('admin.colTimestamp')}
                      </th>
                      <th className="px-3 py-2 text-start font-medium">
                        {t('common.sourceRefLabel')}
                      </th>
                      <th className="px-3 py-2 text-start font-medium">M / C / SC</th>
                      <th className="px-3 py-2 text-start font-medium">
                        {t('admin.colStatus')}
                      </th>
                      <th className="px-3 py-2 text-end font-medium">
                        {t('admin.colActions')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--ph-border)]">
                    {batches.map((b) => (
                      <tr key={b.id}>
                        <td className="px-3 py-2 font-mono-tabular">{b.id}</td>
                        <td className="px-3 py-2 font-mono-tabular text-[var(--ph-text-muted)]">
                          {b.createdAt.slice(0, 19).replace('T', ' ')}
                        </td>
                        <td className="px-3 py-2">{b.sourceReference || '—'}</td>
                        <td className="px-3 py-2 font-mono-tabular">
                          {b.createdModulesCount} / {b.createdChaptersCount} /{' '}
                          {b.createdSubchaptersCount}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={
                              b.status === 'applied'
                                ? 'text-[var(--ph-primary)] font-medium'
                                : 'text-[var(--ph-text-subtle)]'
                            }
                          >
                            {b.status === 'applied'
                              ? t('admin.currBatchStatusApplied')
                              : t('admin.currBatchStatusRolledBack')}
                          </span>
                          {b.rollbackReason ? (
                            <span className="ms-1 text-[var(--ph-text-subtle)]">
                              ({b.rollbackReason})
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 text-end">
                          {b.status === 'applied' ? (
                            <div className="inline-flex items-center gap-2">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => handleApproveBatch(b.id)}
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>{t('admin.currBatchApproveAll')}</span>
                              </Button>
                              <Button
                                type="button"
                                variant="danger"
                                size="sm"
                                onClick={() => {
                                  setRollbackTarget(b);
                                  setRollbackReason('');
                                }}
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>{t('admin.currBatchRollback')}</span>
                              </Button>
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {subtab === 'questionSources' ? (
        <QuestionSourceTriagePanel
          modules={modules}
          onNavigateToReviewQueue={onNavigateToReviewQueue}
          onQuestionsExtracted={onCurriculumChanged}
        />
      ) : null}

      {subtab === 'staging' ? (
        <div className="space-y-5">
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold">{t('admin.stagingTitle')}</h3>
                <p className="text-xs text-[var(--ph-text-muted)] mt-1">
                  {t('admin.stagingStatusUnpublished')} · {t('admin.stagingExtractionDeferred')}
                </p>
              </div>
              {stagingDrafts.length > 0 ? (
                <div className="w-full sm:w-96">
                  <SelectField
                    aria-label={t('admin.stagingSelectDraft')}
                    value={selectedDraftId}
                    onChange={(e) => setSelectedDraftId(e.target.value)}
                    className="h-9 text-xs"
                  >
                    {stagingDrafts.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.title} (
                        {t('admin.stagingDraftOptionSummary', {
                          modules: d.modulesCount,
                          active: d.activeChaptersCount,
                          total: d.chaptersCount,
                        })}
                        )
                      </option>
                    ))}
                  </SelectField>
                </div>
              ) : null}
            </div>

            {stagingDrafts.length === 0 ? (
              <p className="text-sm text-[var(--ph-text-muted)]">{t('admin.stagingEmpty')}</p>
            ) : stagingLoading || !selectedDraftDetail ? (
              <p className="text-sm text-[var(--ph-text-muted)]">{t('common.loading')}</p>
            ) : (
              <div className="space-y-5">
                {(() => {
                  const draftStats = computeStagingDraftStats(selectedDraftDetail);
                  const nonActiveTotal = draftStats.nonActiveChaptersCount;

                  const formatQualityFlag = (flag: string) => {
                    if (flag === 'scanned_pdf_review' || flag === 'ocr_required') {
                      return t('admin.stagingFlagOcr');
                    }
                    if (flag === 'html_stub_review') return t('admin.stagingFlagHtmlStub');
                    if (flag === 'unsupported_ppt') return t('admin.stagingFlagPpt');
                    if (flag === 'stub_easy_pdf_preserved') return t('admin.stagingFlagEasyStub');
                    if (flag === 'composite_cross_linked') return t('admin.stagingFlagComposite');
                    return flag;
                  };

                  const formatGapLabel = (gap: ManifestOperationReversibilityGap): string => {
                    if (gap === 'missing_inline_before_after') {
                      return locale === 'ar'
                        ? 'لا توجد بيانات قبل/بعد مدمجة'
                        : 'Aucune donnée avant/après sur l’opération';
                    }
                    if (gap === 'multi_or_asymmetric_target_id') {
                      return locale === 'ar'
                        ? 'معرف هدف واحد رغم تعدد الفصول المتأثرة'
                        : 'ID cible unique/asymétrique (plusieurs chapitres touchés)';
                    }
                    if (gap === 'missing_moved_file_ids') {
                      return locale === 'ar'
                        ? 'معرفات الملفات المنقولة غير مذكورة'
                        : 'driveFileIds déplacés omis sur l’opération';
                    }
                    if (gap === 'source_chapter_id_omitted') {
                      return locale === 'ar'
                        ? 'معرف الفصل المصدر غير مذكور'
                        : 'ID du chapitre source omis';
                    }
                    if (gap === 'child_chapter_ids_omitted') {
                      return locale === 'ar'
                        ? 'معرفات الفصول الفرعية غير مذكورة'
                        : 'IDs des sous-chapitres omis';
                    }
                    if (gap === 'created_resource_id_omitted') {
                      return locale === 'ar'
                        ? 'معرف المورد المنشأ غير مذكور'
                        : 'ID de ressource créée omis';
                    }
                    return locale === 'ar'
                      ? 'الهدف مفقود من اللقطة'
                      : 'Cible absente du cliché avant Phase 6';
                  };

                  const jumpToStagingChapter = (
                    moduleId: string,
                    chapterId: string,
                    parentChapterId: string | null
                  ) => {
                    setExpandedStagingModules((prev) => ({ ...prev, [moduleId]: true }));
                    setStagingModuleViewFilter((prev) => ({ ...prev, [moduleId]: 'all' }));
                    if (parentChapterId) {
                      setCollapsedStagingParents((prev) => ({ ...prev, [parentChapterId]: false }));
                    }
                    setHighlightedStagingChapterId(chapterId);
                    window.requestAnimationFrame(() => {
                      window.setTimeout(() => {
                        const el = document.getElementById(`staging-chap-${chapterId}`);
                        if (el) {
                          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }
                      }, 60);
                    });
                  };

                  return (
                    <>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ph-text-muted)] font-mono-tabular">
                        <span className="font-semibold text-[var(--ph-primary)]">
                          {t('admin.stagingModulesCountLabel', {
                            count: draftStats.modulesCount,
                          })}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            selectedDraftDetail.isPublished
                              ? 'text-[var(--ph-primary)] font-semibold'
                              : undefined
                          }
                        >
                          {selectedDraftDetail.isPublished
                            ? t('admin.stagingStatusPublished')
                            : t('admin.stagingStatusDraft')}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {selectedDraftDetail.isPublished
                            ? t('admin.stagingPublishedTrue')
                            : t('admin.stagingPublishedFalse')}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {selectedDraftDetail.isActive
                            ? t('admin.stagingActiveTrue')
                            : t('admin.stagingActiveFalse')}
                        </span>
                        {selectedDraftDetail.publishedAt ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {t('admin.stagingPublishedAtLabel', {
                                date: selectedDraftDetail.publishedAt.slice(0, 16).replace('T', ' '),
                              })}
                            </span>
                          </>
                        ) : null}
                        <span aria-hidden="true">·</span>
                        <span>{t('admin.stagingExtractionDeferred')}</span>
                      </div>

                      <div
                        className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs"
                        data-testid="staging-canonical-counters"
                      >
                        <div className="rounded-lg border border-[var(--ph-border)] p-3">
                          <p className="text-[var(--ph-text-muted)]">
                            {t('admin.stagingKpiActiveChapters')}
                          </p>
                          <p
                            className="mt-1 text-xl font-bold font-mono-tabular text-[var(--ph-primary)]"
                            data-testid="counter-active-chapters"
                          >
                            {draftStats.activeChaptersCount}
                          </p>
                          <p className="text-[11px] text-[var(--ph-text-subtle)] font-mono-tabular mt-0.5">
                            {t('admin.stagingKpiActiveBreakdown', {
                              parents: draftStats.parentChaptersCount,
                              subsections: draftStats.subsectionChaptersCount,
                              lectures: draftStats.lectureChaptersCount,
                            })}
                          </p>
                        </div>

                        <div className="rounded-lg border border-[var(--ph-border)] p-3">
                          <p className="text-[var(--ph-text-muted)]">
                            {t('admin.stagingKpiTotalChapterRows')}
                          </p>
                          <p
                            className="mt-1 text-xl font-bold font-mono-tabular"
                            data-testid="counter-total-chapter-rows"
                          >
                            {draftStats.totalChapterRows}
                          </p>
                          <p className="text-[11px] text-[var(--ph-text-subtle)] font-mono-tabular mt-0.5">
                            {t('admin.stagingKpiTotalBreakdown', {
                              active: draftStats.activeChaptersCount,
                              merged: draftStats.mergedChaptersCount,
                              converted: draftStats.convertedToReferenceCount,
                            })}
                          </p>
                        </div>

                        <div className="rounded-lg border border-[var(--ph-border)] p-3">
                          <p className="text-[var(--ph-text-muted)]">
                            {t('admin.stagingKpiMergedHistorical')}
                          </p>
                          <p
                            className="mt-1 text-xl font-bold font-mono-tabular"
                            data-testid="counter-merged-historical"
                          >
                            {draftStats.mergedChaptersCount}
                          </p>
                          <p className="text-[11px] text-[var(--ph-text-subtle)] mt-0.5">
                            {t('admin.stagingKpiMergedHistoricalHint')}
                          </p>
                        </div>

                        <div className="rounded-lg border border-[var(--ph-border)] p-3">
                          <p className="text-[var(--ph-text-muted)]">
                            {t('admin.stagingKpiConvertedRef')}
                          </p>
                          <p
                            className="mt-1 text-xl font-bold font-mono-tabular"
                            data-testid="counter-converted-reference"
                          >
                            {draftStats.convertedToReferenceCount}
                          </p>
                          <p className="text-[11px] text-[var(--ph-text-subtle)] mt-0.5">
                            {t('admin.stagingKpiConvertedRefHint')}
                          </p>
                        </div>

                        <div className="rounded-lg border border-[var(--ph-border)] p-3">
                          <p className="text-[var(--ph-text-muted)]">
                            {t('admin.stagingKpiReferenceResources')}
                          </p>
                          <p
                            className="mt-1 text-xl font-bold font-mono-tabular"
                            data-testid="counter-reference-resources"
                          >
                            {draftStats.referenceResourcesCount}
                          </p>
                          <p className="text-[11px] text-[var(--ph-text-subtle)] mt-0.5">
                            {t('admin.stagingKpiReferenceHint')}
                          </p>
                        </div>

                        <div className="rounded-lg border border-[var(--ph-border)] p-3">
                          <p className="text-[var(--ph-text-muted)]">
                            {t('admin.stagingKpiExerciseResources')}
                          </p>
                          <p
                            className="mt-1 text-xl font-bold font-mono-tabular"
                            data-testid="counter-exercise-resources"
                          >
                            {draftStats.exerciseResourcesCount}
                          </p>
                          <p className="text-[11px] text-[var(--ph-text-subtle)] mt-0.5">
                            {t('admin.stagingKpiExerciseHint')}
                          </p>
                        </div>

                        <div className="rounded-lg border border-[var(--ph-border)] p-3">
                          <p className="text-[var(--ph-text-muted)]">
                            {t('admin.stagingKpiReviewItems')}
                          </p>
                          <p
                            className="mt-1 text-xl font-bold font-mono-tabular text-[var(--ph-accent)]"
                            data-testid="counter-review-items"
                          >
                            {draftStats.reviewItemsCount}
                          </p>
                          <p className="text-[11px] text-[var(--ph-text-subtle)] font-mono-tabular mt-0.5">
                            {t('admin.stagingKpiReviewBreakdown', {
                              pending: draftStats.pendingReviewItemsCount,
                              resolved: draftStats.resolvedIncludedReviewItemsCount,
                              excluded: draftStats.excludedReviewItemsCount,
                            })}
                          </p>
                        </div>

                        <div className="rounded-lg border border-[var(--ph-border)] p-3">
                          <p className="text-[var(--ph-text-muted)]">
                            {t('admin.stagingKpiQualityFlagged')}
                          </p>
                          <p
                            className="mt-1 text-xl font-bold font-mono-tabular text-[var(--ph-danger)]"
                            data-testid="counter-quality-flagged"
                          >
                            {draftStats.qualityFlaggedChaptersCount}
                          </p>
                          <p className="text-[11px] text-[var(--ph-text-subtle)] mt-0.5">
                            {t('admin.stagingKpiQualityFlaggedHint')}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        {nonActiveTotal > 0 ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setShowSupersededStaging((prev) => !prev)}
                          >
                            {showSupersededStaging
                              ? t('admin.stagingHideSuperseded', { count: nonActiveTotal })
                              : t('admin.stagingShowSuperseded', { count: nonActiveTotal })}
                          </Button>
                        ) : (
                          <span />
                        )}

                        <div className="flex flex-wrap items-center gap-2">
                          {selectedDraftDetail.studyYear === 2 && !selectedDraftDetail.phase6Applied ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={stagingActionBusy}
                              onClick={() => handleApplyPhase6Curation(selectedDraftDetail.id)}
                            >
                              {t('admin.stagingApplyPhase6Btn')}
                            </Button>
                          ) : null}
                          {selectedDraftDetail.studyYear === 2 &&
                          selectedDraftDetail.phase6Applied &&
                          !selectedDraftDetail.phase6_2Applied ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={stagingActionBusy}
                              onClick={() => handleApplyPhase6_2Curation(selectedDraftDetail.id)}
                            >
                              {t('admin.stagingApplyPhase6_2Btn')}
                            </Button>
                          ) : null}
                          {selectedDraftDetail.studyYear === 2 &&
                          selectedDraftDetail.phase6Applied &&
                          selectedDraftDetail.phase6_2Applied &&
                          !selectedDraftDetail.phase6_3Applied &&
                          !selectedDraftDetail.isPublished ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={stagingActionBusy}
                              onClick={() => handleApplyPhase6_3Curation(selectedDraftDetail.id)}
                            >
                              {t('admin.stagingApplyPhase6_3Btn')}
                            </Button>
                          ) : null}
                          {selectedDraftDetail.studyYear === 2 &&
                          selectedDraftDetail.phase6Applied &&
                          selectedDraftDetail.phase6_2Applied &&
                          selectedDraftDetail.phase6_3Applied &&
                          !selectedDraftDetail.phase7Applied &&
                          !selectedDraftDetail.isPublished ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={stagingActionBusy}
                              onClick={() => handleApplyPhase7Semesters(selectedDraftDetail.id)}
                            >
                              {t('admin.stagingApplyPhase7Btn')}
                            </Button>
                          ) : null}
                          {!selectedDraftDetail.isPublished ? (
                            <Button
                              type="button"
                              size="sm"
                              data-testid="staging-publish-btn"
                              disabled={stagingActionBusy || draftStats.pendingReviewItemsCount > 0}
                              onClick={() => setPublishDialogOpen(true)}
                            >
                              <CheckCircle2 className="w-4 h-4" />
                              <span>{t('admin.stagingPublishBtn')}</span>
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              data-testid="staging-unpublish-btn"
                              disabled={stagingActionBusy}
                              onClick={() => setUnpublishDialogOpen(true)}
                            >
                              <RotateCcw className="w-4 h-4" />
                              <span>{t('admin.stagingUnpublishBtn')}</span>
                            </Button>
                          )}
                        </div>
                      </div>
                      {!selectedDraftDetail.isPublished && draftStats.pendingReviewItemsCount > 0 ? (
                        <p className="text-xs text-[var(--ph-accent)] font-medium">
                          {t('admin.stagingPublishDisabledPending', {
                            count: draftStats.pendingReviewItemsCount,
                          })}
                        </p>
                      ) : null}

                      <div className="space-y-3">
                        {selectedDraftDetail.modules.map((smod) => {
                          const isExpanded = Boolean(expandedStagingModules[smod.id]);
                          const modStats = computeStagingModuleStats(smod);
                          const modFilter = stagingModuleViewFilter[smod.id] ?? 'all';
                          const modRefs = smod.resources.filter(
                            (r) => r.resourceKind === 'reference'
                          );
                          const modExs = smod.resources.filter(
                            (r) => r.resourceKind === 'exercise'
                          );
                          const chapterById = new Map(smod.chapters.map((c) => [c.id, c]));

                          const activeChapters = smod.chapters.filter(
                            (c) => c.curationStatus === 'active'
                          );
                          const historicalChapters = smod.chapters.filter(
                            (c) => c.curationStatus !== 'active'
                          );

                          // Build complete active parent -> children map
                          const allChildrenByParent = new Map<string, typeof activeChapters>();
                          const activeIdSet = new Set(activeChapters.map((c) => c.id));
                          const topLevelActive: typeof activeChapters = [];

                          for (const ch of activeChapters) {
                            if (
                              ch.parentStagingChapterId &&
                              activeIdSet.has(ch.parentStagingChapterId)
                            ) {
                              const list = allChildrenByParent.get(ch.parentStagingChapterId) ?? [];
                              list.push(ch);
                              allChildrenByParent.set(ch.parentStagingChapterId, list);
                            } else {
                              topLevelActive.push(ch);
                            }
                          }

                          const modHasParents = activeChapters.some(
                            (c) => (allChildrenByParent.get(c.id)?.length ?? 0) > 0
                          );

                          const filterMatchesHierarchy = (ch: (typeof activeChapters)[number]) =>
                            ch.chapterKind === 'parent' ||
                            ch.chapterKind === 'subsection' ||
                            (allChildrenByParent.get(ch.id)?.length ?? 0) > 0;

                          const visibleTopLevel =
                            modFilter === 'historical'
                              ? []
                              : modFilter === 'hierarchy'
                                ? topLevelActive.filter(filterMatchesHierarchy)
                                : modFilter === 'flagged'
                                  ? activeChapters.filter((c) => c.qualityFlags.length > 0)
                                  : topLevelActive;

                          const showFlatFilteredFlagged = modFilter === 'flagged';

                          const getChapterKindLabel = (sch: (typeof smod.chapters)[number]) => {
                            if (sch.curationStatus === 'merged' || sch.curationStatus === 'superseded') {
                              return `${t('admin.stagingHistoricalRecordLabel')} · ${t('admin.stagingStatusMerged')}`;
                            }
                            if (sch.curationStatus === 'converted_to_reference') {
                              return `${t('admin.stagingHistoricalRecordLabel')} · ${t('admin.stagingStatusConvertedRef')}`;
                            }
                            if (sch.chapterKind === 'parent') {
                              return t('admin.stagingKindParent');
                            }
                            if (sch.chapterKind === 'subsection') {
                              return t('admin.stagingKindSubsection');
                            }
                            return t('admin.stagingKindLecture');
                          };

                          const renderActiveChapterNode = (
                            sch: (typeof activeChapters)[number],
                            depth: number,
                            allowNesting = true
                          ): React.ReactNode => {
                            const children = allowNesting
                              ? (allChildrenByParent.get(sch.id) ?? [])
                              : [];
                            const isParentNode =
                              sch.chapterKind === 'parent' || children.length > 0;
                            const isParentCollapsed = Boolean(collapsedStagingParents[sch.id]);
                            const isHighlighted = highlightedStagingChapterId === sch.id;
                            const parentChap = sch.parentStagingChapterId
                              ? chapterById.get(sch.parentStagingChapterId)
                              : null;

                            return (
                              <div key={sch.id} id={`staging-chap-${sch.id}`} className="space-y-1.5">
                                <div
                                  className={`rounded-lg border px-3 py-2 text-xs space-y-1 transition-colors ${
                                    isHighlighted
                                      ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)]'
                                      : 'border-[var(--ph-border)] bg-[var(--ph-surface)]'
                                  }`}
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                      {depth > 0 ? (
                                        <span
                                          className="text-[var(--ph-text-subtle)] font-mono-tabular"
                                          aria-hidden="true"
                                        >
                                          ↳
                                        </span>
                                      ) : null}
                                      <span
                                        className={
                                          isParentNode
                                            ? 'font-semibold text-[var(--ph-text)]'
                                            : 'font-medium text-[var(--ph-text)]'
                                        }
                                      >
                                        {sch.titleFr}
                                      </span>
                                      <span aria-hidden="true" className="text-[var(--ph-text-subtle)]">
                                        ·
                                      </span>
                                      <span
                                        className={`text-[11px] font-medium ${
                                          isParentNode
                                            ? 'text-[var(--ph-primary)]'
                                            : 'text-[var(--ph-text-muted)]'
                                        }`}
                                      >
                                        {getChapterKindLabel(sch)}
                                      </span>
                                      {isParentNode && children.length > 0 ? (
                                        <>
                                          <span
                                            aria-hidden="true"
                                            className="text-[var(--ph-text-subtle)]"
                                          >
                                            ·
                                          </span>
                                          <span className="text-[11px] font-mono-tabular text-[var(--ph-primary)]">
                                            {t('admin.stagingParentChildrenCount', {
                                              count: children.length,
                                            })}
                                          </span>
                                        </>
                                      ) : null}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                                      <span className="font-mono-tabular text-[11px] text-[var(--ph-text-subtle)]">
                                        {isParentNode && sch.sourceFileIds.length === 0 && children.length > 0
                                          ? t('admin.stagingParentContainerFiles', {
                                              children: children.length,
                                            })
                                          : `${sch.curationAction} · ${t('admin.stagingDirectFilesCount', {
                                              count: sch.sourceFileIds.length,
                                            })}`}
                                      </span>
                                      {children.length > 0 ? (
                                        <button
                                          type="button"
                                          aria-expanded={!isParentCollapsed}
                                          onClick={() =>
                                            setCollapsedStagingParents((prev) => ({
                                              ...prev,
                                              [sch.id]: !isParentCollapsed,
                                            }))
                                          }
                                          className="text-[11px] font-medium text-[var(--ph-primary)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                                        >
                                          {isParentCollapsed
                                            ? t('admin.stagingExpandParent')
                                            : t('admin.stagingCollapseParent')}
                                        </button>
                                      ) : null}
                                    </div>
                                  </div>

                                  {!allowNesting && parentChap ? (
                                    <p className="text-[11px] text-[var(--ph-text-muted)]">
                                      {t('admin.stagingKindParent')}: {parentChap.titleFr}
                                    </p>
                                  ) : null}

                                  {sch.qualityFlags.length > 0 ? (
                                    <p className="text-[11px] font-medium text-[var(--ph-danger)]">
                                      {sch.qualityFlags.map(formatQualityFlag).join(' · ')}
                                    </p>
                                  ) : null}

                                  <p className="text-[11px] text-[var(--ph-text-muted)]">
                                    {sch.resolutionNote || sch.curationNote}
                                  </p>
                                  <p className="text-[11px] text-[var(--ph-text-subtle)] font-mono-tabular">
                                    Promos: {sch.promoOrigins.join(', ') || '—'}
                                  </p>
                                </div>

                                {children.length > 0 && !isParentCollapsed ? (
                                  <div className="ps-4 border-s-2 border-[var(--ph-border)] space-y-1.5">
                                    {children.map((child) =>
                                      renderActiveChapterNode(child, depth + 1, true)
                                    )}
                                  </div>
                                ) : null}
                              </div>
                            );
                          };

                          const showHistoricalBlock =
                            modFilter === 'historical' ||
                            (modFilter === 'all' && showSupersededStaging);

                          return (
                            <div
                              key={smod.id}
                              className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4 space-y-2.5"
                            >
                              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                                <div className="space-y-1 min-w-0">
                                  <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                                    <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                                      {smod.proposedCode}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span>{formatModuleSemesterLabel(smod, t)}</span>
                                    <span aria-hidden="true">·</span>
                                    <span className="font-mono-tabular">
                                      {t('admin.stagingModuleHeaderSummary', {
                                        active: modStats.activeChaptersCount,
                                        parents: modStats.parentChaptersCount,
                                        subsections: modStats.subsectionChaptersCount,
                                        lectures: modStats.lectureChaptersCount,
                                        total: modStats.totalChapterRows,
                                      })}
                                    </span>
                                    <span aria-hidden="true">·</span>
                                    <span>{smod.status}</span>
                                  </div>

                                  <div className="text-[11px] text-[var(--ph-text-muted)] flex flex-wrap items-center gap-2 font-mono-tabular">
                                    <span>
                                      {t('admin.stagingResourcesSummaryLabel', {
                                        refs: modStats.referenceResourcesCount,
                                        exs: modStats.exerciseResourcesCount,
                                      })}
                                    </span>
                                    {modStats.mergedChaptersCount > 0 ||
                                    modStats.convertedToReferenceCount > 0 ? (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span>
                                          {t('admin.stagingModuleHistoricalSummary', {
                                            merged: modStats.mergedChaptersCount,
                                            converted: modStats.convertedToReferenceCount,
                                          })}
                                        </span>
                                      </>
                                    ) : null}
                                    {modStats.qualityFlaggedChaptersCount > 0 ? (
                                      <>
                                        <span aria-hidden="true">·</span>
                                        <span className="text-[var(--ph-danger)] font-medium">
                                          {t('admin.stagingModuleQualitySummary', {
                                            count: modStats.qualityFlaggedChaptersCount,
                                          })}
                                        </span>
                                      </>
                                    ) : null}
                                  </div>

                                  <h4 className="text-sm font-semibold">{smod.titleFr}</h4>
                                  <p className="text-xs text-[var(--ph-text-muted)]">
                                    {smod.semesterEvidenceNote}
                                  </p>
                                  {smod.demoMapping ? (
                                    <p className="text-xs text-[var(--ph-accent)]">
                                      {smod.demoMapping.note}
                                    </p>
                                  ) : null}
                                  <p className="text-[11px] text-[var(--ph-text-subtle)]">
                                    Promos: {smod.promos.join(' · ')}
                                  </p>
                                </div>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() =>
                                    setExpandedStagingModules((prev) => ({
                                      ...prev,
                                      [smod.id]: !isExpanded,
                                    }))
                                  }
                                >
                                  {isExpanded
                                    ? t('admin.stagingHideChapters')
                                    : t('admin.stagingShowChapters')}
                                </Button>
                              </div>

                              {isExpanded ? (
                                <div className="pt-2 border-t border-[var(--ph-border)] space-y-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--ph-surface)] border border-[var(--ph-border)]">
                                      <button
                                        type="button"
                                        aria-pressed={modFilter === 'all'}
                                        onClick={() =>
                                          setStagingModuleViewFilter((prev) => ({
                                            ...prev,
                                            [smod.id]: 'all',
                                          }))
                                        }
                                        className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                                          modFilter === 'all'
                                            ? 'bg-[var(--ph-primary)] text-white'
                                            : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                                        }`}
                                      >
                                        {t('admin.stagingFilterAllActive', {
                                          count: modStats.activeChaptersCount,
                                        })}
                                      </button>
                                      {modStats.parentChaptersCount +
                                        modStats.subsectionChaptersCount >
                                      0 ? (
                                        <button
                                          type="button"
                                          aria-pressed={modFilter === 'hierarchy'}
                                          onClick={() =>
                                            setStagingModuleViewFilter((prev) => ({
                                              ...prev,
                                              [smod.id]: 'hierarchy',
                                            }))
                                          }
                                          className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                                            modFilter === 'hierarchy'
                                              ? 'bg-[var(--ph-primary)] text-white'
                                              : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                                          }`}
                                        >
                                          {t('admin.stagingFilterParentsOnly', {
                                            count:
                                              modStats.parentChaptersCount +
                                              modStats.subsectionChaptersCount,
                                          })}
                                        </button>
                                      ) : null}
                                      {modStats.qualityFlaggedChaptersCount > 0 ? (
                                        <button
                                          type="button"
                                          aria-pressed={modFilter === 'flagged'}
                                          onClick={() =>
                                            setStagingModuleViewFilter((prev) => ({
                                              ...prev,
                                              [smod.id]: 'flagged',
                                            }))
                                          }
                                          className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                                            modFilter === 'flagged'
                                              ? 'bg-[var(--ph-primary)] text-white'
                                              : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                                          }`}
                                        >
                                          {t('admin.stagingFilterFlaggedOnly', {
                                            count: modStats.qualityFlaggedChaptersCount,
                                          })}
                                        </button>
                                      ) : null}
                                      {historicalChapters.length > 0 ? (
                                        <button
                                          type="button"
                                          aria-pressed={modFilter === 'historical'}
                                          onClick={() =>
                                            setStagingModuleViewFilter((prev) => ({
                                              ...prev,
                                              [smod.id]: 'historical',
                                            }))
                                          }
                                          className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                                            modFilter === 'historical'
                                              ? 'bg-[var(--ph-primary)] text-white'
                                              : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                                          }`}
                                        >
                                          {t('admin.stagingFilterHistoricalOnly', {
                                            count: historicalChapters.length,
                                          })}
                                        </button>
                                      ) : null}
                                    </div>

                                    {modHasParents && modFilter !== 'flagged' && modFilter !== 'historical' ? (
                                      <div className="flex items-center gap-2 text-xs">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const next: Record<string, boolean> = {};
                                            for (const c of activeChapters) {
                                              if ((allChildrenByParent.get(c.id)?.length ?? 0) > 0) {
                                                next[c.id] = false;
                                              }
                                            }
                                            setCollapsedStagingParents((prev) => ({
                                              ...prev,
                                              ...next,
                                            }));
                                          }}
                                          className="text-[var(--ph-primary)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                                        >
                                          {t('admin.stagingExpandAllParents')}
                                        </button>
                                        <span aria-hidden="true" className="text-[var(--ph-text-subtle)]">
                                          ·
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const next: Record<string, boolean> = {};
                                            for (const c of activeChapters) {
                                              if ((allChildrenByParent.get(c.id)?.length ?? 0) > 0) {
                                                next[c.id] = true;
                                              }
                                            }
                                            setCollapsedStagingParents((prev) => ({
                                              ...prev,
                                              ...next,
                                            }));
                                          }}
                                          className="text-[var(--ph-text-muted)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                                        >
                                          {t('admin.stagingCollapseAllParents')}
                                        </button>
                                      </div>
                                    ) : null}
                                  </div>

                                  {visibleTopLevel.length > 0 ? (
                                    <div className="space-y-1.5">
                                      {visibleTopLevel.map((ch) =>
                                        renderActiveChapterNode(ch, 0, !showFlatFilteredFlagged)
                                      )}
                                    </div>
                                  ) : null}

                                  {showHistoricalBlock && historicalChapters.length > 0 ? (
                                    <div
                                      className="pt-2.5 border-t border-dashed border-[var(--ph-border)] space-y-2"
                                      data-testid={`historical-section-${smod.normalizedKey}`}
                                    >
                                      <h5 className="text-xs font-semibold text-[var(--ph-text-muted)]">
                                        {t('admin.stagingHistoricalSectionTitle')} (
                                        {historicalChapters.length})
                                      </h5>
                                      {historicalChapters.map((hch) => {
                                        const isMerged =
                                          hch.curationStatus === 'merged' ||
                                          hch.curationStatus === 'superseded';
                                        const destinations = isMerged
                                          ? resolveMergedChapterDestinations({
                                              chapter: hch,
                                              moduleKey: smod.normalizedKey,
                                              moduleChapters: smod.chapters,
                                              manifests: selectedDraftDetail.manifests,
                                            })
                                          : [];

                                        return (
                                          <div
                                            key={hch.id}
                                            id={`staging-chap-${hch.id}`}
                                            className="rounded-lg border border-dashed border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2.5 text-xs space-y-1.5 opacity-90"
                                          >
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                                <span className="font-semibold text-[var(--ph-text)] line-through decoration-[var(--ph-text-subtle)]">
                                                  {hch.titleFr}
                                                </span>
                                                <span
                                                  aria-hidden="true"
                                                  className="text-[var(--ph-text-subtle)]"
                                                >
                                                  ·
                                                </span>
                                                <span className="text-[11px] font-medium text-[var(--ph-accent)]">
                                                  {getChapterKindLabel(hch)}
                                                </span>
                                              </div>
                                              <span className="font-mono-tabular text-[11px] text-[var(--ph-text-subtle)]">
                                                {hch.slug}
                                              </span>
                                            </div>

                                            <p className="text-[11px] font-medium text-[var(--ph-text-muted)]">
                                              {isMerged
                                                ? t('admin.stagingMergedHistoricalNotice')
                                                : t('admin.stagingConvertedRefNotice')}
                                            </p>

                                            {hch.resolutionNote ? (
                                              <p className="text-[11px] text-[var(--ph-text-muted)]">
                                                {hch.resolutionNote}
                                              </p>
                                            ) : null}

                                            {destinations.length > 0 ? (
                                              <div className="pt-1 space-y-1">
                                                <p className="text-[11px] font-medium text-[var(--ph-text)]">
                                                  {t('admin.stagingMergedDestinationsLabel', {
                                                    count: destinations.length,
                                                  })}
                                                </p>
                                                <ul className="space-y-1 ps-3">
                                                  {destinations.map((dest) => {
                                                    const destChap = chapterById.get(dest.chapterId);
                                                    return (
                                                      <li
                                                        key={dest.chapterId}
                                                        className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
                                                      >
                                                        <div className="min-w-0">
                                                          <span className="font-medium text-[var(--ph-primary)]">
                                                            → {dest.titleFr}
                                                          </span>
                                                          {dest.label ? (
                                                            <span className="text-[var(--ph-text-muted)]">
                                                              {' '}
                                                              ({dest.label})
                                                            </span>
                                                          ) : null}
                                                          {dest.driveFileIds.length > 0 ? (
                                                            <span
                                                              dir="ltr"
                                                              className="inline-block text-[var(--ph-text-subtle)] font-mono-tabular break-all"
                                                            >
                                                              {' '}
                                                              · {dest.driveFileIds.join(', ')}
                                                            </span>
                                                          ) : null}
                                                        </div>
                                                        {destChap &&
                                                        destChap.curationStatus === 'active' ? (
                                                          <button
                                                            type="button"
                                                            onClick={() =>
                                                              jumpToStagingChapter(
                                                                smod.id,
                                                                destChap.id,
                                                                destChap.parentStagingChapterId
                                                              )
                                                            }
                                                            className="text-[var(--ph-primary)] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                                                          >
                                                            {t('admin.stagingJumpToChapter')}
                                                          </button>
                                                        ) : null}
                                                      </li>
                                                    );
                                                  })}
                                                </ul>
                                              </div>
                                            ) : null}

                                            {hch.sourceFilenames.length > 0 ? (
                                              <p className="text-[11px] text-[var(--ph-text-subtle)] font-mono-tabular">
                                                {t('admin.stagingPreservedSources', {
                                                  files: hch.sourceFilenames.join(', '),
                                                })}
                                              </p>
                                            ) : null}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  ) : null}

                                  {modRefs.length > 0 ? (
                                    <div className="pt-2 border-t border-[var(--ph-border)] space-y-1.5">
                                      <h5 className="text-xs font-semibold text-[var(--ph-text)]">
                                        {t('admin.stagingReferenceResourcesTitle')} ({modRefs.length})
                                      </h5>
                                      {modRefs.map((res) => {
                                        const linkedChap = res.linkedStagingChapterId
                                          ? chapterById.get(res.linkedStagingChapterId)
                                          : null;
                                        return (
                                          <div
                                            key={res.id}
                                            className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2 text-xs space-y-0.5"
                                          >
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                                <span className="font-medium">{res.titleFr}</span>
                                                <span
                                                  aria-hidden="true"
                                                  className="text-[var(--ph-text-subtle)]"
                                                >
                                                  ·
                                                </span>
                                                <span className="text-[11px] font-medium text-[var(--ph-primary)]">
                                                  {t('admin.stagingKindReference')}
                                                </span>
                                              </div>
                                              <span className="font-mono-tabular text-[11px] text-[var(--ph-text-subtle)]">
                                                {res.filename}
                                              </span>
                                            </div>
                                            {linkedChap ? (
                                              <p className="text-[11px] text-[var(--ph-primary)]">
                                                {t('admin.stagingLinkedChapter')}:{' '}
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    jumpToStagingChapter(
                                                      smod.id,
                                                      linkedChap.id,
                                                      linkedChap.parentStagingChapterId
                                                    )
                                                  }
                                                  className="hover:underline cursor-pointer font-medium"
                                                >
                                                  {linkedChap.titleFr}
                                                </button>
                                              </p>
                                            ) : null}
                                            <p className="text-[11px] text-[var(--ph-text-muted)]">
                                              {res.curationNote}
                                            </p>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  ) : null}

                                  {modExs.length > 0 ? (
                                    <div className="pt-2 border-t border-[var(--ph-border)] space-y-1.5">
                                      <h5 className="text-xs font-semibold text-[var(--ph-text)]">
                                        {t('admin.stagingExerciseResourcesTitle')} ({modExs.length})
                                      </h5>
                                      {modExs.map((res) => {
                                        const linkedChap = res.linkedStagingChapterId
                                          ? chapterById.get(res.linkedStagingChapterId)
                                          : null;
                                        return (
                                          <div
                                            key={res.id}
                                            className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2 text-xs space-y-0.5"
                                          >
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                                <span className="font-medium">{res.titleFr}</span>
                                                <span
                                                  aria-hidden="true"
                                                  className="text-[var(--ph-text-subtle)]"
                                                >
                                                  ·
                                                </span>
                                                <span className="text-[11px] font-medium text-[var(--ph-accent)]">
                                                  {t('admin.stagingKindExercise')}
                                                </span>
                                              </div>
                                              <span className="font-mono-tabular text-[11px] text-[var(--ph-text-subtle)]">
                                                {res.filename}
                                              </span>
                                            </div>
                                            {linkedChap ? (
                                              <p className="text-[11px] text-[var(--ph-primary)]">
                                                {t('admin.stagingLinkedChapter')}:{' '}
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    jumpToStagingChapter(
                                                      smod.id,
                                                      linkedChap.id,
                                                      linkedChap.parentStagingChapterId
                                                    )
                                                  }
                                                  className="hover:underline cursor-pointer font-medium"
                                                >
                                                  {linkedChap.titleFr}
                                                </button>
                                              </p>
                                            ) : null}
                                            <p className="text-[11px] text-[var(--ph-text-muted)]">
                                              {res.curationNote}
                                            </p>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>

                      {selectedDraftDetail.manifests.length > 0 ? (
                        <div className="space-y-2.5 pt-2 border-t border-[var(--ph-border)]">
                          <h4 className="text-sm font-semibold">
                            {t('admin.stagingManifestsTitle')}
                          </h4>
                          <div className="space-y-2.5">
                            {selectedDraftDetail.manifests.map((man) => {
                              const audit =
                                man.reversibilityAudit ??
                                auditPhase6ManifestReversibility({
                                  manifestStatus: man.status,
                                  operations: man.operations,
                                  beforeSnapshot: null,
                                  currentChapterIds: new Set(
                                    selectedDraftDetail.modules.flatMap((m) =>
                                      m.chapters.map((c) => c.id)
                                    )
                                  ),
                                  currentResourceIds: new Set(
                                    selectedDraftDetail.resources.map((r) => r.id)
                                  ),
                                });
                              const isOpsExpanded = Boolean(expandedManifestOps[man.id]);
                              const modFilterVal = manifestOpModuleFilter[man.id] ?? 'all';
                              const uniqueOpModules = [
                                ...new Set(audit.operationAudits.map((o) => o.moduleKey)),
                              ];
                              const visibleOps =
                                modFilterVal === 'all'
                                  ? audit.operationAudits
                                  : audit.operationAudits.filter(
                                      (o) => o.moduleKey === modFilterVal
                                    );

                              return (
                                <div
                                  key={man.id}
                                  className="rounded-lg border border-[var(--ph-border)] px-3.5 py-3 text-xs space-y-2.5"
                                >
                                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                    <div className="space-y-0.5 min-w-0">
                                      <div className="flex flex-wrap items-center gap-2 font-mono-tabular">
                                        <span className="font-semibold">{man.id}</span>
                                        <span aria-hidden="true">·</span>
                                        <span>{man.manifestKey}</span>
                                        <span aria-hidden="true">·</span>
                                        <span
                                          className={
                                            man.status === 'applied'
                                              ? 'text-[var(--ph-primary)] font-medium'
                                              : 'text-[var(--ph-text-subtle)]'
                                          }
                                        >
                                          {man.status === 'applied'
                                            ? t('admin.stagingManifestStatusApplied')
                                            : t('admin.stagingManifestStatusReverted')}
                                        </span>
                                      </div>
                                      <p className="text-[11px] text-[var(--ph-text-muted)] font-mono-tabular">
                                        {t('admin.stagingManifestOpsCount', {
                                          count: man.operationsCount,
                                        })}{' '}
                                        · {man.createdAt.slice(0, 19).replace('T', ' ')}
                                      </p>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        aria-expanded={isOpsExpanded}
                                        onClick={() =>
                                          setExpandedManifestOps((prev) => ({
                                            ...prev,
                                            [man.id]: !isOpsExpanded,
                                          }))
                                        }
                                      >
                                        {isOpsExpanded
                                          ? t('admin.stagingManifestHideOpsBtn', {
                                              count: audit.operationsInspectedCount,
                                            })
                                          : t('admin.stagingManifestInspectOpsBtn', {
                                              count: audit.operationsInspectedCount,
                                            })}
                                      </Button>
                                      {man.status === 'applied' ? (() => {
                                        const phaseRank = (key: string) =>
                                          key === 'phase6-y2-high-confidence-curation'
                                            ? 1
                                            : key === 'phase6-2-y2-manual-review'
                                              ? 2
                                              : key === 'phase6-3-y2-dosimetrie-review'
                                                ? 3
                                                : key === 'phase7-y2-annual-semesters'
                                                  ? 4
                                                  : 99;
                                        const hasNewerApplied = selectedDraftDetail.manifests.some(
                                          (other) =>
                                            other.id !== man.id &&
                                            other.status === 'applied' &&
                                            (other.createdAt > man.createdAt ||
                                              (other.createdAt === man.createdAt &&
                                                phaseRank(other.manifestKey) > phaseRank(man.manifestKey)))
                                        );
                                        return (
                                          <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            disabled={
                                              stagingActionBusy ||
                                              selectedDraftDetail.isPublished ||
                                              !audit.snapshotRollbackSafe ||
                                              hasNewerApplied
                                            }
                                            onClick={() =>
                                              handleRevertStagingManifest(
                                                selectedDraftDetail.id,
                                                man.id
                                              )
                                            }
                                          >
                                            <RotateCcw className="w-3.5 h-3.5" />
                                            <span>{t('admin.stagingRevertManifestBtn')}</span>
                                          </Button>
                                        );
                                      })() : null}
                                    </div>
                                  </div>

                                  <div
                                    className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-2.5 space-y-1 text-[11px]"
                                    data-testid={`manifest-audit-${man.id}`}
                                  >
                                    <p className="font-semibold text-[var(--ph-text)]">
                                      {t('admin.stagingManifestAuditSummary', {
                                        ops: audit.operationsInspectedCount,
                                      })}
                                    </p>
                                    <p
                                      className={
                                        audit.snapshotRollbackSafe
                                          ? 'text-[var(--ph-primary)] font-medium'
                                          : 'text-[var(--ph-danger)] font-medium'
                                      }
                                    >
                                      {audit.snapshotRollbackSafe
                                        ? t('admin.stagingManifestSnapshotSafe', {
                                            chapters: audit.snapshotChaptersCount,
                                            newChaps: audit.createdNewChapterIdsCount,
                                            resources: audit.createdResourceIdsCount,
                                          })
                                        : t('admin.stagingManifestSnapshotIncomplete')}
                                    </p>
                                    <p className="text-[var(--ph-accent)] font-medium">
                                      {t('admin.stagingManifestPerOpLimitation', {
                                        individually: audit.individuallyReversibleCount,
                                        ops: audit.operationsInspectedCount,
                                      })}
                                    </p>
                                    <p className="text-[var(--ph-text-muted)]">
                                      {man.manifestKey === 'phase7-y2-annual-semesters'
                                        ? t('admin.stagingManifestPhase7Note', {
                                            ops: audit.operationsInspectedCount,
                                          })
                                        : man.manifestKey === 'phase6-3-y2-dosimetrie-review' &&
                                            audit.snapshotChaptersCount > 0
                                          ? t('admin.stagingManifestPhase6_3Note', {
                                              chapters: audit.snapshotChaptersCount,
                                              ops: audit.operationsInspectedCount,
                                            })
                                          : man.manifestKey === 'phase6-2-y2-manual-review' &&
                                              audit.snapshotChaptersCount > 0
                                            ? t('admin.stagingManifestPhase6_2Note', {
                                                chapters: audit.snapshotChaptersCount,
                                                ops: audit.operationsInspectedCount,
                                              })
                                            : audit.snapshotChaptersCount > 0
                                              ? t('admin.stagingManifestImplicitMutationsNote', {
                                                  chapters: audit.snapshotChaptersCount,
                                                  ops: audit.operationsInspectedCount,
                                                })
                                              : audit.implicitMutationsNote}
                                    </p>
                                  </div>

                                  {isOpsExpanded ? (
                                    <div className="space-y-2 pt-1">
                                      <div className="flex flex-wrap items-center justify-between gap-2">
                                        <SelectField
                                          aria-label={t('admin.stagingManifestFilterAllModules')}
                                          value={modFilterVal}
                                          onChange={(e) =>
                                            setManifestOpModuleFilter((prev) => ({
                                              ...prev,
                                              [man.id]: e.target.value,
                                            }))
                                          }
                                          className="h-8 text-xs w-full sm:w-56"
                                        >
                                          <option value="all">
                                            {t('admin.stagingManifestFilterAllModules')} (
                                            {audit.operationsInspectedCount})
                                          </option>
                                          {uniqueOpModules.map((mk) => (
                                            <option key={mk} value={mk}>
                                              {mk}
                                            </option>
                                          ))}
                                        </SelectField>
                                      </div>

                                      <div className="max-h-96 overflow-y-auto space-y-1.5 pe-1">
                                        {visibleOps.map((op) => (
                                          <div
                                            key={`${man.id}-op-${op.index}`}
                                            className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2 text-[11px] space-y-1"
                                          >
                                            <div className="flex flex-wrap items-center justify-between gap-2 font-mono-tabular">
                                              <div className="flex flex-wrap items-center gap-1.5">
                                                <span className="font-semibold text-[var(--ph-primary)]">
                                                  #{op.index}
                                                </span>
                                                <span>·</span>
                                                <span className="font-medium">{op.moduleKey}</span>
                                                <span>·</span>
                                                <span>{op.opType}</span>
                                                <span>·</span>
                                                <span className="text-[var(--ph-text-muted)]">
                                                  {op.targetSlug}
                                                </span>
                                              </div>
                                              <span className="text-[var(--ph-accent)] font-medium">
                                                {op.coveredByBeforeSnapshot
                                                  ? locale === 'ar'
                                                    ? 'مشمول باللقطة الشاملة'
                                                    : 'Cliché global OK'
                                                  : locale === 'ar'
                                                    ? 'غير مشمول باللقطة'
                                                    : 'Hors cliché'}
                                              </span>
                                            </div>
                                            <p className="text-[var(--ph-text-muted)]">
                                              {op.details}
                                            </p>
                                            <p className="text-[var(--ph-text-subtle)] font-mono-tabular">
                                              targetChapterId: {op.targetChapterId ?? 'null'}
                                              {op.driveFileIds.length > 0
                                                ? ` · driveFileIds (${op.driveFileIds.length}): ${op.driveFileIds.join(', ')}`
                                                : ''}
                                            </p>
                                            {op.gaps.length > 0 ? (
                                              <p className="text-[var(--ph-danger)]">
                                                {op.gaps.map(formatGapLabel).join(' · ')}
                                              </p>
                                            ) : null}
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}

                      {selectedDraftDetail.reviewItems.length > 0 ? (
                        <div className="space-y-2.5 pt-2 border-t border-[var(--ph-border)]">
                          <h4 className="text-sm font-semibold">
                            {t('admin.stagingReviewItemsTitle')} (
                            {t('admin.stagingKpiReviewBreakdown', {
                              pending: draftStats.pendingReviewItemsCount,
                              resolved: draftStats.resolvedIncludedReviewItemsCount,
                              excluded: draftStats.excludedReviewItemsCount,
                            })}
                            )
                          </h4>
                          <div className="space-y-2">
                            {selectedDraftDetail.reviewItems.map((rev) => {
                              const statusBadge =
                                rev.decisionStatus === 'resolved_included'
                                  ? {
                                      label: t('admin.stagingResolvedIncludedBadge'),
                                      tone: 'text-[var(--ph-primary)] font-medium',
                                    }
                                  : rev.decisionStatus === 'resolved_excluded'
                                    ? {
                                        label: t('admin.stagingResolvedExcludedBadge'),
                                        tone: 'text-[var(--ph-danger)] font-medium',
                                      }
                                    : rev.decisionStatus === 'excluded_from_year' ||
                                        rev.itemKind === 'excluded'
                                      ? {
                                          label: t('admin.stagingExcludedBadge'),
                                          tone: 'text-[var(--ph-danger)] font-medium',
                                        }
                                      : {
                                          label: t('admin.stagingPendingReviewBadge'),
                                          tone: 'text-[var(--ph-accent)] font-medium',
                                        };
                              return (
                                <div
                                  key={rev.id}
                                  data-testid={`review-item-${rev.driveFileId}`}
                                  className="rounded-lg border border-[var(--ph-border)] px-3.5 py-2.5 text-xs space-y-1"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="font-semibold font-mono-tabular">
                                      {rev.filename}
                                    </span>
                                    <span className={statusBadge.tone}>{statusBadge.label}</span>
                                  </div>
                                  <p className="text-[var(--ph-text-muted)]">{rev.reason}</p>
                                  <p className="text-[11px] text-[var(--ph-text-subtle)] font-mono-tabular">
                                    {rev.driveFileId} · {rev.pathText}
                                  </p>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}
                    </>
                  );
                })()}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* Module Create/Edit Dialog */}
      <Dialog open={modDialogOpen} onOpenChange={setModDialogOpen}>
        <DialogContent title={editingMod ? t('admin.editModule') : t('admin.addModule')}>
          <form onSubmit={handleSaveModule} className="space-y-4 max-h-[78vh] overflow-y-auto pe-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="mod-code" className="block text-xs font-medium mb-1">
                  {t('admin.moduleCode')}
                </label>
                <Input
                  id="mod-code"
                  required
                  value={modCode}
                  onChange={(e) => setModCode(e.target.value)}
                  disabled={Boolean(editingMod)}
                />
              </div>
              <div>
                <label htmlFor="mod-official-code" className="block text-xs font-medium mb-1">
                  {t('admin.currOfficialCode')}
                </label>
                <Input
                  id="mod-official-code"
                  value={modOfficialCode}
                  onChange={(e) => setModOfficialCode(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="mod-year" className="block text-xs font-medium mb-1">
                  {t('common.year')}
                </label>
                <SelectField
                  id="mod-year"
                  value={modYear}
                  onChange={(e) => setModYear(e.target.value)}
                >
                  {[1, 2, 3, 4, 5, 6].map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <label htmlFor="mod-sem" className="block text-xs font-medium mb-1">
                  {t('common.semester')}
                </label>
                <SelectField
                  id="mod-sem"
                  value={modSemesterStatus}
                  onChange={(e) => setModSemesterStatus(e.target.value as SemesterStatus)}
                >
                  <option value="s1">{t('common.semester')} 1</option>
                  <option value="s2">{t('common.semester')} 2</option>
                  <option value="annual">{t('common.semesterAnnual')}</option>
                  <option value="unconfirmed">{t('common.semesterUnconfirmed')}</option>
                </SelectField>
              </div>
              <div>
                <label htmlFor="mod-coeff" className="block text-xs font-medium mb-1">
                  {t('common.coefficient')}
                </label>
                <Input
                  id="mod-coeff"
                  type="number"
                  step="0.5"
                  min="0.5"
                  max="10"
                  placeholder="—"
                  value={modCoeff}
                  onChange={(e) => setModCoeff(e.target.value)}
                />
              </div>
            </div>
            <div>
              <label htmlFor="mod-sem-evidence" className="block text-xs font-medium mb-1">
                {t('admin.currSemesterEvidenceNote')}
              </label>
              <Input
                id="mod-sem-evidence"
                value={modSemesterEvidenceNote}
                onChange={(e) => setModSemesterEvidenceNote(e.target.value)}
              />
            </div>
            <p className="text-[11px] text-[var(--ph-text-subtle)] -mt-2">
              {t('admin.currCoeffOptionalHint')}
            </p>

            <div>
              <label htmlFor="mod-university" className="block text-xs font-medium mb-1">
                {t('admin.moduleUniversityLabel')}
              </label>
              <SelectField
                id="mod-university"
                value={modUniversityId}
                disabled={Boolean(editingMod?.isDemoSeed)}
                onChange={(e) => setModUniversityId(e.target.value)}
              >
                <option value="">{t('admin.universityCommonCoreOption')}</option>
                {universities.map((u) => (
                  <option key={u.id} value={u.id}>
                    {locale === 'ar' ? u.nameAr : u.nameFr}
                  </option>
                ))}
              </SelectField>
              {editingMod?.isDemoSeed ? (
                <p className="mt-1 text-xs text-[var(--ph-accent)]">
                  {t('admin.demoUniversityLockedHint')}
                </p>
              ) : null}
            </div>

            <div>
              <label htmlFor="mod-official-name" className="block text-xs font-medium mb-1">
                {t('admin.currOfficialName')}
              </label>
              <Input
                id="mod-official-name"
                value={modOfficialName}
                onChange={(e) => setModOfficialName(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="mod-title-fr" className="block text-xs font-medium mb-1">
                {t('admin.currTitleFrOptional')}
              </label>
              <Input
                id="mod-title-fr"
                value={modTitleFr}
                onChange={(e) => setModTitleFr(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="mod-title-ar" className="block text-xs font-medium mb-1">
                {t('admin.currTitleArOptional')}
              </label>
              <Input
                id="mod-title-ar"
                dir="rtl"
                value={modTitleAr}
                onChange={(e) => setModTitleAr(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="mod-source-ref" className="block text-xs font-medium mb-1">
                {t('admin.currSourceReference')}
              </label>
              <Input
                id="mod-source-ref"
                value={modSourceRef}
                onChange={(e) => setModSourceRef(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="mod-source-url" className="block text-xs font-medium mb-1">
                {t('admin.currSourceUrl')}
              </label>
              <Input
                id="mod-source-url"
                type="url"
                placeholder="https://..."
                value={modSourceUrl}
                onChange={(e) => setModSourceUrl(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="mod-desc-fr" className="block text-xs font-medium mb-1">
                {t('admin.descFr')}
              </label>
              <TextArea
                id="mod-desc-fr"
                rows={2}
                value={modDescFr}
                onChange={(e) => setModDescFr(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="mod-desc-ar" className="block text-xs font-medium mb-1">
                {t('admin.descAr')}
              </label>
              <TextArea
                id="mod-desc-ar"
                dir="rtl"
                rows={2}
                value={modDescAr}
                onChange={(e) => setModDescAr(e.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setModDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{t('common.save')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Chapter / Subchapter Create & Edit Dialog */}
      <Dialog open={chapDialogOpen} onOpenChange={setChapDialogOpen}>
        <DialogContent
          title={
            editingChap
              ? t('admin.currEditChapter')
              : chapParentId
                ? t('admin.currAddSubchapter')
                : t('admin.addChapter')
          }
        >
          <form
            onSubmit={handleSaveChapter}
            className="space-y-4 max-h-[78vh] overflow-y-auto pe-1"
          >
            <div>
              <label htmlFor="chap-parent" className="block text-xs font-medium mb-1">
                {t('admin.currParentChapter')}
              </label>
              <SelectField
                id="chap-parent"
                value={chapParentId}
                disabled={editingChapHasSubchapters}
                onChange={(e) => setChapParentId(e.target.value)}
              >
                <option value="">{t('admin.currTopLevelOption')}</option>
                {availableParentChapters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {getChapterDisplayTitle(c, locale)}
                  </option>
                ))}
              </SelectField>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="chap-slug" className="block text-xs font-medium mb-1">
                  {t('admin.slug')}
                </label>
                <Input
                  id="chap-slug"
                  required
                  placeholder="cinetique-lineaire"
                  value={chapSlug}
                  onChange={(e) => setChapSlug(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="chap-order" className="block text-xs font-medium mb-1">
                  #
                </label>
                <Input
                  id="chap-order"
                  type="number"
                  min="0"
                  max="999"
                  value={chapSortOrder}
                  onChange={(e) => setChapSortOrder(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label htmlFor="chap-official-code" className="block text-xs font-medium mb-1">
                {t('admin.currOfficialCode')}
              </label>
              <Input
                id="chap-official-code"
                value={chapOfficialCode}
                onChange={(e) => setChapOfficialCode(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="chap-title-fr" className="block text-xs font-medium mb-1">
                {t('admin.currTitleFrOptional')}
              </label>
              <Input
                id="chap-title-fr"
                value={chapTitleFr}
                onChange={(e) => setChapTitleFr(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="chap-title-ar" className="block text-xs font-medium mb-1">
                {t('admin.currTitleArOptional')}
              </label>
              <Input
                id="chap-title-ar"
                dir="rtl"
                value={chapTitleAr}
                onChange={(e) => setChapTitleAr(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="chap-source-ref" className="block text-xs font-medium mb-1">
                {t('admin.currSourceReference')}
              </label>
              <Input
                id="chap-source-ref"
                value={chapSourceRef}
                onChange={(e) => setChapSourceRef(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="chap-sum-fr" className="block text-xs font-medium mb-1">
                {t('admin.summaryFr')}
              </label>
              <TextArea
                id="chap-sum-fr"
                rows={2}
                value={chapSummaryFr}
                onChange={(e) => setChapSummaryFr(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="chap-sum-ar" className="block text-xs font-medium mb-1">
                {t('admin.summaryAr')}
              </label>
              <TextArea
                id="chap-sum-ar"
                dir="rtl"
                rows={2}
                value={chapSummaryAr}
                onChange={(e) => setChapSummaryAr(e.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setChapDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{editingChap ? t('common.save') : t('common.create')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Curriculum Verification / Review Dialog */}
      <Dialog
        open={Boolean(reviewTarget)}
        onOpenChange={(open) => {
          if (!open) setReviewTarget(null);
        }}
      >
        <DialogContent title={t('admin.currReviewTitle')}>
          {reviewTarget ? (
            <div className="space-y-4">
              <p className="text-sm font-medium text-[var(--ph-text)]">{reviewTarget.label}</p>
              <div>
                <label htmlFor="rev-source-ref" className="block text-xs font-medium mb-1">
                  {t('admin.currSourceReference')}
                </label>
                <Input
                  id="rev-source-ref"
                  value={reviewSourceRef}
                  onChange={(e) => setReviewSourceRef(e.target.value)}
                  placeholder="Arrêté ministériel / Canevas officiel..."
                />
              </div>
              {reviewTarget.entityType === 'module' ? (
                <div>
                  <label htmlFor="rev-source-url" className="block text-xs font-medium mb-1">
                    {t('admin.currSourceUrl')}
                  </label>
                  <Input
                    id="rev-source-url"
                    type="url"
                    placeholder="https://..."
                    value={reviewSourceUrl}
                    onChange={(e) => setReviewSourceUrl(e.target.value)}
                  />
                </div>
              ) : null}
              <div>
                <label htmlFor="rev-note" className="block text-xs font-medium mb-1">
                  {t('admin.currReviewNote')}
                </label>
                <TextArea
                  id="rev-note"
                  rows={2}
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                />
              </div>
              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setReviewTarget(null)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  onClick={() => handleReviewDecision('reject')}
                >
                  {t('admin.currRejectEntry')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleReviewDecision('send_to_review')}
                >
                  {t('admin.currSendToReview')}
                </Button>
                <Button type="button" onClick={() => handleReviewDecision('approve')}>
                  {t('admin.currApproveVerify')}
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Batch Rollback Confirmation Dialog */}
      <Dialog
        open={Boolean(rollbackTarget)}
        onOpenChange={(open) => {
          if (!open) setRollbackTarget(null);
        }}
      >
        <DialogContent title={t('admin.currBatchRollback')}>
          {rollbackTarget ? (
            <form onSubmit={handleConfirmRollback} className="space-y-4">
              <p className="text-sm text-[var(--ph-text-muted)]">
                {rollbackTarget.id} · {rollbackTarget.createdModulesCount} module(s) ·{' '}
                {rollbackTarget.createdChaptersCount} chapter(s) ·{' '}
                {rollbackTarget.createdSubchaptersCount} subchapter(s)
              </p>
              <div>
                <label htmlFor="rb-reason" className="block text-xs font-medium mb-1">
                  {t('admin.userStatusReasonPrompt')}
                </label>
                <Input
                  id="rb-reason"
                  value={rollbackReason}
                  onChange={(e) => setRollbackReason(e.target.value)}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setRollbackTarget(null)}>
                  {t('common.cancel')}
                </Button>
                <Button type="submit" variant="danger">
                  {t('admin.currBatchRollback')}
                </Button>
              </div>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Staging Publish Confirmation Dialog */}
      <Dialog open={publishDialogOpen} onOpenChange={setPublishDialogOpen}>
        <DialogContent title={t('admin.stagingPublishDialogTitle')}>
          {selectedDraftDetail ? (() => {
            const stats = computeStagingDraftStats(selectedDraftDetail);
            const s1Count = selectedDraftDetail.modules.filter((m) => m.semesterStatus === 's1').length;
            const annualCount = selectedDraftDetail.modules.filter((m) => m.semesterStatus === 'annual').length;
            const yearDemoCodes = modules
              .filter((m) => m.studyYear === selectedDraftDetail.studyYear && m.isDemoSeed && m.isActive)
              .map((m) => m.code);
            const qCandidatesCount =
              typeof (selectedDraftDetail.summary as { questionCandidatesCount?: unknown }).questionCandidatesCount === 'number'
                ? Number((selectedDraftDetail.summary as { questionCandidatesCount: number }).questionCandidatesCount)
                : 576;

            return (
              <div className="space-y-4 text-sm">
                <p className="text-[var(--ph-text-muted)]">{t('admin.stagingPublishDialogDesc')}</p>
                <ul className="space-y-1.5 text-xs bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)] rounded-lg p-3.5 list-disc ps-6">
                  <li>
                    {t('admin.stagingPublishSummaryModules', {
                      modules: stats.modulesCount,
                      s1: s1Count,
                      annual: annualCount,
                    })}
                  </li>
                  <li>
                    {t('admin.stagingPublishSummaryChapters', {
                      chapters: stats.activeChaptersCount,
                    })}
                  </li>
                  <li>
                    {t('admin.stagingPublishSummaryResources', {
                      resources: stats.resourcesCount,
                      refs: stats.referenceResourcesCount,
                      exs: stats.exerciseResourcesCount,
                    })}
                  </li>
                  <li>
                    {t('admin.stagingPublishSummaryDemoNote', {
                      demos: yearDemoCodes.join(', ') || 'Y2-BIOCH-META, Y2-CHIM-ANA',
                    })}
                  </li>
                  <li>
                    {t('admin.stagingPublishSummaryQuestionsNote', {
                      questions: qCandidatesCount,
                    })}
                  </li>
                </ul>
                <div className="flex justify-end gap-2 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={stagingActionBusy}
                    onClick={() => setPublishDialogOpen(false)}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button
                    type="button"
                    data-testid="confirm-publish-btn"
                    disabled={stagingActionBusy}
                    onClick={handleConfirmPublishDraft}
                  >
                    {t('admin.stagingPublishConfirmBtn')}
                  </Button>
                </div>
              </div>
            );
          })() : null}
        </DialogContent>
      </Dialog>

      {/* Staging Unpublish Confirmation Dialog */}
      <Dialog open={unpublishDialogOpen} onOpenChange={setUnpublishDialogOpen}>
        <DialogContent title={t('admin.stagingUnpublishDialogTitle')}>
          <div className="space-y-4 text-sm">
            <p className="text-[var(--ph-text-muted)]">{t('admin.stagingUnpublishDialogDesc')}</p>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={stagingActionBusy}
                onClick={() => setUnpublishDialogOpen(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                variant="danger"
                data-testid="confirm-unpublish-btn"
                disabled={stagingActionBusy}
                onClick={handleConfirmUnpublishDraft}
              >
                {t('admin.stagingUnpublishConfirmBtn')}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
