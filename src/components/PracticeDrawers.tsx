import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  ExternalLink,
  FileText,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { RichMathText } from './RichMathText';
import { useI18n } from '../i18n/I18nContext';
import {
  ApiClientError,
  askQuestionAiChat,
  type AiChatMessage,
  type ModuleItem,
  type StudentQuestionItem,
} from '../lib/api';
import {
  filterStudentFacingCurriculumNote,
  flattenModuleChapters,
  getModuleDisplayTitle,
} from '../lib/curriculumDisplay';

function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

interface CourseReferenceDrawerProps {
  open: boolean;
  onClose: () => void;
  question: StudentQuestionItem;
  moduleItem: ModuleItem | null;
}

export function CourseReferenceDrawer({
  open,
  onClose,
  question,
  moduleItem,
}: CourseReferenceDrawerProps) {
  const { locale, t } = useI18n();

  if (!open) return null;

  const flatChapters = flattenModuleChapters(moduleItem ?? undefined, locale);
  const activeChapter = flatChapters.find((c) => c.id === question.chapterId) ?? null;
  const resources = moduleItem?.resources ?? [];
  const prioritizedResources = [...resources].sort((a, b) => {
    const aChap = question.chapterId && a.chapterId === question.chapterId ? 0 : 1;
    const bChap = question.chapterId && b.chapterId === question.chapterId ? 0 : 1;
    if (aChap !== bChap) return aChap - bChap;
    const aRef = a.resourceKind === 'reference' ? 0 : 1;
    const bRef = b.resourceKind === 'reference' ? 0 : 1;
    return aRef - bRef;
  });

  const moduleTitle = moduleItem
    ? getModuleDisplayTitle(moduleItem, locale)
    : locale === 'ar'
      ? question.moduleTitleAr || question.moduleTitleFr
      : question.moduleTitleFr || question.moduleTitleAr;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={t('practice.courseDrawerTitle')}
      data-testid="course-reference-drawer"
    >
      <div className="absolute inset-0" onClick={onClose} aria-hidden="true" />
      <aside className="relative z-10 w-full max-w-lg h-full bg-[var(--ph-surface)] border-s border-[var(--ph-border)] shadow-xl flex flex-col">
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[var(--ph-border)]">
          <div className="flex items-center gap-2 min-w-0">
            <BookOpen className="w-4 h-4 text-[var(--ph-primary)] shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-mono-tabular font-semibold text-[var(--ph-primary)]">
                {question.moduleCode}
              </p>
              <h2 className="text-sm font-bold truncate">{moduleTitle}</h2>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={onClose} aria-label={t('common.close')}>
            <X className="w-4 h-4" />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-sm">
          {activeChapter ? (
            <section className="rounded-xl border border-[var(--ph-primary)]/30 bg-[var(--ph-primary-soft)]/35 p-4 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ph-primary)]">
                {t('practice.courseDrawerActiveChapter')}
              </p>
              <h3 className="font-semibold text-[var(--ph-text)]">{activeChapter.label}</h3>
              {(() => {
                const chapterSummary = filterStudentFacingCurriculumNote(
                  locale === 'ar'
                    ? activeChapter.summaryAr || activeChapter.summaryFr
                    : activeChapter.summaryFr || activeChapter.summaryAr
                );
                return chapterSummary ? (
                  <RichMathText
                    content={chapterSummary}
                    className="text-xs text-[var(--ph-text-muted)]"
                  />
                ) : null;
              })()}
            </section>
          ) : null}

          {(() => {
            const modSummary = filterStudentFacingCurriculumNote(
              locale === 'ar'
                ? moduleItem?.descriptionAr || moduleItem?.descriptionFr
                : moduleItem?.descriptionFr || moduleItem?.descriptionAr
            );
            return modSummary ? (
              <section className="space-y-1.5">
                <p className="text-xs font-semibold text-[var(--ph-text-muted)]">
                  {t('practice.courseDrawerModuleSummary')}
                </p>
                <RichMathText content={modSummary} className="text-xs text-[var(--ph-text)]" />
              </section>
            ) : null;
          })()}

          <section className="space-y-2.5">
            <p className="text-xs font-semibold text-[var(--ph-text-muted)]">
              {t('library.resourcesTitle')} ({prioritizedResources.length})
            </p>
            {prioritizedResources.length === 0 ? (
              <p className="text-xs text-[var(--ph-text-subtle)] rounded-lg border border-[var(--ph-border)] p-3">
                {t('practice.courseDrawerNoResources')}
              </p>
            ) : (
              <div className="space-y-2">
                {prioritizedResources.map((res) => {
                  const resTitle =
                    locale === 'ar' ? res.titleAr || res.title : res.title || res.titleAr;
                  const linkedChap =
                    locale === 'ar'
                      ? res.chapterTitleAr || res.chapterTitleFr
                      : res.chapterTitleFr || res.chapterTitleAr;
                  const isLinked = Boolean(question.chapterId && res.chapterId === question.chapterId);
                  return (
                    <div
                      key={res.id}
                      className={`rounded-lg border p-3 space-y-1 text-xs ${
                        isLinked
                          ? 'border-[var(--ph-primary)]/40 bg-[var(--ph-primary-soft)]/25'
                          : 'border-[var(--ph-border)] bg-[var(--ph-surface-subtle)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0">
                          <FileText className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--ph-primary)]" />
                          <div className="min-w-0 space-y-0.5">
                            <p className="font-medium text-[var(--ph-text)]">{resTitle}</p>
                            <p className="text-[11px] font-mono-tabular text-[var(--ph-text-subtle)] truncate">
                              {res.originalFilename}
                            </p>
                            {linkedChap ? (
                              <p className="text-[11px] text-[var(--ph-text-muted)]">
                                {linkedChap}
                              </p>
                            ) : null}
                          </div>
                        </div>
                        {isSafeHttpUrl(res.webViewLink) ? (
                          <a
                            href={res.webViewLink!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ph-primary)] hover:underline shrink-0"
                          >
                            <span>{t('library.openOnDriveBtn')}</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {flatChapters.length > 0 ? (
            <section className="space-y-2 border-t border-[var(--ph-border)] pt-4">
              <p className="text-xs font-semibold text-[var(--ph-text-muted)]">
                {t('common.chapters')} ({flatChapters.length})
              </p>
              <ul className="space-y-1.5 text-xs">
                {flatChapters.slice(0, 14).map((chap) => (
                  <li
                    key={chap.id}
                    className={`rounded-md px-2.5 py-1.5 border ${
                      chap.id === question.chapterId
                        ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] font-semibold text-[var(--ph-primary)]'
                        : 'border-[var(--ph-border)] text-[var(--ph-text-muted)]'
                    }`}
                  >
                    {chap.label}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </aside>
    </div>
  );
}

interface AiFollowUpChatDrawerProps {
  open: boolean;
  onClose: () => void;
  question: StudentQuestionItem;
  canonicalSolution?: string | null;
  studentAttempt?: string | null;
  messages: AiChatMessage[];
  onMessagesChange: (questionId: string, nextMessages: AiChatMessage[]) => void;
}

export function AiFollowUpChatDrawer({
  open,
  onClose,
  question,
  canonicalSolution,
  studentAttempt,
  messages,
  onMessagesChange,
}: AiFollowUpChatDrawerProps) {
  const { locale, t } = useI18n();
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [open, messages.length]);

  useEffect(() => {
    setChatError(null);
  }, [question.id]);

  if (!open) return null;

  async function sendMessage(textToSend: string) {
    const clean = textToSend.trim();
    if (!clean || sending) return;

    setChatError(null);
    const optimistic: AiChatMessage[] = [...messages, { role: 'user', content: clean }];
    onMessagesChange(question.id, optimistic);
    setInputText('');
    setSending(true);

    try {
      const res = await askQuestionAiChat(question.id, {
        message: clean,
        history: messages.slice(-6),
        canonicalSolution: canonicalSolution ?? question.aiSolution ?? null,
        studentAttempt: studentAttempt?.trim() || null,
      });
      onMessagesChange(question.id, [...optimistic, { role: 'assistant', content: res.reply }]);
    } catch (err) {
      setChatError(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setSending(false);
    }
  }

  const starterPrompts =
    locale === 'ar'
      ? ['اشرح لي الخطوة الرياضية بالتفصيل', 'ما هي الأخطاء الشائعة في هذا السؤال؟']
      : ['Expliquer la formule pas à pas', 'Quels sont les pièges fréquents ici ?'];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={t('practice.chatDrawerTitle')}
      data-testid="ai-chat-drawer"
    >
      <div className="absolute inset-0" onClick={onClose} aria-hidden="true" />
      <aside className="relative z-10 w-full max-w-lg h-full bg-[var(--ph-surface)] border-s border-[var(--ph-border)] shadow-xl flex flex-col">
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[var(--ph-border)]">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-4 h-4 text-[var(--ph-primary)] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold">{t('practice.chatDrawerTitle')}</h2>
              <p className="text-[11px] text-[var(--ph-text-muted)] truncate">
                {question.moduleCode} · {question.sourceQuestionRef || question.questionType}
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={onClose} aria-label={t('common.close')}>
            <X className="w-4 h-4" />
          </Button>
        </div>

        {/* Scoped active question context preview */}
        <div className="px-5 py-2.5 border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-xs text-[var(--ph-text-muted)]">
          <p className="line-clamp-2 font-medium text-[var(--ph-text)]">{question.stem}</p>
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {messages.length === 0 ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4 space-y-3 text-xs">
              <div className="flex items-center gap-2 font-semibold text-[var(--ph-primary)]">
                <MessageSquare className="w-4 h-4 shrink-0" />
                <span>{t('practice.chatDrawerEmptyTitle')}</span>
              </div>
              <p className="text-[var(--ph-text-muted)] leading-relaxed">
                {t('practice.chatDrawerEmptyDesc')}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {starterPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={sending}
                    onClick={() => void sendMessage(prompt)}
                    className="px-2.5 py-1 rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] hover:border-[var(--ph-primary)] text-xs text-[var(--ph-text)] transition-colors cursor-pointer"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg, idx) => (
              <div
                key={idx}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[90%] rounded-xl px-3.5 py-2.5 text-sm ${
                    msg.role === 'user'
                      ? 'bg-[var(--ph-primary)] text-[var(--ph-primary-fg)]'
                      : 'border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text)]'
                  }`}
                >
                  {msg.role === 'user' ? (
                    <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                  ) : (
                    <RichMathText
                      content={msg.content}
                      dir={question.language === 'ar' ? 'rtl' : 'ltr'}
                      className="text-sm"
                    />
                  )}
                </div>
              </div>
            ))
          )}

          {sending ? (
            <div className="flex justify-start">
              <div className="inline-flex items-center gap-2 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] px-3.5 py-2 text-xs text-[var(--ph-text-muted)]">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--ph-primary)]" />
                <span>{t('practice.chatThinking')}</span>
              </div>
            </div>
          ) : null}

          {chatError ? (
            <div
              role="alert"
              className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-3 py-2 text-xs text-[var(--ph-danger)]"
            >
              {chatError}
            </div>
          ) : null}
          <div ref={bottomRef} />
        </div>

        {/* Input bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendMessage(inputText);
          }}
          className="p-4 border-t border-[var(--ph-border)] bg-[var(--ph-surface)] flex items-center gap-2"
        >
          <Input
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={t('practice.chatInputPlaceholder')}
            disabled={sending}
            maxLength={2000}
            aria-label={t('practice.chatInputPlaceholder')}
          />
          <Button type="submit" size="sm" disabled={sending || !inputText.trim()}>
            <Send className="w-4 h-4" />
          </Button>
        </form>
      </aside>
    </div>
  );
}
