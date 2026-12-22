import React, { useCallback, useEffect, useRef, useState } from 'react';
import { type User } from 'firebase/auth';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  File as FileIcon,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderPlus,
  Image as ImageIcon,
  LogOut,
  Pencil,
  Presentation,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField, TextArea } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  createDriveFolder,
  deleteDriveFilePermanently,
  downloadDriveFile,
  DriveApiError,
  getDriveAbout,
  getGoogleAccessToken,
  googleDriveSignIn,
  googleDriveSignOut,
  initGoogleDriveAuth,
  listDriveFiles,
  listRecentDriveActivity,
  readDriveFileText,
  updateDriveFileContent,
  updateDriveFileMetadata,
  uploadDriveFile,
  type DriveActivityItem,
  type DriveQuotaInfo,
} from '../lib/googleDrive';
import {
  classifyDriveMimeType,
  DRIVE_FOLDER_MIME,
  formatDriveBytes,
  isDriveTextEditable,
  isDriveTextReadable,
  type DriveFileRecord,
  type DriveTypeFilter,
  type DriveViewSection,
} from '../lib/googleDriveHelpers';

type ConfirmOperation =
  | { kind: 'rename'; file: DriveFileRecord; nextName: string }
  | { kind: 'overwrite'; file: DriveFileRecord; content: string }
  | { kind: 'star'; file: DriveFileRecord; starred: boolean }
  | { kind: 'trash'; files: DriveFileRecord[] }
  | { kind: 'restore'; file: DriveFileRecord }
  | { kind: 'delete'; files: DriveFileRecord[] };

interface FolderCrumb {
  id: string;
  name: string;
}

