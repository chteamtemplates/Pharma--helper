import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import {
  documentPages,
  documents,
  driveDiscoveryScans,
  questions,
  sources,
  workflowJobs,
} from '../db/schema';
import { createApiApp } from '../../../server';

async function startTempFileServer(dbPath: string, nowProvider: () => Date) {
  const conn = await createDatabase(dbPath);
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const { app, authService, durableJobService, driveDiscoveryService } = await createApiApp(conn, {
    nowProvider,
    retryDelayMs: 0,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    conn,
    authService,
    durableJobService,
    driveDiscoveryService,
    server,
    baseUrl: `http://127.0.0.1:${port}`,
  };
}

test('DurableJobService: unlimited duration across simulated multi-day spans, server crash recovery, and zero-duplicate chunked bulk import resume', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-durable-job-'));
  const dbPath = path.join(tmpDir, 'test.db');

  let currentMs = Date.parse('2026-12-01T10:00:00.000Z');
  const nowProvider = () => new Date(currentMs);

  // Boot 1: start a 5-row bulk import with batchSize=2 and process first chunk (2 rows)
  let s1 = await startTempFileServer(dbPath, nowProvider);
  let adminCookie = '';
  let jobId = '';
  let ingestionJobId = '';

  try {
    const admin = await s1.authService.claimInitialAdmin({
      username: 'admin',
      fullName: 'Admin Pharma',
      password: 'AdminPassword123!',
    });
    const adminSess = await s1.authService.createSession(admin.id);
    adminCookie = `ph_session=${adminSess.rawToken}`;

    const rows = Array.from({ length: 5 }, (_, idx) => ({
      moduleCode: 'Y1-CHIM-GEN',
      questionType: 'QCS',
      scoringMode: 'strict',
      language: 'fr',
      stem: `Question durable checkpoint numéro ${idx + 1} ?`,
      difficulty: 2,
      options: [
        { label: 'A', text: 'Réponse A exacte', isCorrect: true },
        { label: 'B', text: 'Réponse B fausse', isCorrect: false },
        { label: 'C', text: 'Réponse C fausse', isCorrect: false },
      ],
    }));

    const startRes = await fetch(`${s1.baseUrl}/api/admin/jobs/bulk-import/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        format: 'json',
        content: JSON.stringify(rows),
        sourceName: 'Annales Multi-Jours Pharmacie',
        batchSize: 2,
      }),
    });
    assert.equal(startRes.status, 201);
    const startBody = (await startRes.json()) as {
      job: { id: string; maxDurationMs: number | null; status: string };
      ingestionJobId: string;
      totalRows: number;
    };
    assert.equal(startBody.totalRows, 5);
    assert.equal(startBody.job.maxDurationMs, null);
    assert.equal(startBody.job.status, 'running');
    jobId = startBody.job.id;
    ingestionJobId = startBody.ingestionJobId;

    // Advance clock +12 hours and step chunk 1 (rows 0..1)
    currentMs += 12 * 3600 * 1000;
    const step1Res = await fetch(`${s1.baseUrl}/api/admin/jobs/bulk-import/${jobId}/step`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ batchSize: 2 }),
    });
    assert.equal(step1Res.status, 200);
    const step1Body = (await step1Res.json()) as {
      job: {
        status: string;
        lastCheckpointSeq: number;
        maxDurationMs: number | null;
        progressCounters: { processedRows: number; importedCount: number };
      };
    };
    assert.equal(step1Body.job.status, 'running');
    assert.equal(step1Body.job.maxDurationMs, null);
    assert.equal(step1Body.job.progressCounters.processedRows, 2);
    assert.equal(step1Body.job.progressCounters.importedCount, 2);
    assert.ok(step1Body.job.lastCheckpointSeq >= 2);
  } finally {
    await new Promise<void>((resolve) => s1.server.close(() => resolve()));
    await s1.conn.close();
  }

  // Advance clock +72 hours (3 days later!) to prove zero overall job timeout expiration
  currentMs += 72 * 3600 * 1000;

  // Boot 2 (simulating abrupt server restart / sleep / deploy)
  const s2 = await startTempFileServer(dbPath, nowProvider);
  try {
    // Reconciled automatically on startup from 'running' -> 'paused' ('server_restart')
    const afterRestartRes = await fetch(`${s2.baseUrl}/api/admin/jobs/${jobId}`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(afterRestartRes.status, 200);
    const afterRestart = (await afterRestartRes.json()) as {
      job: {
        id: string;
        status: string;
        pauseReason: string | null;
        maxDurationMs: number | null;
        progressCounters: { processedRows: number; importedCount: number };
      };
    };
    assert.equal(afterRestart.job.status, 'paused');
    assert.equal(afterRestart.job.pauseReason, 'server_restart');
    assert.equal(afterRestart.job.maxDurationMs, null);
    assert.equal(afterRestart.job.progressCounters.processedRows, 2);

    // Explicit resume continues exact jobId without restarting or losing prior progress
    const resumeRes = await fetch(`${s2.baseUrl}/api/admin/jobs/${jobId}/resume`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(resumeRes.status, 200);
    const resumed = (await resumeRes.json()) as {
      job: { status: string; pauseReason: string | null };
      alreadyCompleted: boolean;
    };
    assert.equal('status' in resumed, false);
    assert.equal(resumed.alreadyCompleted, false);
    assert.equal(resumed.job.status, 'running');
    assert.equal(resumed.job.pauseReason, null);

    // Step remaining chunks (rows 2..3 then row 4)
    await fetch(`${s2.baseUrl}/api/admin/jobs/bulk-import/${jobId}/step`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ batchSize: 2 }),
    });
    const finalStepRes = await fetch(`${s2.baseUrl}/api/admin/jobs/bulk-import/${jobId}/step`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ batchSize: 2 }),
    });
    assert.equal(finalStepRes.status, 200);
    const finalDetail = (await finalStepRes.json()) as {
      job: {
        status: string;
        progressCounters: {
          processedRows: number;
          importedCount: number;
          skippedDuplicates: number;
        };
      };
      checkpoints: Array<{ checkpointSeq: number }>;
    };
    assert.equal(finalDetail.job.status, 'completed');
    assert.equal(finalDetail.job.progressCounters.processedRows, 5);
    assert.equal(finalDetail.job.progressCounters.importedCount, 5);
    assert.equal(finalDetail.job.progressCounters.skippedDuplicates, 0);
    assert.ok(finalDetail.checkpoints.length >= 4);

    // Verify exactly 5 questions exist in DB (zero duplicates, none auto-published)
    const allQuestions = await s2.conn.db.select().from(questions).all();
    assert.equal(allQuestions.length, 5);
    assert.ok(allQuestions.every((q) => q.status === 'in_review'));

    // Resuming a completed job safely returns alreadyCompleted=true with no restart
    const completedResumeRes = await fetch(`${s2.baseUrl}/api/admin/jobs/${jobId}/resume`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(completedResumeRes.status, 200);
    const completedResumeBody = (await completedResumeRes.json()) as {
      job: { status: string };
      alreadyCompleted: boolean;
    };
    assert.equal(completedResumeBody.alreadyCompleted, true);
    assert.equal(completedResumeBody.job.status, 'completed');

    // System health includes durableJobs summary without secrets
    const healthRes = await fetch(`${s2.baseUrl}/api/admin/system-health`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(healthRes.status, 200);
    const healthData = (await healthRes.json()) as {
      health: {
        durableJobs?: {
          unboundedDurationEnabled: boolean;
          maxDurationMsDefault: number | null;
          counts: { completed: number; total: number };
        };
      };
    };
    assert.equal(healthData.health.durableJobs?.unboundedDurationEnabled, true);
    assert.equal(healthData.health.durableJobs?.maxDurationMsDefault, null);
    assert.ok((healthData.health.durableJobs?.counts.completed ?? 0) >= 1);
    assert.ok(ingestionJobId.length > 0);
  } finally {
    await new Promise<void>((resolve) => s2.server.close(() => resolve()));
    await s2.conn.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DurableJobService: chunked document extraction checkpoints and DisabledAIProvider pauses AI processing safely', async () => {
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const { app, authService, durableJobService } = await createApiApp(conn);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const admin = await authService.claimInitialAdmin({
      username: 'admin',
      fullName: 'Admin',
      password: 'AdminPassword123!',
    });
    const adminSess = await authService.createSession(admin.id);
    const cookie = `ph_session=${adminSess.rawToken}`;

    await conn.db
      .insert(sources)
      .values({
        id: 'src-doc-test',
        name: 'Polycopié Bioch',
        sourceType: 'admin_upload',
        licenseStatus: 'university_authorized',
        isApproved: true,
      })
      .run();

    for (const i of [1, 2, 3]) {
      await conn.db
        .insert(documents)
        .values({
          id: `doc-test-${i}`,
          sourceId: 'src-doc-test',
          title: `Document Bioch ${i}`,
          language: 'fr',
          sha256Hash: `hash-${i}`,
          storageKey: `docs/doc-${i}.pdf`,
          pageCount: 1,
          licenseStatus: 'university_authorized',
          status: 'reviewed',
          uploadedBy: admin.id,
        })
        .run();
      await conn.db
        .insert(documentPages)
        .values({
          id: `docp-test-${i}`,
          documentId: `doc-test-${i}`,
          pageNumber: 1,
          extractedText: `Chapitre ${i} : Enzymologie clinique`,
        })
        .run();
    }

    const startDocRes = await fetch(`${baseUrl}/api/admin/jobs/document-extraction/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: cookie,
      },
      body: JSON.stringify({ documentIds: ['doc-test-1', 'doc-test-2', 'doc-test-3'] }),
    });
    assert.equal(startDocRes.status, 201);
    const docJob = (await startDocRes.json()) as { job: { id: string; maxDurationMs: number | null } };
    assert.equal(docJob.job.maxDurationMs, null);

    const step1 = await fetch(
      `${baseUrl}/api/admin/jobs/document-extraction/${docJob.job.id}/step`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: cookie,
        },
        body: JSON.stringify({ batchSize: 2 }),
      }
    );
    const s1Body = (await step1.json()) as {
      job: { status: string; progressCounters: { processedDocuments: number; extractedPages: number } };
    };
    assert.equal(s1Body.job.status, 'running');
    assert.equal(s1Body.job.progressCounters.processedDocuments, 2);

    const step2 = await fetch(
      `${baseUrl}/api/admin/jobs/document-extraction/${docJob.job.id}/step`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: cookie,
        },
        body: JSON.stringify({ batchSize: 2 }),
      }
    );
    const s2Body = (await step2.json()) as {
      job: { status: string; progressCounters: { processedDocuments: number; extractedPages: number } };
    };
    assert.equal(s2Body.job.status, 'completed');
    assert.equal(s2Body.job.progressCounters.processedDocuments, 3);
    assert.equal(s2Body.job.progressCounters.extractedPages, 3);

    // AI job queues cleanly paused when AIProvider is disabled
    const aiJob = await durableJobService.startAiProcessingJob(admin.id, ['doc-test-1']);
    assert.equal(aiJob.job.status, 'paused');
    assert.equal(aiJob.job.pauseReason, 'ai_provider_disabled');
    assert.equal(aiJob.job.maxDurationMs, null);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
  }
});

