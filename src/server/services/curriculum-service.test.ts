import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { AuthService } from '../services/auth-service';
import { CurriculumService } from './curriculum-service';

function setupCurriculumTest() {
  const conn = createDatabase(':memory:');
  runMigrations(conn.sqlite);
  seedDatabase(conn.db);
  const auth = new AuthService(conn.db);
  const curriculum = new CurriculumService(conn);
  return { conn, auth, curriculum };
}

test('Seeded curriculum covers all 6 pharmacy study years and supports FTS5 search in French and Arabic', () => {
  const { conn, curriculum } = setupCurriculumTest();
  try {
    const allModules = curriculum.listCurriculum();
    const years = new Set(allModules.map((m) => m.studyYear));
    for (let year = 1; year <= 6; year++) {
      assert.equal(years.has(year), true, `Expected seeded curriculum for year ${year}`);
    }

    const frSearch = curriculum.searchCurriculumFts('Pharmacocinétique');
    assert.ok(frSearch.modules.length >= 1);

    const chapSearch = curriculum.searchCurriculumFts('Absorption');
    assert.ok(chapSearch.chapters.length >= 1);

    const arSearch = curriculum.searchCurriculumFts('الأدوية');
    assert.ok(arSearch.modules.length >= 1);
  } finally {
    conn.close();
  }
});

test('Curriculum modules and chapters can be created, updated, and deleted with FTS5 sync', async () => {
  const { conn, auth, curriculum } = setupCurriculumTest();
  try {
    const admin = await auth.claimInitialAdmin({
      username: 'curr.admin',
      fullName: 'Curriculum Admin',
      password: 'AdminPassword12345',
    });

    const createdMod = curriculum.createModule(admin.id, {
      code: 'Y5-BIOPHARM',
      studyYear: 5,
      semester: 1,
      titleFr: 'Biopharmacie avancée',
      titleAr: 'الصيدلة الحيوية المتقدمة',
      descriptionFr: 'Libération prolongée et bioéquivalence.',
      descriptionAr: 'الإطلاق الممتد والتكافؤ الحيوي.',
      coefficient: 3,
      sortOrder: 10,
    });

    assert.equal(createdMod.code, 'Y5-BIOPHARM');

    const createdChap = curriculum.createChapter(admin.id, {
      moduleId: createdMod.id,
      slug: 'bioequivalence-in-vivo',
      titleFr: 'Études de bioéquivalence',
      titleAr: 'دراسات التكافؤ الحيوي',
      summaryFr: 'AUC, Cmax et intervalles de confiance.',
      summaryAr: 'المساحة تحت المنحنى والتركيز الأقصى.',
      sortOrder: 1,
    });

    const searchAfterCreate = curriculum.searchCurriculumFts('bioéquivalence');
    assert.ok(searchAfterCreate.chapters.some((c) => c.id === createdChap.id));

    const updatedMod = curriculum.updateModule(admin.id, createdMod.id, {
      titleFr: 'Biopharmacie clinique et galénique',
    });
    assert.equal(updatedMod.titleFr, 'Biopharmacie clinique et galénique');

    curriculum.deleteModule(admin.id, createdMod.id);
    const searchAfterDelete = curriculum.searchCurriculumFts('bioéquivalence');
    assert.equal(
      searchAfterDelete.chapters.some((c) => c.id === createdChap.id),
      false
    );
  } finally {
    conn.close();
  }
});
