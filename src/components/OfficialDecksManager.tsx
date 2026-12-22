import React, { useCallback, useEffect, useState } from 'react';
import { Edit2, Layers, Plus, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField, TextArea } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  type DeckItem,
  type FlashcardItem,
  type ModuleItem,
} from '../lib/api';
import { flattenModuleChapters, getModuleDisplayTitle } from '../lib/curriculumDisplay';

interface OfficialDecksManagerProps {
  modules: ModuleItem[];
}

export function OfficialDecksManager({ modules }: OfficialDecksManagerProps) {
  const { locale, t } = useI18n();
  const [decks, setDecks] = useState<DeckItem[]>([]);
  const [selectedDeck, setSelectedDeck] = useState<DeckItem | null>(null);
  const [cards, setCards] = useState<FlashcardItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Deck Dialog
  const [deckDialogOpen, setDeckDialogOpen] = useState(false);
  const [editingDeck, setEditingDeck] = useState<DeckItem | null>(null);
  const [deckTitleFr, setDeckTitleFr] = useState('');
  const [deckTitleAr, setDeckTitleAr] = useState('');
  const [deckDescFr, setDeckDescFr] = useState('');
  const [deckDescAr, setDeckDescAr] = useState('');
  const [deckModuleId, setDeckModuleId] = useState('');
  const [deckChapterId, setDeckChapterId] = useState('');

  // Card Dialog
  const [cardDialogOpen, setCardDialogOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<FlashcardItem | null>(null);
  const [cardFront, setCardFront] = useState('');
  const [cardBack, setCardBack] = useState('');
  const [cardHints, setCardHints] = useState('');
  const [cardLanguage, setCardLanguage] = useState<'fr' | 'ar'>('fr');
  const [cardChapterId, setCardChapterId] = useState('');

  const loadDecks = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ decks: DeckItem[] }>('/api/decks?scope=official');
      setDecks(res.decks);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load official decks');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDeckCards = useCallback(async (deckId: string) => {
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ deck: DeckItem; cards: FlashcardItem[] }>(
        `/api/decks/${deckId}/cards`
      );
      setSelectedDeck(res.deck);
      setCards(res.cards);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load flashcards');
    }
  }, []);

  useEffect(() => {
    void loadDecks();
  }, [loadDecks]);

  function openCreateDeck() {
    setEditingDeck(null);
    setDeckTitleFr('');
    setDeckTitleAr('');
    setDeckDescFr('');
    setDeckDescAr('');
    setDeckModuleId('');
    setDeckChapterId('');
    setDeckDialogOpen(true);
  }

  function openEditDeck(deck: DeckItem) {
    setEditingDeck(deck);
    setDeckTitleFr(deck.titleFr);
    setDeckTitleAr(deck.titleAr);
    setDeckDescFr(deck.descriptionFr);
    setDeckDescAr(deck.descriptionAr);
    setDeckModuleId(deck.moduleId ?? '');
    setDeckChapterId(deck.chapterId ?? '');
    setDeckDialogOpen(true);
  }

  async function handleSaveDeck(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const payload = {
        titleFr: deckTitleFr.trim(),
        titleAr: deckTitleAr.trim() || undefined,
        descriptionFr: deckDescFr.trim(),
        descriptionAr: deckDescAr.trim(),
        moduleId: deckModuleId || null,
        chapterId: deckChapterId || null,
      };
      if (editingDeck) {
        await apiFetch(`/api/staff/decks/${editingDeck.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/staff/decks', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setDeckDialogOpen(false);
      await loadDecks();
      if (selectedDeck && editingDeck?.id === selectedDeck.id) {
        await loadDeckCards(selectedDeck.id);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to save official deck');
    }
  }

  async function handleDeleteDeck(deckId: string) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/staff/decks/${deckId}`, { method: 'DELETE' });
      if (selectedDeck?.id === deckId) {
        setSelectedDeck(null);
        setCards([]);
      }
      await loadDecks();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to delete official deck');
    }
  }

  function openCreateCard() {
    setEditingCard(null);
    setCardFront('');
    setCardBack('');
    setCardHints('');
    setCardLanguage('fr');
    setCardChapterId(selectedDeck?.chapterId ?? '');
    setCardDialogOpen(true);
  }

  function openEditCard(card: FlashcardItem) {
    setEditingCard(card);
    setCardFront(card.frontText);
    setCardBack(card.backText);
    setCardHints(card.hints);
    setCardLanguage(card.language);
    setCardChapterId(card.chapterId ?? '');
    setCardDialogOpen(true);
  }

  async function handleSaveCard(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDeck) return;
    setErrorMsg(null);
    try {
      const payload = {
        frontText: cardFront.trim(),
        backText: cardBack.trim(),
        hints: cardHints.trim(),
        language: cardLanguage,
        moduleId: selectedDeck.moduleId,
        chapterId: cardChapterId || selectedDeck.chapterId || null,
      };
      if (editingCard) {
        await apiFetch(`/api/staff/flashcards/${editingCard.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch(`/api/staff/decks/${selectedDeck.id}/cards`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setCardDialogOpen(false);
      await loadDeckCards(selectedDeck.id);
      await loadDecks();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to save flashcard');
    }
  }

  async function handleDeleteCard(cardId: string) {
    if (!selectedDeck) return;
    setErrorMsg(null);
    try {
      await apiFetch(`/api/staff/flashcards/${cardId}`, { method: 'DELETE' });
      await loadDeckCards(selectedDeck.id);
      await loadDecks();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to delete flashcard');
    }
  }

  const deckModuleChapters = flattenModuleChapters(
    modules.find((m) => m.id === deckModuleId),
    locale
  );
  const selectedDeckModuleChapters = flattenModuleChapters(
    modules.find((m) => m.id === selectedDeck?.moduleId),
    locale
  );

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold">{t('admin.officialDecksTitle')}</h2>
          <p className="text-sm text-[var(--ph-text-muted)]">{t('admin.officialDecksDesc')}</p>
        </div>
        <Button onClick={openCreateDeck} className="shrink-0">
          <Plus className="w-4 h-4" />
          <span>{t('admin.newOfficialDeck')}</span>
        </Button>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Official Decks List */}
        <div className="lg:col-span-5 space-y-3">
          {loading ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
              {t('common.loading')}
            </div>
          ) : decks.length === 0 ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
              {t('revise.noDecks')}
            </div>
          ) : (
            decks.map((deck) => {
              const isSelected = selectedDeck?.id === deck.id;
              return (
                <div
                  key={deck.id}
                  className={`rounded-xl border p-4 space-y-3 transition-colors ${
                    isSelected
                      ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)]'
                      : 'border-[var(--ph-border)] bg-[var(--ph-surface)]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => void loadDeckCards(deck.id)}
                      className="text-start flex-1 space-y-1 cursor-pointer"
                    >
                      <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                        {deck.moduleCode ? (
                          <>
                            <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                              {deck.moduleCode}
                            </span>
                            <span aria-hidden="true">·</span>
                          </>
                        ) : null}
                        <span>{t('revise.officialDeckLabel')}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">
                          {t('revise.deckCardsCount', { count: deck.cardCount })}
                        </span>
                      </div>
                      <h3 className="text-sm font-semibold">
                        {locale === 'ar' ? deck.titleAr : deck.titleFr}
                      </h3>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={t('revise.editDeck')}
                        onClick={() => openEditDeck(deck)}
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        aria-label={t('revise.deleteDeck')}
                        onClick={() => void handleDeleteDeck(deck.id)}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Selected Official Deck Cards */}
        <div className="lg:col-span-7">
          {!selectedDeck ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)] space-y-2">
              <Layers className="w-6 h-6 mx-auto text-[var(--ph-text-subtle)]" />
              <p>{t('revise.viewAllCards')}</p>
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ph-border)] pb-3">
                <div>
                  <h3 className="text-base font-semibold">
                    {locale === 'ar' ? selectedDeck.titleAr : selectedDeck.titleFr}
                  </h3>
                  <p className="text-xs text-[var(--ph-text-muted)] font-mono-tabular">
                    {t('revise.deckCardsCount', { count: cards.length })}
                  </p>
                </div>
                <Button size="sm" onClick={openCreateCard}>
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t('revise.addCard')}</span>
                </Button>
              </div>

              {cards.length === 0 ? (
                <p className="text-sm text-[var(--ph-text-muted)] py-4">
                  {t('revise.noCardsInDeck')}
                </p>
              ) : (
                <div className="space-y-3">
                  {cards.map((card) => (
                    <div
                      key={card.id}
                      className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div
                          dir={card.language === 'ar' ? 'rtl' : 'ltr'}
                          className="space-y-1 flex-1"
                        >
                          <p className="text-sm font-semibold">{card.frontText}</p>
                          <p className="text-xs text-[var(--ph-text-muted)] whitespace-pre-line">
                            {card.backText}
                          </p>
                          {card.hints ? (
                            <p className="text-xs text-[var(--ph-accent)]">{card.hints}</p>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={t('revise.editCard')}
                            onClick={() => openEditCard(card)}
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            aria-label={t('revise.deleteCard')}
                            onClick={() => void handleDeleteCard(card.id)}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Official Deck Create/Edit Dialog */}
      <Dialog open={deckDialogOpen} onOpenChange={setDeckDialogOpen}>
        <DialogContent
          title={editingDeck ? t('admin.editOfficialDeck') : t('admin.newOfficialDeck')}
        >
          <form onSubmit={handleSaveDeck} className="space-y-4">
            <div>
              <label htmlFor="off-deck-title-fr" className="block text-xs font-medium mb-1">
                {t('revise.deckTitleFr')}
              </label>
              <Input
                id="off-deck-title-fr"
                required
                value={deckTitleFr}
                onChange={(e) => setDeckTitleFr(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="off-deck-title-ar" className="block text-xs font-medium mb-1">
                {t('revise.deckTitleAr')}
              </label>
              <Input
                id="off-deck-title-ar"
                dir="rtl"
                value={deckTitleAr}
                onChange={(e) => setDeckTitleAr(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="off-deck-mod" className="block text-xs font-medium mb-1">
                  {t('practice.filterModule')}
                </label>
                <SelectField
                  id="off-deck-mod"
                  value={deckModuleId}
                  onChange={(e) => {
                    setDeckModuleId(e.target.value);
                    setDeckChapterId('');
                  }}
                >
                  <option value="">{t('revise.filterModuleAll')}</option>
                  {modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.officialCode ?? m.code} — {getModuleDisplayTitle(m, locale)}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <label htmlFor="off-deck-chap" className="block text-xs font-medium mb-1">
                  {t('practice.filterChapter')}
                </label>
                <SelectField
                  id="off-deck-chap"
                  value={deckChapterId}
                  disabled={!deckModuleId}
                  onChange={(e) => setDeckChapterId(e.target.value)}
                >
                  <option value="">{t('practice.filterAllChapters')}</option>
                  {deckModuleChapters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </SelectField>
              </div>
            </div>
            <div>
              <label htmlFor="off-deck-desc-fr" className="block text-xs font-medium mb-1">
                {t('revise.deckDescFr')}
              </label>
              <TextArea
                id="off-deck-desc-fr"
                rows={2}
                value={deckDescFr}
                onChange={(e) => setDeckDescFr(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="off-deck-desc-ar" className="block text-xs font-medium mb-1">
                {t('revise.deckDescAr')}
              </label>
              <TextArea
                id="off-deck-desc-ar"
                dir="rtl"
                rows={2}
                value={deckDescAr}
                onChange={(e) => setDeckDescAr(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setDeckDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{t('common.save')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Official Card Create/Edit Dialog */}
      <Dialog open={cardDialogOpen} onOpenChange={setCardDialogOpen}>
        <DialogContent title={editingCard ? t('revise.editCard') : t('revise.addCard')}>
          <form onSubmit={handleSaveCard} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="off-card-lang" className="block text-xs font-medium mb-1">
                  {t('revise.languageLabel')}
                </label>
                <SelectField
                  id="off-card-lang"
                  value={cardLanguage}
                  onChange={(e) => setCardLanguage(e.target.value as 'fr' | 'ar')}
                >
                  <option value="fr">{t('common.languageFr')}</option>
                  <option value="ar">{t('common.languageAr')}</option>
                </SelectField>
              </div>
              {selectedDeckModuleChapters.length > 0 ? (
                <div>
                  <label htmlFor="off-card-chap" className="block text-xs font-medium mb-1">
                    {t('practice.filterChapter')}
                  </label>
                  <SelectField
                    id="off-card-chap"
                    value={cardChapterId}
                    onChange={(e) => setCardChapterId(e.target.value)}
                  >
                    <option value="">{t('practice.filterAllChapters')}</option>
                    {selectedDeckModuleChapters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </SelectField>
                </div>
              ) : null}
            </div>
            <div>
              <label htmlFor="off-card-front" className="block text-xs font-medium mb-1">
                {t('revise.frontTextLabel')}
              </label>
              <TextArea
                id="off-card-front"
                dir={cardLanguage === 'ar' ? 'rtl' : 'ltr'}
                required
                rows={3}
                value={cardFront}
                onChange={(e) => setCardFront(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="off-card-back" className="block text-xs font-medium mb-1">
                {t('revise.backTextLabel')}
              </label>
              <TextArea
                id="off-card-back"
                dir={cardLanguage === 'ar' ? 'rtl' : 'ltr'}
                required
                rows={4}
                value={cardBack}
                onChange={(e) => setCardBack(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="off-card-hints" className="block text-xs font-medium mb-1">
                {t('revise.hintsLabel')}
              </label>
              <Input
                id="off-card-hints"
                dir={cardLanguage === 'ar' ? 'rtl' : 'ltr'}
                value={cardHints}
                onChange={(e) => setCardHints(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setCardDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{t('common.save')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