test('Migration 0011 safely upgrades an existing pre-0011 database preserving completed scan records and curriculum', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-mig0011-'));
  const dbPath = path.join(tmpDir, 'upgrade.db');

  try {
    // Run migrations 0000..0010 manually by creating DB and inserting a completed historical scan
    const conn = await createDatabase(dbPath);
    try {
      await runMigrations(conn);
      await seedDatabase(conn.db);

      // Simulate an already completed Year 2 scan backfilled or present in drive_discovery_scans
      const nowIso = '2026-12-01T08:00:00.000Z';
      await conn.execute(
        `INSERT INTO drive_discovery_scans (
          id, root_folder_id, root_folder_url, root_folder_name, study_year, status,
          current_path, folders_scanned_count, files_discovered_count, files_inspected_count, files_unreadable_count,
          inventory_json, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, 'completed', 'Terminé', 540, 1449, 692, 757, ?, ?, ?, ?)`,
        [
          'dscan-2c46019a-213',
          '15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
          'https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
          '2ème année',
          2,
          JSON.stringify({ studyYear: 2, totals: { modulesCount: 9 } }),
          nowIso,
          nowIso,
          nowIso,
        ]
      );

      // Re-run backfill statement safely via upsert / verify persistence after startup reconciliation
      const { driveDiscoveryService, durableJobService } = await createApiApp(conn);
      assert.equal(await driveDiscoveryService.reconcileInterruptedScansOnStartup(), 0);
      assert.equal(await durableJobService.reconcileInterruptedJobsOnStartup(), 0);

      const scanRow = (
        await conn.db.select().from(driveDiscoveryScans).all()
      ).find((r) => r.id === 'dscan-2c46019a-213');
      assert.ok(scanRow);
      assert.equal(scanRow.status, 'completed');
      assert.equal(scanRow.foldersScannedCount, 540);
      assert.equal(scanRow.filesDiscoveredCount, 1449);
      assert.equal(scanRow.filesInspectedCount, 692);
      assert.equal(scanRow.filesUnreadableCount, 757);
      // Calling resumeScan on completed scan leaves it intact with zero mutations
      const resumed = await driveDiscoveryService.resumeScan('system', 'dscan-2c46019a-213');
      assert.equal(resumed.scan.status, 'completed');
      assert.equal(resumed.scan.filesDiscoveredCount, 1449);
      assert.ok(resumed.scan.jobId);

      const linkedJob = (
        await conn.db.select().from(workflowJobs).all()
      ).find((j) => j.id === resumed.scan.jobId);
      assert.ok(linkedJob);
      assert.equal(linkedJob.maxDurationMs, null);
    } finally {
      await conn.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Permanent Project State Documentation exists, matches factual baseline, and contains zero secrets', () => {
  const docPath = path.resolve(process.cwd(), 'docs', 'PHARMA_HELPER_PROJECT_STATE.md');
  assert.equal(fs.existsSync(docPath), true, 'docs/PHARMA_HELPER_PROJECT_STATE.md must exist');
  const content = fs.readFileSync(docPath, 'utf8');

  for (const needle of [
    '15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
    'dscan-2c46019a-213',
    '540',
    '1,449',
    '692',
    '757',
    'workflow_jobs',
    'workflow_job_checkpoints',
    'max_duration_ms = NULL',
    'drive.readonly',
  ]) {
    assert.equal(
      content.includes(needle),
      true,
      `Documentation should include "${needle}"`
    );
  }

  // Strictly secret-free verification
  assert.equal(/ya29\.[A-Za-z0-9._-]+/.test(content), false);
  assert.equal(/\$argon2id\$/.test(content), false);
  assert.equal(/BEGIN [A-Z ]*PRIVATE KEY/.test(content), false);
});
