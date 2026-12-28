import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { parseGoogleDriveUrl } from '../lib/googleDriveUrl';
import { apiFetch, ApiClientError } from '../lib/api';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField } from './ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';

export interface RevisionModuleSummary {
  id: string;
  slug: string;
  code: string;
  name: string;
  nameAr: string;
  yearLevel: number;
  semester: 'S1' | 'S2' | 'annual';
  coefficient: number | null;
  hoursCours: number | null;
  hoursTd: number | null;
  sortOrder: number;
  stats: {
    totalCours: number;
    totalTd: number;
    totalTp: number;
    totalExam: number;
    totalQcmBank: number;
    totalPublishedResources: number;
    completedCount: number;
    totalQuestions: number;
    accuracyPct: number | null;
    wrongCount: number;
    bookmarkedCount: number;
  };
}

export interface RevisionResourceItem {
  id: string;
  moduleId: string;
  type: 'cours' | 'td' | 'tp' | 'exam' | 'qcm_bank';
  title: string;
  chapterOrder: number;
  examYear: number | null;
  sessionType: 'normale' | 'rattrapage' | null;
  fileUrl: string;
  previewUrl: string | null;
  downloadUrl: string | null;
  correctionUrl: string | null;
  fileFormat: 'pdf' | 'pptx' | 'docx' | 'html' | 'other';
  fileSizeMb: number | null;
  isScanned: boolean;
  isExternalShared: boolean;
  summaryMd: string | null;
  isPublished: boolean;
  progress: {
    status: 'todo' | 'done';
    lastOpenedAt: string | null;
    completedAt: string | null;
  };
  linkedQuestionCount: number;
}

interface RevisionAdminDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  modules: RevisionModuleSummary[];
  activeYear: number;
  selectedModuleId: string | null;
  editingResource: RevisionResourceItem | null;
  existingResources: RevisionResourceItem[];
  onSaved: () => Promise<void> | void;
}

function getDrivePreviewStatus(rawUrl: string): {
  valid: boolean;
  driveId: string | null;
  error: string | null;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { valid: false, driveId: null, error: null };
  try {
    const parsed = parseGoogleDriveUrl(trimmed);
    return { valid: true, driveId: parsed.driveFileId, error: null };
  } catch (err) {
    return {
      valid: false,
      driveId: null,
      error: err instanceof Error ? err.message : 'URL invalide',
    };
  }
}