export function GoogleDriveWorkspace() {
  const { locale, dir, t } = useI18n();
  const [needsAuth, setNeedsAuth] = useState<boolean>(() => !getGoogleAccessToken());
  const [accessToken, setAccessToken] = useState<string | null>(() => getGoogleAccessToken());
  const [googleUser, setGoogleUser] = useState<User | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [about, setAbout] = useState<DriveQuotaInfo | null>(null);
  const [section, setSection] = useState<DriveViewSection | 'activity'>('my-drive');
  const [breadcrumbs, setBreadcrumbs] = useState<FolderCrumb[]>([
    { id: 'root', name: 'root' },
  ]);
  const [searchText, setSearchText] = useState('');
  const [typeFilter, setTypeFilter] = useState<DriveTypeFilter>('all');

  const [files, setFiles] = useState<DriveFileRecord[]>([]);
  const [activityItems, setActivityItems] = useState<DriveActivityItem[]>([]);
  const [activityFallbackUsed, setActivityFallbackUsed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Modals
  const [createFolderOpen, setCreateFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const [createNoteOpen, setCreateNoteOpen] = useState(false);
  const [newNoteName, setNewNoteName] = useState('');
  const [newNoteContent, setNewNoteContent] = useState('');

  const [renameTarget, setRenameTarget] = useState<DriveFileRecord | null>(null);
  const [renameInput, setRenameInput] = useState('');

  const [previewTarget, setPreviewTarget] = useState<DriveFileRecord | null>(null);
  const [previewText, setPreviewText] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewDirty, setPreviewDirty] = useState(false);

  const [pendingConfirm, setPendingConfirm] = useState<ConfirmOperation | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const currentFolder = breadcrumbs[breadcrumbs.length - 1] ?? { id: 'root', name: 'root' };
  const BreadcrumbArrow = dir === 'rtl' ? ChevronLeft : ChevronRight;

  useEffect(() => {
    const unsubscribe = initGoogleDriveAuth(
      (user, token) => {
        setGoogleUser(user);
        setAccessToken(token);
        setNeedsAuth(false);
      },
      () => {
        setGoogleUser(null);
        setAccessToken(null);
        setNeedsAuth(true);
      }
    );
    return unsubscribe;
  }, []);

  const handleApiError = useCallback(
    (err: unknown) => {
      if (err instanceof DriveApiError && err.status === 401) {
        setAccessToken(null);
        setNeedsAuth(true);
        setErrorMsg(t('drive.sessionExpiredNotice'));
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : 'Google Drive error');
    },
    [t]
  );

  const loadDriveView = useCallback(
    async (tokenOverride?: string) => {
      const token = tokenOverride ?? accessToken ?? getGoogleAccessToken();
      if (!token) {
        setNeedsAuth(true);
        return;
      }

      setLoading(true);
      setErrorMsg(null);
      try {
        if (!about) {
          const aboutData = await getDriveAbout(token);
          setAbout(aboutData);
        }

        if (section === 'activity') {
          const res = await listRecentDriveActivity(token, 15);
          setActivityItems(res.items);
          setActivityFallbackUsed(res.fallbackUsed);
          setSelectedIds(new Set());
        } else {
          const res = await listDriveFiles(token, {
            section,
            folderId: currentFolder.id,
            searchText,
            typeFilter,
          });
          setFiles(res.files ?? []);
          setSelectedIds(new Set());
        }
      } catch (err) {
        handleApiError(err);
      } finally {
        setLoading(false);
      }
    },
    [about, accessToken, currentFolder.id, handleApiError, searchText, section, typeFilter]
  );

  useEffect(() => {
    if (!accessToken || needsAuth) return;
    const timer = window.setTimeout(() => {
      void loadDriveView(accessToken);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [accessToken, needsAuth, loadDriveView]);

  async function handleSignIn() {
    setIsSigningIn(true);
    setAuthError(null);
    setErrorMsg(null);
    try {
      const result = await googleDriveSignIn();
      setGoogleUser(result.user);
      setAccessToken(result.accessToken);
      setNeedsAuth(false);
      const aboutData = await getDriveAbout(result.accessToken);
      setAbout(aboutData);
      await loadDriveView(result.accessToken);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : t('drive.authErrorDefault'));
    } finally {
      setIsSigningIn(false);
    }
  }

  async function handleSignOut() {
    await googleDriveSignOut();
    setGoogleUser(null);
    setAccessToken(null);
    setAbout(null);
    setFiles([]);
    setActivityItems([]);
    setSelectedIds(new Set());
    setNeedsAuth(true);
  }

  function handleSelectSection(next: DriveViewSection | 'activity') {
    setSection(next);
    setSelectedIds(new Set());
    if (next === 'my-drive') {
      setBreadcrumbs([{ id: 'root', name: 'root' }]);
    }
  }

  function handleOpenFolder(folder: DriveFileRecord) {
    setSection('my-drive');
    setSearchText('');
    setBreadcrumbs((prev) => [...prev, { id: folder.id, name: folder.name }]);
  }

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    const token = accessToken ?? getGoogleAccessToken();
    if (!token || !newFolderName.trim()) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      await createDriveFolder(
        token,
        newFolderName.trim(),
        section === 'my-drive' ? currentFolder.id : 'root'
      );
      setCreateFolderOpen(false);
      setNewFolderName('');
      await loadDriveView(token);
    } catch (err) {
      handleApiError(err);
    } finally {
      setActionBusy(false);
    }
  }

  async function handleCreateNote(e: React.FormEvent) {
    e.preventDefault();
    const token = accessToken ?? getGoogleAccessToken();
    const trimmedName = newNoteName.trim();
    if (!token || !trimmedName) return;

    const finalName = /\.(md|txt)$/i.test(trimmedName) ? trimmedName : `${trimmedName}.md`;
    const mimeType = finalName.toLowerCase().endsWith('.md') ? 'text/markdown' : 'text/plain';
    const blob = new Blob([newNoteContent], { type: mimeType });

    setActionBusy(true);
    setErrorMsg(null);
    try {
      await uploadDriveFile(token, blob, {
        name: finalName,
        mimeType,
        parentId: section === 'my-drive' ? currentFolder.id : 'root',
      });
      setCreateNoteOpen(false);
      setNewNoteName('');
      setNewNoteContent('');
      await loadDriveView(token);
    } catch (err) {
      handleApiError(err);
    } finally {
      setActionBusy(false);
    }
  }

  async function handleUploadFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const selectedFile = e.target.files?.[0];
    e.target.value = '';
    const token = accessToken ?? getGoogleAccessToken();
    if (!selectedFile || !token) return;

    setActionBusy(true);
    setErrorMsg(null);
    try {
      await uploadDriveFile(token, selectedFile, {
        name: selectedFile.name,
        mimeType: selectedFile.type || 'application/octet-stream',
        parentId: section === 'my-drive' ? currentFolder.id : 'root',
      });
      await loadDriveView(token);
    } catch (err) {
      handleApiError(err);
    } finally {
      setActionBusy(false);
    }
  }

  async function handleOpenPreview(file: DriveFileRecord) {
    const token = accessToken ?? getGoogleAccessToken();
    if (!token) return;
    setPreviewTarget(file);
    setPreviewText('');
    setPreviewDirty(false);
    setPreviewLoading(true);
    try {
      const content = await readDriveFileText(token, file);
      setPreviewText(content);
    } catch (err) {
      handleApiError(err);
      setPreviewTarget(null);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleDownload(file: DriveFileRecord) {
    const token = accessToken ?? getGoogleAccessToken();
    if (!token) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      await downloadDriveFile(token, file);
    } catch (err) {
      handleApiError(err);
    } finally {
      setActionBusy(false);
    }
  }

  function handleRenameSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!renameTarget || !renameInput.trim()) return;
    setPendingConfirm({
      kind: 'rename',
      file: renameTarget,
      nextName: renameInput.trim(),
    });
  }

  async function executeConfirmedAction() {
    if (!pendingConfirm) return;
    const token = accessToken ?? getGoogleAccessToken();
    if (!token) {
      setPendingConfirm(null);
      setNeedsAuth(true);
      return;
    }

    setActionBusy(true);
    setErrorMsg(null);
    try {
      switch (pendingConfirm.kind) {
        case 'rename':
          await updateDriveFileMetadata(token, pendingConfirm.file.id, {
            name: pendingConfirm.nextName,
          });
          setRenameTarget(null);
          break;
        case 'overwrite':
          await updateDriveFileContent(
            token,
            pendingConfirm.file.id,
            pendingConfirm.content,
            pendingConfirm.file.mimeType || 'text/plain'
          );
          setPreviewDirty(false);
          setPreviewTarget(null);
          break;
        case 'star':
          await updateDriveFileMetadata(token, pendingConfirm.file.id, {
            starred: pendingConfirm.starred,
          });
          break;
        case 'trash':
          for (const file of pendingConfirm.files) {
            await updateDriveFileMetadata(token, file.id, { trashed: true });
          }
          break;
        case 'restore':
          await updateDriveFileMetadata(token, pendingConfirm.file.id, { trashed: false });
          break;
        case 'delete':
          for (const file of pendingConfirm.files) {
            await deleteDriveFilePermanently(token, file.id);
          }
          break;
      }
      setPendingConfirm(null);
      await loadDriveView(token);
    } catch (err) {
      setPendingConfirm(null);
      handleApiError(err);
    } finally {
      setActionBusy(false);
    }
  }

  function toggleSelected(fileId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  }

  function renderTypeIcon(mimeType: string) {
    const category = classifyDriveMimeType(mimeType);
    switch (category) {
      case 'folder':
        return <Folder className="w-4 h-4 text-[var(--ph-accent)] shrink-0" />;
      case 'doc':
      case 'pdf':
        return <FileText className="w-4 h-4 text-[var(--ph-primary)] shrink-0" />;
      case 'sheet':
        return <FileSpreadsheet className="w-4 h-4 text-[var(--ph-success)] shrink-0" />;
      case 'slide':
        return <Presentation className="w-4 h-4 text-[var(--ph-accent)] shrink-0" />;
      case 'image':
        return <ImageIcon className="w-4 h-4 text-[var(--ph-primary)] shrink-0" />;
      default:
        return <FileIcon className="w-4 h-4 text-[var(--ph-text-muted)] shrink-0" />;
    }
  }

  function formatTypeLabel(mimeType: string): string {
    const category = classifyDriveMimeType(mimeType);
    const map = {
      folder: t('drive.typeFolder'),
      pdf: t('drive.typePdf'),
      doc: t('drive.typeDoc'),
      sheet: t('drive.typeSheet'),
      slide: t('drive.typeSlide'),
      text: t('drive.typeText'),
      image: t('drive.typeImage'),
      other: t('drive.typeOther'),
    } as const;
    return map[category];
  }

  function formatDate(iso?: string): string {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(locale === 'ar' ? 'ar-DZ' : 'fr-FR', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  }

  function renderConfirmationMessage(op: ConfirmOperation): {
    message: string;
    destructive: boolean;
    affectedNames?: string[];
  } {
    switch (op.kind) {
      case 'rename':
        return {
          message: t('drive.confirmRename', { name: op.file.name, nextName: op.nextName }),
          destructive: false,
        };
      case 'overwrite':
        return {
          message: t('drive.confirmOverwrite', { name: op.file.name }),
          destructive: false,
        };
      case 'star':
        return {
          message: op.starred
            ? t('drive.confirmStar', { name: op.file.name })
            : t('drive.confirmUnstar', { name: op.file.name }),
          destructive: false,
        };
      case 'restore':
        return {
          message: t('drive.confirmRestore', { name: op.file.name }),
          destructive: false,
        };
      case 'trash':
        return {
          message:
            op.files.length === 1
              ? t('drive.confirmTrash', { name: op.files[0].name })
              : t('drive.confirmTrashBulk', { count: op.files.length }),
          destructive: true,
          affectedNames: op.files.length > 1 ? op.files.map((f) => f.name) : undefined,
        };
      case 'delete':
        return {
          message:
            op.files.length === 1
              ? t('drive.confirmDelete', { name: op.files[0].name })
              : t('drive.confirmDeleteBulk', { count: op.files.length }),
          destructive: true,
          affectedNames: op.files.length > 1 ? op.files.map((f) => f.name) : undefined,
        };
    }
  }

  if (needsAuth || !accessToken) {
    return (
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 sm:p-8 space-y-5">
        <div className="max-w-2xl space-y-2">
          <h2 className="text-lg font-semibold text-[var(--ph-text)]">
            {t('drive.connectTitle')}
          </h2>
          <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">
            {t('drive.connectDesc')}
          </p>
        </div>

        {authError ? (
          <div
            role="alert"
            className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
          >
            {authError}
          </div>
        ) : null}

        {errorMsg ? (
          <div
            role="alert"
            className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
          >
            {errorMsg}
          </div>
        ) : null}

        <div>
          <button
            type="button"
            onClick={handleSignIn}
            disabled={isSigningIn}
            className="gsi-material-button"
          >
            <div className="gsi-material-button-state" />
            <div className="gsi-material-button-content-wrapper">
              <div className="gsi-material-button-icon">
                <svg
                  version="1.1"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 48 48"
                  style={{ display: 'block' }}
                >
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                  <path fill="none" d="M0 0h48v48H0z" />
                </svg>
              </div>
              <span className="gsi-material-button-contents">
                {isSigningIn ? t('drive.signingIn') : t('drive.signInButton')}
              </span>
              <span style={{ display: 'none' }}>{t('drive.signInButton')}</span>
            </div>
          </button>
        </div>
      </section>
    );
  }

  const accountLabel =
    about?.user?.emailAddress ?? googleUser?.email ?? googleUser?.displayName ?? 'Google Drive';
  const selectedFiles = files.filter((f) => selectedIds.has(f.id));
  const confirmMeta = pendingConfirm ? renderConfirmationMessage(pendingConfirm) : null;

  return (
    <div className="space-y-4">
      {/* Connected Account & Toolbar */}
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 sm:p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-xs text-[var(--ph-text-muted)] flex flex-wrap items-center gap-2">
              <span className="font-medium text-[var(--ph-text)]">
                {t('drive.connectedAs', { account: accountLabel })}
              </span>
              {about?.storageQuota?.usage && about?.storageQuota?.limit ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    {t('drive.storageUsage', {
                      used: formatDriveBytes(about.storageQuota.usage, locale),
                      limit: formatDriveBytes(about.storageQuota.limit, locale),
                    })}
                  </span>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              onChange={handleUploadFileChange}
              className="hidden"
            />
            <Button
              variant="primary"
              size="sm"
              disabled={actionBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{actionBusy ? t('drive.uploading') : t('drive.uploadFile')}</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={actionBusy}
              onClick={() => setCreateNoteOpen(true)}
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              <span>{t('drive.newNote')}</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={actionBusy}
              onClick={() => setCreateFolderOpen(true)}
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>{t('drive.newFolder')}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void loadDriveView()}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{t('drive.refresh')}</span>
            </Button>
            <Button variant="ghost" size="sm" onClick={handleSignOut}>
              <LogOut className="w-3.5 h-3.5" />
              <span>{t('drive.signOut')}</span>
            </Button>
          </div>
        </div>

        {/* Navigation sections */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pt-2 border-t border-[var(--ph-border)]">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)]">
            {(
              [
                { id: 'my-drive', label: t('drive.sectionMyDrive'), icon: Folder },
                { id: 'starred', label: t('drive.sectionStarred'), icon: Star },
                { id: 'shared', label: t('drive.sectionShared'), icon: Share2 },
                { id: 'trash', label: t('drive.sectionTrash'), icon: Trash2 },
                { id: 'activity', label: t('drive.sectionActivity'), icon: Activity },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectSection(item.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                      : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {section !== 'activity' ? (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <div className="w-full sm:w-44">
                <SelectField
                  aria-label="Filter file type"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value as DriveTypeFilter)}
                >
                  <option value="all">{t('drive.filterAllTypes')}</option>
                  <option value="folder">{t('drive.filterFolders')}</option>
                  <option value="pdf">{t('drive.filterPdf')}</option>
                  <option value="workspace">{t('drive.filterWorkspace')}</option>
                  <option value="text">{t('drive.filterText')}</option>
                </SelectField>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="w-4 h-4 text-[var(--ph-text-subtle)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                <Input
                  type="search"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder={t('drive.searchPlaceholder')}
                  className="ps-9"
                />
              </div>
            </div>
          ) : null}
        </div>

        {/* Folder breadcrumbs */}
        {section === 'my-drive' && !searchText.trim() ? (
          <nav aria-label="Drive folder breadcrumbs" className="flex flex-wrap items-center gap-1 text-xs">
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <React.Fragment key={crumb.id}>
                  {idx > 0 ? (
                    <BreadcrumbArrow className="w-3.5 h-3.5 text-[var(--ph-text-subtle)]" />
                  ) : null}
                  <button
                    type="button"
                    disabled={isLast}
                    onClick={() => setBreadcrumbs((prev) => prev.slice(0, idx + 1))}
                    className={`px-2 py-1 rounded-md transition-colors ${
                      isLast
                        ? 'font-semibold text-[var(--ph-text)] cursor-default'
                        : 'text-[var(--ph-primary)] hover:bg-[var(--ph-surface-subtle)] cursor-pointer'
                    }`}
                  >
                    {idx === 0 ? t('drive.rootFolder') : crumb.name}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>
        ) : null}
      </section>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      {/* Bulk actions bar */}
      {selectedFiles.length > 0 && section !== 'activity' ? (
        <div className="rounded-xl border border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm font-medium text-[var(--ph-text)]">
            {t('drive.selectedCount', { count: selectedFiles.length })}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {section !== 'trash' ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPendingConfirm({ kind: 'trash', files: selectedFiles })}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t('drive.moveSelectedTrash')}</span>
              </Button>
            ) : null}
            <Button
              variant="danger"
              size="sm"
              onClick={() => setPendingConfirm({ kind: 'delete', files: selectedFiles })}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{t('drive.deleteSelectedForever')}</span>
            </Button>
          </div>
        </div>
      ) : null}

      {/* Main Content */}
      {section === 'activity' ? (
        <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3">
          {activityFallbackUsed ? (
            <p className="text-xs text-[var(--ph-text-muted)]">{t('drive.activityFallbackNote')}</p>
          ) : null}
          {loading ? (
            <p className="text-sm text-[var(--ph-text-muted)] py-6 text-center">
              {t('common.loading')}
            </p>
          ) : activityItems.length === 0 ? (
            <p className="text-sm text-[var(--ph-text-muted)] py-6 text-center">
              {t('drive.emptyActivity')}
            </p>
          ) : (
            <ul className="divide-y divide-[var(--ph-border)]">
              {activityItems.map((item, idx) => (
                <li
                  key={`${item.timestamp}-${idx}`}
                  className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-sm"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Activity className="w-4 h-4 text-[var(--ph-primary)] shrink-0" />
                    <span className="font-medium truncate">{item.targetTitle}</span>
                  </div>
                  <div className="text-xs text-[var(--ph-text-muted)] flex items-center gap-2 shrink-0">
                    <span className="capitalize">{item.actionType}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.actorName}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{formatDate(item.timestamp)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] divide-y divide-[var(--ph-border)]">
          {loading ? (
            <div className="p-8 text-center text-sm text-[var(--ph-text-muted)]">
              {t('common.loading')}
            </div>
          ) : files.length === 0 ? (
            <div className="p-8 text-center text-sm text-[var(--ph-text-muted)]">
              {t('drive.emptyFolder')}
            </div>
          ) : (
            files.map((file) => {
              const isFolder = file.mimeType === DRIVE_FOLDER_MIME;
              const readable = isDriveTextReadable(file.mimeType);
              const isSelected = selectedIds.has(file.id);

              return (
                <div
                  key={file.id}
                  className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:bg-[var(--ph-surface-subtle)]/50 transition-colors"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <input
                      type="checkbox"
                      aria-label={t('drive.selectCheckbox', { name: file.name })}
                      checked={isSelected}
                      onChange={() => toggleSelected(file.id)}
                      className="mt-1 h-4 w-4 rounded border-[var(--ph-border-strong)] accent-[var(--ph-primary)] cursor-pointer shrink-0"
                    />
                    <div className="mt-0.5">{renderTypeIcon(file.mimeType)}</div>
                    <div className="min-w-0 space-y-0.5">
                      {isFolder ? (
                        <button
                          type="button"
                          onClick={() => handleOpenFolder(file)}
                          className="text-sm font-semibold text-[var(--ph-text)] hover:text-[var(--ph-primary)] hover:underline text-start truncate block max-w-full cursor-pointer"
                        >
                          {file.name}
                        </button>
                      ) : (
                        <p className="text-sm font-semibold text-[var(--ph-text)] truncate">
                          {file.name}
                        </p>
                      )}
                      <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                        <span>{formatTypeLabel(file.mimeType)}</span>
                        {!isFolder ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">
                              {formatDriveBytes(file.size, locale)}
                            </span>
                          </>
                        ) : null}
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">{formatDate(file.modifiedTime)}</span>
                        {file.starred ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[var(--ph-accent)]">{t('drive.sectionStarred')}</span>
                          </>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {isFolder ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleOpenFolder(file)}
                      >
                        <span>{t('drive.actionOpenFolder')}</span>
                      </Button>
                    ) : null}

                    {readable && !file.trashed ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleOpenPreview(file)}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{t('drive.actionPreview')}</span>
                      </Button>
                    ) : null}

                    {!isFolder && !file.trashed ? (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={actionBusy}
                        onClick={() => void handleDownload(file)}
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{t('drive.actionDownload')}</span>
                      </Button>
                    ) : null}

                    {!file.trashed ? (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          title={file.starred ? t('drive.actionUnstar') : t('drive.actionStar')}
                          aria-label={file.starred ? t('drive.actionUnstar') : t('drive.actionStar')}
                          onClick={() =>
                            setPendingConfirm({
                              kind: 'star',
                              file,
                              starred: !file.starred,
                            })
                          }
                        >
                          <Star
                            className={`w-3.5 h-3.5 ${
                              file.starred
                                ? 'fill-[var(--ph-accent)] text-[var(--ph-accent)]'
                                : ''
                            }`}
                          />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          title={t('drive.actionRename')}
                          aria-label={t('drive.actionRename')}
                          onClick={() => {
                            setRenameTarget(file);
                            setRenameInput(file.name);
                          }}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          title={t('drive.actionTrash')}
                          aria-label={t('drive.actionTrash')}
                          onClick={() =>
                            setPendingConfirm({ kind: 'trash', files: [file] })
                          }
                        >
                          <Trash2 className="w-3.5 h-3.5 text-[var(--ph-danger)]" />
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setPendingConfirm({ kind: 'restore', file })}
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>{t('drive.actionRestore')}</span>
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() =>
                            setPendingConfirm({ kind: 'delete', files: [file] })
                          }
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{t('drive.actionDeleteForever')}</span>
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </section>
      )}

      {/* Create Folder Modal */}
      <Dialog open={createFolderOpen} onOpenChange={setCreateFolderOpen}>
        <DialogContent title={t('drive.createFolderTitle')}>
          <form onSubmit={handleCreateFolder} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium block">{t('drive.folderNameLabel')}</label>
              <Input
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder={t('drive.folderNamePlaceholder')}
                required
                autoFocus
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setCreateFolderOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={actionBusy || !newFolderName.trim()}>
                {t('common.create')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Create Note Modal */}
      <Dialog open={createNoteOpen} onOpenChange={setCreateNoteOpen}>
        <DialogContent title={t('drive.createNoteTitle')}>
          <form onSubmit={handleCreateNote} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium block">{t('drive.noteNameLabel')}</label>
              <Input
                value={newNoteName}
                onChange={(e) => setNewNoteName(e.target.value)}
                placeholder={t('drive.noteNamePlaceholder')}
                required
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium block">{t('drive.noteContentLabel')}</label>
              <TextArea
                rows={6}
                value={newNoteContent}
                onChange={(e) => setNewNoteContent(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setCreateNoteOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={actionBusy || !newNoteName.trim()}>
                {t('common.create')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Rename Input Modal -> chains into mandatory Confirmation Dialog */}
      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRenameTarget(null);
        }}
      >
        <DialogContent title={t('drive.renameTitle')}>
          <form onSubmit={handleRenameSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium block">{t('drive.newNameLabel')}</label>
              <Input
                value={renameInput}
                onChange={(e) => setRenameInput(e.target.value)}
                required
                autoFocus
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setRenameTarget(null)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={!renameInput.trim()}>
                {t('common.save')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Preview / Edit Text Note Modal -> Save chains into mandatory Confirmation Dialog */}
      <Dialog
        open={previewTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPreviewTarget(null);
        }}
      >
        <DialogContent
          title={previewTarget ? previewTarget.name : t('drive.previewTitle')}
          description={
            previewTarget && isDriveTextEditable(previewTarget.mimeType)
              ? t('drive.editNoteHint')
              : undefined
          }
          className="max-w-2xl"
        >
          {previewLoading ? (
            <p className="text-sm text-[var(--ph-text-muted)] py-6 text-center">
              {t('common.loading')}
            </p>
          ) : previewTarget && isDriveTextEditable(previewTarget.mimeType) ? (
            <div className="space-y-4">
              <TextArea
                rows={12}
                value={previewText}
                onChange={(e) => {
                  setPreviewText(e.target.value);
                  setPreviewDirty(true);
                }}
                className="font-mono-tabular text-xs leading-relaxed"
              />
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setPreviewTarget(null)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  disabled={!previewDirty || actionBusy}
                  onClick={() =>
                    setPendingConfirm({
                      kind: 'overwrite',
                      file: previewTarget,
                      content: previewText,
                    })
                  }
                >
                  {t('drive.saveChanges')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <pre className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4 text-xs whitespace-pre-wrap break-words max-h-96 overflow-y-auto">
                {previewText}
              </pre>
              <div className="flex justify-end">
                <Button variant="outline" onClick={() => setPreviewTarget(null)}>
                  {t('common.cancel')}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* MANDATORY Explicit Confirmation Dialog for every mutating/destructive Drive operation */}
      <Dialog
        open={pendingConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setPendingConfirm(null);
        }}
      >
        <DialogContent title={t('drive.confirmTitle')}>
          {confirmMeta ? (
            <div className="space-y-4">
              <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">
                {confirmMeta.message}
              </p>
              {confirmMeta.affectedNames && confirmMeta.affectedNames.length > 0 ? (
                <ul className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-1 text-xs text-[var(--ph-text)] max-h-40 overflow-y-auto">
                  {confirmMeta.affectedNames.slice(0, 6).map((name, index) => (
                    <li key={`${name}-${index}`} className="truncate">
                      · {name}
                    </li>
                  ))}
                  {confirmMeta.affectedNames.length > 6 ? (
                    <li className="text-[var(--ph-text-subtle)]">
                      +{confirmMeta.affectedNames.length - 6}
                    </li>
                  ) : null}
                </ul>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  disabled={actionBusy}
                  onClick={() => setPendingConfirm(null)}
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  variant={confirmMeta.destructive ? 'danger' : 'primary'}
                  disabled={actionBusy}
                  onClick={() => void executeConfirmedAction()}
                >
                  {pendingConfirm?.kind === 'delete'
                    ? t('drive.confirmDeleteButton')
                    : t('drive.confirmButton')}
                </Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