export function RevisionAdminDrawer({
  open,
  onOpenChange,
  modules,
  activeYear,
  selectedModuleId,
  editingResource,
  existingResources,
  onSaved,
}: RevisionAdminDrawerProps) {
  const [tab, setTab] = useState<'resource' | 'module'>('resource');
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Resource form state
  const [editResId, setEditResId] = useState<string | null>(null);
  const [resModuleId, setResModuleId] = useState<string>('');
  const [resType, setResType] = useState<'cours' | 'td' | 'tp' | 'exam' | 'qcm_bank'>('cours');
  const [resTitle, setResTitle] = useState('');
  const [resOrder, setResOrder] = useState('1');
  const [resExamYear, setResExamYear] = useState('');
  const [resSessionType, setResSessionType] = useState<'' | 'normale' | 'rattrapage'>('');
  const [resFileUrl, setResFileUrl] = useState('');
  const [resCorrectionUrl, setResCorrectionUrl] = useState('');
  const [resFormat, setResFormat] = useState<'pdf' | 'pptx' | 'docx' | 'html' | 'other'>('pdf');
  const [resSizeMb, setResSizeMb] = useState('');
  const [resIsScanned, setResIsScanned] = useState(false);
  const [resIsExternal, setResIsExternal] = useState(false);
  const [resIsPublished, setResIsPublished] = useState(true);

  // Module form state
  const [editModId, setEditModId] = useState<string>('');
  const [modCoef, setModCoef] = useState('');
  const [modHoursCours, setModHoursCours] = useState('');
  const [modHoursTd, setModHoursTd] = useState('');
  const [modSemester, setModSemester] = useState<'S1' | 'S2' | 'annual'>('S1');

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    const fallbackModId = selectedModuleId || modules[0]?.id || '';
    if (editingResource) {
      setTab('resource');
      setEditResId(editingResource.id);
      setResModuleId(editingResource.moduleId);
      setResType(editingResource.type);
      setResTitle(editingResource.title);
      setResOrder(String(editingResource.chapterOrder ?? 0));
      setResExamYear(editingResource.examYear ? String(editingResource.examYear) : '');
      setResSessionType(editingResource.sessionType ?? '');
      setResFileUrl(editingResource.fileUrl);
      setResCorrectionUrl(editingResource.correctionUrl ?? '');
      setResFormat(editingResource.fileFormat);
      setResSizeMb(editingResource.fileSizeMb !== null ? String(editingResource.fileSizeMb) : '');
      setResIsScanned(editingResource.isScanned);
      setResIsExternal(editingResource.isExternalShared);
      setResIsPublished(editingResource.isPublished);
    } else {
      setEditResId(null);
      setResModuleId(fallbackModId);
      setResType('cours');
      setResTitle('');
      setResOrder(String(existingResources.length + 1));
      setResExamYear('');
      setResSessionType('');
      setResFileUrl('');
      setResCorrectionUrl('');
      setResFormat('pdf');
      setResSizeMb('');
      setResIsScanned(false);
      setResIsExternal(false);
      setResIsPublished(true);
    }

    const activeMod = modules.find((m) => m.id === fallbackModId) ?? modules[0];
    if (activeMod) {
      setEditModId(activeMod.id);
      setModCoef(activeMod.coefficient !== null ? String(activeMod.coefficient) : '');
      setModHoursCours(activeMod.hoursCours !== null ? String(activeMod.hoursCours) : '');
      setModHoursTd(activeMod.hoursTd !== null ? String(activeMod.hoursTd) : '');
      setModSemester(activeMod.semester);
    }
  }, [open, editingResource, selectedModuleId, modules, existingResources.length]);

  const fileUrlCheck = useMemo(() => getDrivePreviewStatus(resFileUrl), [resFileUrl]);
  const corrUrlCheck = useMemo(() => getDrivePreviewStatus(resCorrectionUrl), [resCorrectionUrl]);

  function handleSelectModuleForEdit(modId: string) {
    setEditModId(modId);
    const mod = modules.find((m) => m.id === modId);
    if (mod) {
      setModCoef(mod.coefficient !== null ? String(mod.coefficient) : '');
      setModHoursCours(mod.hoursCours !== null ? String(mod.hoursCours) : '');
      setModHoursTd(mod.hoursTd !== null ? String(mod.hoursTd) : '');
      setModSemester(mod.semester);
    }
  }

  function resetResourceForm() {
    setEditResId(null);
    setResTitle('');
    setResOrder(String(existingResources.length + 1));
    setResExamYear('');
    setResSessionType('');
    setResFileUrl('');
    setResCorrectionUrl('');
    setResSizeMb('');
    setResIsScanned(false);
    setResIsExternal(false);
    setResIsPublished(true);
  }

  async function handleSaveResource(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!resModuleId) {
      setErrorMsg('Veuillez sélectionner un module.');
      return;
    }
    if (!fileUrlCheck.valid) {
      setErrorMsg(fileUrlCheck.error || 'Lien du fichier invalide (http:// ou https:// requis).');
      return;
    }
    if (resCorrectionUrl.trim() && !corrUrlCheck.valid) {
      setErrorMsg(corrUrlCheck.error || 'Lien de correction invalide.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        moduleId: resModuleId,
        type: resType,
        title: resTitle.trim(),
        chapterOrder: Number(resOrder) || 0,
        examYear: resExamYear.trim() ? Number(resExamYear) : null,
        sessionType: resSessionType || null,
        fileUrl: resFileUrl.trim(),
        correctionUrl: resCorrectionUrl.trim() || null,
        fileFormat: resFormat,
        fileSizeMb: resSizeMb.trim() ? Number(resSizeMb) : null,
        isScanned: resIsScanned,
        isExternalShared: resIsExternal,
        isPublished: resIsPublished,
      };

      if (editResId) {
        await apiFetch(`/api/admin/revision/resources/${encodeURIComponent(editResId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setSuccessMsg('Ressource mise à jour avec succès.');
      } else {
        await apiFetch('/api/admin/revision/resources', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setSuccessMsg('Ressource ajoutée avec succès.');
        resetResourceForm();
      }
      await onSaved();
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 401 || err.status === 403) {
          setErrorMsg('Accès refusé : privilèges administrateur requis.');
        } else {
          setErrorMsg(err.message);
        }
      } else {
        setErrorMsg("Erreur lors de l'enregistrement de la ressource.");
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteResource(id: string) {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      await apiFetch(`/api/admin/revision/resources/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      setSuccessMsg('Ressource supprimée.');
      if (editResId === id) resetResourceForm();
      await onSaved();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Erreur lors de la suppression.'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveModule(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!editModId) {
      setErrorMsg('Veuillez sélectionner un module.');
      return;
    }

    setSaving(true);
    try {
      await apiFetch(`/api/admin/revision/modules/${encodeURIComponent(editModId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          semester: modSemester,
          coefficient: modCoef.trim() ? Number(modCoef) : null,
          hoursCours: modHoursCours.trim() ? Number(modHoursCours) : null,
          hoursTd: modHoursTd.trim() ? Number(modHoursTd) : null,
        }),
      });
      setSuccessMsg('Paramètres du module mis à jour.');
      await onSaved();
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        setErrorMsg('Accès refusé : privilèges administrateur requis.');
      } else {
        setErrorMsg(err instanceof ApiClientError ? err.message : 'Erreur lors de la mise à jour.');
      }
    } finally {
      setSaving(false);
    }
  }

  const [lastReclassSummary, setLastReclassSummary] = useState<{
    totalBefore: number;
    totalAfter: number;
    reclassifiedCount: number;
    deduplicatedCount: number;
    movedItems: Array<{ moduleCode: string; title: string; fromType: string; toType: string }>;
  } | null>(null);

  async function handleSyncExisting() {
    setSyncing(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setLastReclassSummary(null);
    try {
      const res = await apiFetch<{
        insertedTotal: number;
        skippedDuplicates: number;
        skippedUnmatched: number;
        skippedInvalidUrl: number;
        reclassification?: {
          totalBefore: number;
          totalAfter: number;
          reclassifiedCount: number;
          deduplicatedCount: number;
          movedItems: Array<{ moduleCode: string; title: string; fromType: string; toType: string }>;
        };
      }>('/api/admin/revision/sync', { method: 'POST' });
      const rec = res.reclassification;
      const parts = [
        `${res.insertedTotal} ajoutée${res.insertedTotal > 1 ? 's' : ''}`,
      ];
      if (rec) {
        parts.push(
          `${rec.reclassifiedCount} reclassée${rec.reclassifiedCount > 1 ? 's' : ''}`,
          `${rec.deduplicatedCount} doublon${rec.deduplicatedCount > 1 ? 's' : ''} fusionné${rec.deduplicatedCount > 1 ? 's' : ''}`,
          `total ${rec.totalAfter}`
        );
        setLastReclassSummary(rec);
      } else {
        parts.push(
          `${res.skippedDuplicates} doublon${res.skippedDuplicates > 1 ? 's' : ''} ignoré${res.skippedDuplicates > 1 ? 's' : ''}`
        );
      }
      if (res.skippedUnmatched > 0) {
        parts.push(`${res.skippedUnmatched} non associé${res.skippedUnmatched > 1 ? 's' : ''}`);
      }
      setSuccessMsg(`Réorganisation terminée : ${parts.join(', ')}.`);
      await onSaved();
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        setErrorMsg('Accès refusé : privilèges administrateur requis.');
      } else {
        setErrorMsg(
          err instanceof ApiClientError ? err.message : 'Erreur lors de la synchronisation.'
        );
      }
    } finally {
      setSyncing(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Admin : Gérer les ressources"
        description={`Année ${activeYear} — Ajout rapide Google Drive & métadonnées des modules`}
        className="max-w-2xl"
      >
        <div className="mb-3 space-y-2 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-[var(--ph-text-muted)]">
              Synchroniser, reclassifier (Exam / TP / TD / Cours) et fusionner les doublons existants.
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={syncing || saving}
              onClick={() => void handleSyncExisting()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'Réorganisation…' : 'Réorganiser & reclassifier tout'}</span>
            </Button>
          </div>
          {lastReclassSummary && lastReclassSummary.movedItems.length > 0 ? (
            <details className="text-[11px] text-[var(--ph-text-muted)]">
              <summary className="cursor-pointer font-medium text-[var(--ph-text)]">
                Voir les éléments déplacés ({lastReclassSummary.movedItems.length})
              </summary>
              <ul className="mt-1.5 max-h-32 overflow-y-auto space-y-0.5 ps-3 list-disc">
                {lastReclassSummary.movedItems.slice(0, 50).map((item, idx) => (
                  <li key={`${item.moduleCode}-${idx}`}>
                    <span className="font-medium text-[var(--ph-text)]">{item.moduleCode}</span> :{' '}
                    {item.title} ({item.fromType} → {item.toType})
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>

        <Tabs value={tab} onValueChange={(v) => setTab(v as 'resource' | 'module')}>
          <TabsList className="w-full justify-start mb-4">
            <TabsTrigger value="resource">
              {editResId ? 'Modifier la ressource' : 'Ajouter une ressource'}
            </TabsTrigger>
            <TabsTrigger value="module">Métadonnées du module</TabsTrigger>
          </TabsList>

          {errorMsg ? (
            <div
              role="alert"
              className="mb-4 flex items-center gap-2 rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-3 py-2 text-xs text-[var(--ph-danger)]"
            >
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          ) : null}

          {successMsg ? (
            <div
              role="status"
              className="mb-4 flex items-center gap-2 rounded-lg border border-[var(--ph-success)]/50 bg-[var(--ph-surface-elevated)] px-3 py-2 text-xs text-[var(--ph-success)]"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          ) : null}

          <TabsContent value="resource">
            <form onSubmit={handleSaveResource} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="adm-res-mod" className="block text-xs font-medium mb-1">
                    Module
                  </label>
                  <SelectField
                    id="adm-res-mod"
                    value={resModuleId}
                    onChange={(e) => setResModuleId(e.target.value)}
                    required
                  >
                    <option value="">— Choisir un module —</option>
                    {modules.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.semester})
                      </option>
                    ))}
                  </SelectField>
                </div>
                <div>
                  <label htmlFor="adm-res-type" className="block text-xs font-medium mb-1">
                    Type de ressource
                  </label>
                  <SelectField
                    id="adm-res-type"
                    value={resType}
                    onChange={(e) =>
                      setResType(e.target.value as 'cours' | 'td' | 'tp' | 'exam' | 'qcm_bank')
                    }
                  >
                    <option value="cours">Cours</option>
                    <option value="td">TD</option>
                    <option value="tp">TP</option>
                    <option value="exam">Examen / Annale</option>
                    <option value="qcm_bank">Banque QCM</option>
                  </SelectField>
                </div>
              </div>

              <div>
                <label htmlFor="adm-res-title" className="block text-xs font-medium mb-1">
                  Titre
                </label>
                <Input
                  id="adm-res-title"
                  required
                  minLength={2}
                  maxLength={240}
                  value={resTitle}
                  onChange={(e) => setResTitle(e.target.value)}
                  placeholder="Ex. Chapitre 1 — Cinétique chimique"
                />
              </div>

              <div>
                <label htmlFor="adm-res-url" className="block text-xs font-medium mb-1">
                  Lien Google Drive (ou URL https://)
                </label>
                <Input
                  id="adm-res-url"
                  required
                  type="url"
                  value={resFileUrl}
                  onChange={(e) => setResFileUrl(e.target.value)}
                  placeholder="https://drive.google.com/file/d/.../view"
                />
                {resFileUrl.trim() ? (
                  <p
                    className={`mt-1 text-[11px] flex items-center gap-1.5 ${
                      fileUrlCheck.valid
                        ? 'text-[var(--ph-success)]'
                        : 'text-[var(--ph-danger)]'
                    }`}
                  >
                    {fileUrlCheck.valid ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {fileUrlCheck.driveId
                            ? `Lien Drive normalisé automatiquement (ID: ${fileUrlCheck.driveId.slice(0, 12)}…)`
                            : 'Lien externe validé (sans aperçu iframe Drive)'}
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <span>{fileUrlCheck.error}</span>
                      </>
                    )}
                  </p>
                ) : null}
              </div>

              <div>
                <label htmlFor="adm-res-corr" className="block text-xs font-medium mb-1">
                  Lien du corrigé (optionnel)
                </label>
                <Input
                  id="adm-res-corr"
                  type="url"
                  value={resCorrectionUrl}
                  onChange={(e) => setResCorrectionUrl(e.target.value)}
                  placeholder="https://drive.google.com/file/d/.../view"
                />
                {resCorrectionUrl.trim() && !corrUrlCheck.valid ? (
                  <p className="mt-1 text-[11px] text-[var(--ph-danger)]">{corrUrlCheck.error}</p>
                ) : null}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label htmlFor="adm-res-order" className="block text-xs font-medium mb-1">
                    Ordre
                  </label>
                  <Input
                    id="adm-res-order"
                    type="number"
                    min={0}
                    max={10000}
                    value={resOrder}
                    onChange={(e) => setResOrder(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="adm-res-format" className="block text-xs font-medium mb-1">
                    Format
                  </label>
                  <SelectField
                    id="adm-res-format"
                    value={resFormat}
                    onChange={(e) =>
                      setResFormat(e.target.value as 'pdf' | 'pptx' | 'docx' | 'html' | 'other')
                    }
                  >
                    <option value="pdf">PDF</option>
                    <option value="pptx">PPTX</option>
                    <option value="docx">DOCX</option>
                    <option value="html">HTML</option>
                    <option value="other">Autre</option>
                  </SelectField>
                </div>
                <div>
                  <label htmlFor="adm-res-size" className="block text-xs font-medium mb-1">
                    Taille (Mo)
                  </label>
                  <Input
                    id="adm-res-size"
                    type="number"
                    step="0.1"
                    min={0}
                    value={resSizeMb}
                    onChange={(e) => setResSizeMb(e.target.value)}
                    placeholder="2.4"
                  />
                </div>
                <div>
                  <label htmlFor="adm-res-year" className="block text-xs font-medium mb-1">
                    Année exam.
                  </label>
                  <Input
                    id="adm-res-year"
                    type="number"
                    min={1990}
                    max={2100}
                    value={resExamYear}
                    onChange={(e) => setResExamYear(e.target.value)}
                    placeholder="2025"
                  />
                </div>
              </div>

              {resType === 'exam' ? (
                <div>
                  <label htmlFor="adm-res-session" className="block text-xs font-medium mb-1">
                    Session d&apos;examen
                  </label>
                  <SelectField
                    id="adm-res-session"
                    value={resSessionType}
                    onChange={(e) =>
                      setResSessionType(e.target.value as '' | 'normale' | 'rattrapage')
                    }
                  >
                    <option value="">Non précisée</option>
                    <option value="normale">Normale</option>
                    <option value="rattrapage">Rattrapage</option>
                  </SelectField>
                </div>
              ) : null}

              <div className="flex flex-wrap gap-4 pt-1 text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={resIsPublished}
                    onChange={(e) => setResIsPublished(e.target.checked)}
                    className="accent-[var(--ph-primary)]"
                  />
                  <span>Publié (visible étudiants)</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={resIsScanned}
                    onChange={(e) => setResIsScanned(e.target.checked)}
                    className="accent-[var(--ph-primary)]"
                  />
                  <span>Document scanné</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={resIsExternal}
                    onChange={(e) => setResIsExternal(e.target.checked)}
                    className="accent-[var(--ph-primary)]"
                  />
                  <span>Partage externe</span>
                </label>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--ph-border)]">
                <div>
                  {editResId ? (
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      disabled={saving}
                      onClick={() => void handleDeleteResource(editResId)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Supprimer</span>
                    </Button>
                  ) : null}
                </div>
                <div className="flex items-center gap-2">
                  {editResId ? (
                    <Button type="button" variant="ghost" size="sm" onClick={resetResourceForm}>
                      Nouveau
                    </Button>
                  ) : null}
                  <Button type="submit" disabled={saving}>
                    <Plus className="h-4 w-4" />
                    <span>
                      {saving ? 'Enregistrement…' : editResId ? 'Enregistrer' : 'Ajouter'}
                    </span>
                  </Button>
                </div>
              </div>
            </form>

            {existingResources.length > 0 ? (
              <div className="mt-5 pt-4 border-t border-[var(--ph-border)] space-y-2">
                <p className="text-xs font-semibold text-[var(--ph-text-subtle)] uppercase tracking-wide">
                  Ressources du module ({existingResources.length})
                </p>
                <div className="max-h-48 overflow-y-auto space-y-1.5 pr-1">
                  {existingResources.map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-[var(--ph-text)]">{r.title}</p>
                        <p className="text-[11px] text-[var(--ph-text-muted)]">
                          {r.type.toUpperCase()} · #{r.chapterOrder} · {r.fileFormat.toUpperCase()}
                          {!r.isPublished ? ' · Brouillon' : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <a
                          href={r.fileUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="p-1.5 rounded hover:bg-[var(--ph-surface)] text-[var(--ph-text-muted)]"
                          title="Ouvrir sur Drive"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            setEditResId(r.id);
                            setResModuleId(r.moduleId);
                            setResType(r.type);
                            setResTitle(r.title);
                            setResOrder(String(r.chapterOrder));
                            setResExamYear(r.examYear ? String(r.examYear) : '');
                            setResSessionType(r.sessionType ?? '');
                            setResFileUrl(r.fileUrl);
                            setResCorrectionUrl(r.correctionUrl ?? '');
                            setResFormat(r.fileFormat);
                            setResSizeMb(r.fileSizeMb !== null ? String(r.fileSizeMb) : '');
                            setResIsScanned(r.isScanned);
                            setResIsExternal(r.isExternalShared);
                            setResIsPublished(r.isPublished);
                          }}
                          className="p-1.5 rounded hover:bg-[var(--ph-surface)] text-[var(--ph-text-muted)] cursor-pointer"
                          title="Modifier"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </TabsContent>

          <TabsContent value="module">
            <form onSubmit={handleSaveModule} className="space-y-4">
              <div>
                <label htmlFor="adm-mod-select" className="block text-xs font-medium mb-1">
                  Module à modifier
                </label>
                <SelectField
                  id="adm-mod-select"
                  value={editModId}
                  onChange={(e) => handleSelectModuleForEdit(e.target.value)}
                  required
                >
                  {modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.code})
                    </option>
                  ))}
                </SelectField>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="adm-mod-sem" className="block text-xs font-medium mb-1">
                    Semestre
                  </label>
                  <SelectField
                    id="adm-mod-sem"
                    value={modSemester}
                    onChange={(e) =>
                      setModSemester(e.target.value as 'S1' | 'S2' | 'annual')
                    }
                  >
                    <option value="S1">S1</option>
                    <option value="S2">S2</option>
                    <option value="annual">Annuel</option>
                  </SelectField>
                </div>
                <div>
                  <label htmlFor="adm-mod-coef" className="block text-xs font-medium mb-1">
                    Coefficient
                  </label>
                  <Input
                    id="adm-mod-coef"
                    type="number"
                    step="0.5"
                    min={0}
                    max={50}
                    value={modCoef}
                    onChange={(e) => setModCoef(e.target.value)}
                    placeholder="3"
                  />
                </div>
                <div>
                  <label htmlFor="adm-mod-hc" className="block text-xs font-medium mb-1">
                    Heures Cours
                  </label>
                  <Input
                    id="adm-mod-hc"
                    type="number"
                    min={0}
                    max={1000}
                    value={modHoursCours}
                    onChange={(e) => setModHoursCours(e.target.value)}
                    placeholder="30"
                  />
                </div>
                <div>
                  <label htmlFor="adm-mod-htd" className="block text-xs font-medium mb-1">
                    Heures TD
                  </label>
                  <Input
                    id="adm-mod-htd"
                    type="number"
                    min={0}
                    max={1000}
                    value={modHoursTd}
                    onChange={(e) => setModHoursTd(e.target.value)}
                    placeholder="15"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[var(--ph-border)]">
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                  Fermer
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? 'Enregistrement…' : 'Enregistrer le module'}
                </Button>
              </div>
            </form>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
