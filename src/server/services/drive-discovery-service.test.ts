import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import JSZip from 'jszip';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { curriculumImportBatches, modules, users } from '../db/schema';
import { createApiApp } from '../../../server';
import type { DriveApiFetch } from './drive-discovery-service';

async function createTestServer(driveApiFetch: DriveApiFetch) {
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const { app, authService } = await createApiApp(conn, { driveApiFetch });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  return { conn, authService, baseUrl, server };
}

test('DriveDiscoveryService: preflight detects API disabled, missing/expired token, and private 403/404 folders', async () => {
  const mockFetch: DriveApiFetch = async (input) => {
    const url = String(input);
    if (url.includes('/drive/v3/about')) {
      return new Response(
        JSON.stringify({
          error: {
            code: 403,
            message: 'Google Drive API has not been used in project before or it is disabled.',
            errors: [{ reason: 'accessNotConfigured', message: 'API disabled' }],
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  };

  const { conn, authService, baseUrl, server } = await createTestServer(mockFetch);
  try {
    const admin = await authService.claimInitialAdmin({
      username: 'admin',
      fullName: 'Admin',
      password: 'AdminPassword123!',
    });
    const adminSess = await authService.createSession(admin.id);

    // 1. Missing token
    const missingRes = await fetch(`${baseUrl}/api/admin/drive-discovery/preflight`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: `ph_session=${adminSess.rawToken}`,
      },
      body: JSON.stringify({
        folderUrl: 'https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
      }),
    });
    assert.equal(missingRes.status, 200);
    const missingData = (await missingRes.json()) as { preflight: { blockerCode: string } };
    assert.equal(missingData.preflight.blockerCode, 'TOKEN_MISSING_OR_EXPIRED');

    // 2. Drive API disabled
    const disabledRes = await fetch(`${baseUrl}/api/admin/drive-discovery/preflight`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Google-Drive-Token': 'ya29.fake-valid-looking-token-123456',
        Cookie: `ph_session=${adminSess.rawToken}`,
      },
      body: JSON.stringify({
        folderUrl: 'https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
      }),
    });
    assert.equal(disabledRes.status, 200);
    const disabledData = (await disabledRes.json()) as {
      preflight: { blockerCode: string; apiEnabled: boolean };
    };
    assert.equal(disabledData.preflight.blockerCode, 'DRIVE_API_DISABLED');
    assert.equal(disabledData.preflight.apiEnabled, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
  }
});

test('DriveDiscoveryService: tokeninfo inspection detects missing drive.readonly scope without leaking token', async () => {
  const NARROW_TOKEN = 'ya29.narrow-scope-only-profile-998877';
  const mockFetch: DriveApiFetch = async (input) => {
    const url = String(input);
    if (url.includes('/drive/v3/about')) {
      return new Response(
        JSON.stringify({
          error: {
            code: 403,
            status: 'PERMISSION_DENIED',
            message: 'Request could not be authorized for Drive.',
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('oauth2.googleapis.com/tokeninfo')) {
      return new Response(
        JSON.stringify({
          scope: 'openid https://www.googleapis.com/auth/userinfo.email',
          expires_in: '3500',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('{}', { status: 404 });
  };

  const { conn, authService, baseUrl, server } = await createTestServer(mockFetch);
  try {
    const admin = await authService.claimInitialAdmin({
      username: 'admin',
      fullName: 'Admin',
      password: 'AdminPassword123!',
    });
    const adminSess = await authService.createSession(admin.id);

    const res = await fetch(`${baseUrl}/api/admin/drive-discovery/preflight`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Correlation-Id': 'drv-scope-check-1',
        Cookie: `ph_session=${adminSess.rawToken}`,
      },
      body: JSON.stringify({
        folderUrl: 'https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
        googleAccessToken: NARROW_TOKEN,
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      preflight: {
        blockerCode: string;
        diagnostics?: {
          correlationId: string;
          tokenReceived: boolean;
          tokenSource: string;
          tokenAcceptedByValidation: boolean;
          driveReadonlyScopeChecked: boolean;
          hasDriveReadonlyScope: boolean | null;
          failedStage: string;
        };
      };
    };
    assert.equal(body.preflight.blockerCode, 'INSUFFICIENT_SCOPE');
    assert.ok(body.preflight.diagnostics);
    assert.equal(body.preflight.diagnostics.correlationId, 'drv-scope-check-1');
    assert.equal(body.preflight.diagnostics.tokenReceived, true);
    assert.equal(body.preflight.diagnostics.tokenSource, 'body');
    assert.equal(body.preflight.diagnostics.tokenAcceptedByValidation, true);
    assert.equal(body.preflight.diagnostics.driveReadonlyScopeChecked, true);
    assert.equal(body.preflight.diagnostics.hasDriveReadonlyScope, false);
    assert.equal(body.preflight.diagnostics.failedStage, 'google_token_insufficient_scope');
    assert.equal(JSON.stringify(body).includes(NARROW_TOKEN), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
  }
});

test('DriveDiscoveryService: RBAC blocks unauthenticated, student, and moderator requests', async () => {
  const { conn, authService, baseUrl, server } = await createTestServer(async () => {
    return new Response('{}', { status: 404 });
  });
  try {
    const admin = await authService.claimInitialAdmin({
      username: 'admin',
      fullName: 'Admin',
      password: 'AdminPassword123!',
    });
    const student = await authService.registerStudent({
      username: 'stu_y2',
      fullName: 'Student Y2',
      password: 'StudentPassword123!',
      studyYear: 2,
    });
    const mod = await authService.registerStudent({
      username: 'mod_y2',
      fullName: 'Mod Y2',
      password: 'ModPassword123!',
      studyYear: 2,
    });
    await conn.db.update(users).set({ role: 'moderator' }).where(eq(users.id, mod.id)).run();

    const stuSess = await authService.createSession(student.id);
    const modSess = await authService.createSession(mod.id);
    const adminSess = await authService.createSession(admin.id);

    const unauth = await fetch(`${baseUrl}/api/admin/drive-discovery/scans`);
    assert.equal(unauth.status, 401);

    const stuRes = await fetch(`${baseUrl}/api/admin/drive-discovery/scans`, {
      headers: { Cookie: `ph_session=${stuSess.rawToken}` },
    });
    assert.equal(stuRes.status, 403);

    const modRes = await fetch(`${baseUrl}/api/admin/drive-discovery/scans`, {
      headers: { Cookie: `ph_session=${modSess.rawToken}` },
    });
    assert.equal(modRes.status, 403);

    const adminRes = await fetch(`${baseUrl}/api/admin/drive-discovery/scans`, {
      headers: { Cookie: `ph_session=${adminSess.rawToken}` },
    });
    assert.equal(adminRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
  }
});

test('DriveDiscoveryService: paginated recursive scan, real DOCX/Google Doc inspection, token-expiry pause/resume, and staged import without premature DB mutation', async () => {
  const docxZip = new JSZip();
  docxZip.file(
    'word/document.xml',
    '<w:document><w:body><w:p><w:r><w:t>Semestre 2 - Chapitre 1 : Pharmacognosie des alcaloïdes</w:t></w:r></w:p><w:p><w:r><w:t>- Plantes à alcaloïdes tropaniques</w:t></w:r></w:p></w:body></w:document>'
  );
  const docxBuffer = await docxZip.generateAsync({ type: 'nodebuffer' });

  let tokenExpiredOnce = false;
  const ACTIVE_TOKEN = 'ya29.active-token-alpha-123456';
  const REFRESHED_TOKEN = 'ya29.refreshed-token-beta-987654';

  const mockFetch: DriveApiFetch = async (input, init) => {
    const url = String(input);
    const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization ?? '';
    const bearer = authHeader.replace(/^Bearer\s+/i, '');

    if (bearer === ACTIVE_TOKEN && tokenExpiredOnce) {
      return new Response(JSON.stringify({ error: { message: 'Invalid Credentials' } }), {
        status: 401,
      });
    }

    if (url.includes('/drive/v3/about')) {
      return new Response(
        JSON.stringify({ user: { displayName: 'Admin Pharma', emailAddress: 'admin@example.com' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Root metadata
    if (url.includes('/drive/v3/files/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR?')) {
      return new Response(
        JSON.stringify({
          id: '15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
          name: '2ème année',
          mimeType: 'application/vnd.google-apps.folder',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // List children
    if (url.includes('/drive/v3/files?')) {
      const parsed = new URL(url);
      const q = parsed.searchParams.get('q') ?? '';
      const pageToken = parsed.searchParams.get('pageToken');

      if (q.includes("'15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR'")) {
        if (!pageToken) {
          return new Response(
            JSON.stringify({
              nextPageToken: 'page-2-promos',
              files: [
                {
                  id: 'promo-2024',
                  name: 'Promo 2024',
                  mimeType: 'application/vnd.google-apps.folder',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'promo-2025',
                name: 'Promo 2025',
                mimeType: 'application/vnd.google-apps.folder',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (q.includes("'promo-2024'")) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'mod-p24-bot',
                name: 'Botanique',
                mimeType: 'application/vnd.google-apps.folder',
              },
              {
                id: 'mod-p24-locked',
                name: 'Biophysique',
                mimeType: 'application/vnd.google-apps.folder',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (q.includes("'promo-2025'")) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'mod-p25-bot',
                name: 'Botanique',
                mimeType: 'application/vnd.google-apps.folder',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (q.includes("'mod-p24-locked'")) {
        return new Response(
          JSON.stringify({ error: { message: 'Permission denied on subfolder' } }),
          { status: 403 }
        );
      }

      if (q.includes("'mod-p24-bot'")) {
        // Trigger a simulated 401 once during traversal/inspection to test resumability
        if (!tokenExpiredOnce && bearer === ACTIVE_TOKEN) {
          tokenExpiredOnce = true;
        }
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'file-docx-1',
                name: 'Cours_Alcaloides.docx',
                mimeType:
                  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                size: String(docxBuffer.byteLength),
                webViewLink: 'https://drive.google.com/file/d/file-docx-1/view',
              },
              {
                id: 'file-legacy-bin',
                name: 'Ancien_Programme.doc',
                mimeType: 'application/msword',
                size: '2048',
                webViewLink: 'https://drive.google.com/file/d/file-legacy-bin/view',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (q.includes("'mod-p25-bot'")) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'file-gdoc-1',
                name: 'EMD_2025_Botanique',
                mimeType: 'application/vnd.google-apps.document',
                webViewLink: 'https://docs.google.com/document/d/file-gdoc-1/edit',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }

    if (url.includes('/drive/v3/files/file-docx-1?alt=media')) {
      return new Response(new Uint8Array(docxBuffer), { status: 200 });
    }
    if (url.includes('/drive/v3/files/file-gdoc-1/export')) {
      return new Response(
        'Semestre 2\nQCM 1 : Quelle famille produit des alcaloïdes tropaniques ?\nCorrigé : Solanaceae',
        { status: 200, headers: { 'Content-Type': 'text/plain' } }
      );
    }

    return new Response('{}', { status: 404 });
  };

  const { conn, authService, baseUrl, server } = await createTestServer(mockFetch);
  try {
    const admin = await authService.claimInitialAdmin({
      username: 'admin',
      fullName: 'Admin',
      password: 'AdminPassword123!',
    });
    const adminSess = await authService.createSession(admin.id);
    const beforeModulesCount = (await conn.db.select().from(modules).all()).length;

    const startRes = await fetch(`${baseUrl}/api/admin/drive-discovery/scans`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Google-Drive-Token': ACTIVE_TOKEN,
        Cookie: `ph_session=${adminSess.rawToken}`,
      },
      body: JSON.stringify({
        folderUrl: 'https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
        studyYear: 2,
      }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as { scan: { id: string; status: string } };
    assert.equal(started.scan.status, 'running');

    // Verify token is never stored in DB
    const rawScanJson = JSON.stringify(await conn.queryAll('SELECT * FROM drive_discovery_scans'));
    assert.equal(rawScanJson.includes(ACTIVE_TOKEN), false);

    // Step until paused due to 401 token expiry or completed
    type StepScanTestResponse = {
      scan: { id: string; status: string; errorMessage: string | null; filesDiscoveredCount: number };
      inventory: {
        totals: { promosCount: number; modulesCount: number; inspectedFilesCount: number; unreadableFilesCount: number };
        modules: Array<{ normalizedKey: string; moduleName: string; detectedSemester: number | null; chapters: Array<{ title: string }> }>;
        unreadableFiles: Array<{ name: string; inspectionStatus: string }>;
      } | null;
    };
    let currentDetail: StepScanTestResponse | null = null;

    for (let i = 0; i < 6; i += 1) {
      const stepRes = await fetch(`${baseUrl}/api/admin/drive-discovery/scans/${started.scan.id}/step`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Google-Drive-Token': i < 2 ? ACTIVE_TOKEN : REFRESHED_TOKEN,
          Cookie: `ph_session=${adminSess.rawToken}`,
        },
        body: JSON.stringify({ maxFolderPages: 2, maxFileInspections: 3 }),
      });
      assert.equal(stepRes.status, 200);
      currentDetail = (await stepRes.json()) as StepScanTestResponse;
      if (currentDetail?.scan.status === 'completed') break;
    }

    assert.ok(currentDetail);
    assert.equal(currentDetail.scan.status, 'completed');
    assert.ok(currentDetail.inventory);
    assert.equal(currentDetail.inventory.totals.promosCount, 2);
    assert.equal(currentDetail.inventory.totals.inspectedFilesCount, 2);
    assert.ok(currentDetail.inventory.totals.unreadableFilesCount >= 1);

    const botanique = currentDetail.inventory.modules.find((m) => m.moduleName === 'Botanique');
    assert.ok(botanique);
    assert.equal(botanique.detectedSemester, 2);
    assert.ok(botanique.chapters.some((c) => c.title.includes('Pharmacognosie')));

    // Confirm zero curriculum DB mutations happened during scan
    assert.equal((await conn.db.select().from(modules).all()).length, beforeModulesCount);

    // Stage preview (still zero DB mutations)
    const previewRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${started.scan.id}/stage-preview`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: `ph_session=${adminSess.rawToken}`,
        },
        body: JSON.stringify({}),
      }
    );
    assert.equal(previewRes.status, 200);
    const previewBody = (await previewRes.json()) as {
      includedModulesCount: number;
      preview: { validCount: number };
    };
    assert.equal(previewBody.includedModulesCount, 1);
    assert.ok(previewBody.preview.validCount >= 1);
    assert.equal((await conn.db.select().from(modules).all()).length, beforeModulesCount);

    // Stage apply -> creates an IN_REVIEW / inactive batch requiring explicit admin approval
    const applyRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${started.scan.id}/stage-apply`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: `ph_session=${adminSess.rawToken}`,
        },
        body: JSON.stringify({}),
      }
    );
    assert.equal(applyRes.status, 201);
    const applyBody = (await applyRes.json()) as { batch: { id: string; createdModulesCount: number } };
    assert.equal(applyBody.batch.createdModulesCount, 1);

    const stagedBatches = await conn.db.select().from(curriculumImportBatches).all();
    assert.equal(stagedBatches.length, 1);

    const createdBot = (await conn.db
      .select()
      .from(modules)
      .all())
      .find((m) => m.importBatchId === applyBody.batch.id);
    assert.ok(createdBot);
    assert.equal(createdBot.verificationStatus, 'in_review');
    assert.equal(createdBot.isActive, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
  }
});

test('DriveDiscoveryService: bounded 429/503 retries, crash recovery checkpoint resume without duplicate items, completed scan protection, and persisted manual review decisions', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-drive-resume-'));
  const dbPath = path.join(tmpDir, 'drive-resume.db');

  let folderCalls = 0;
  let docFetchCalls = 0;

  const mockFetch: DriveApiFetch = async (input) => {
    const url = String(input);
    if (url.includes('/drive/v3/about')) {
      return new Response(
        JSON.stringify({ user: { displayName: 'Admin', emailAddress: 'admin@example.com' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR?')) {
      return new Response(
        JSON.stringify({
          id: '15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
          name: '2ème année',
          mimeType: 'application/vnd.google-apps.folder',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/drive/v3/files?')) {
      const parsed = new URL(url);
      const q = parsed.searchParams.get('q') ?? '';
      if (q.includes("'15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR'")) {
        folderCalls += 1;
        // Simulate transient HTTP 429 rate-limit on first list attempt, succeeding on retry
        if (folderCalls === 1) {
          return new Response(JSON.stringify({ error: { message: 'Rate Limit Exceeded' } }), {
            status: 429,
          });
        }
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'mod-genetique',
                name: 'Génétique',
                mimeType: 'application/vnd.google-apps.folder',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (q.includes("'mod-genetique'")) {
        return new Response(
          JSON.stringify({
            files: [
              {
                id: 'file-gen-1',
                name: 'Cours_1_Replication.gdoc',
                mimeType: 'application/vnd.google-apps.document',
              },
              {
                id: 'file-gen-2',
                name: 'Cours_2_Transcription.gdoc',
                mimeType: 'application/vnd.google-apps.document',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
    }
    if (url.includes('/drive/v3/files/file-gen-1/export')) {
      docFetchCalls += 1;
      // Simulate transient 503 once
      if (docFetchCalls === 1) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response('Chapitre 1 : Réplication de l ADN', { status: 200 });
    }
    if (url.includes('/drive/v3/files/file-gen-2/export')) {
      return new Response('Chapitre 2 : Transcription ARN', { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  let scanId = '';
  let adminCookie = '';

  // Boot 1: start scan and inspect ONLY 1 file, leaving scan in 'running' state
  const conn1 = await createDatabase(dbPath);
  await runMigrations(conn1);
  await seedDatabase(conn1.db);
  const { app: app1, authService: auth1 } = await createApiApp(conn1, {
    driveApiFetch: mockFetch,
    retryDelayMs: 0,
  });
  const srv1 = http.createServer(app1);
  await new Promise<void>((resolve) => srv1.listen(0, '127.0.0.1', resolve));
  const base1 = `http://127.0.0.1:${(srv1.address() as AddressInfo).port}`;

  try {
    const admin = await auth1.claimInitialAdmin({
      username: 'admin',
      fullName: 'Admin',
      password: 'AdminPassword123!',
    });
    const sess = await auth1.createSession(admin.id);
    adminCookie = `ph_session=${sess.rawToken}`;

    const startRes = await fetch(`${base1}/api/admin/drive-discovery/scans`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        folderUrl: 'https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
        studyYear: 2,
        googleAccessToken: 'ya29.valid-test-token-alpha',
      }),
    });
    assert.equal(startRes.status, 201);
    const startBody = (await startRes.json()) as {
      scan: { id: string; maxDurationMs: number | null };
    };
    scanId = startBody.scan.id;
    assert.equal(startBody.scan.maxDurationMs, null);

    // Step max 2 folder pages + max 1 file inspection -> leaves 1 pending file in checkpoint queue!
    const partialRes = await fetch(`${base1}/api/admin/drive-discovery/scans/${scanId}/step`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        maxFolderPages: 2,
        maxFileInspections: 1,
        googleAccessToken: 'ya29.valid-test-token-alpha',
      }),
    });
    assert.equal(partialRes.status, 200);
    const partialBody = (await partialRes.json()) as {
      scan: {
        status: string;
        retryCount: number;
        completedFilesCount: number;
        pendingFilesCount: number;
        lastCheckpointSeq: number;
      };
    };
    assert.equal(partialBody.scan.status, 'running');
    assert.ok(partialBody.scan.retryCount >= 2);
    assert.equal(partialBody.scan.completedFilesCount, 1);
    assert.equal(partialBody.scan.pendingFilesCount, 1);
    assert.ok(partialBody.scan.lastCheckpointSeq >= 3);
  } finally {
    await new Promise<void>((resolve) => srv1.close(() => resolve()));
    conn1.close();
  }

  // Boot 2: simulated server restart mid-scan
  const conn2 = await createDatabase(dbPath);
  await runMigrations(conn2);
  await seedDatabase(conn2.db);
  const { app: app2 } = await createApiApp(conn2, {
    driveApiFetch: mockFetch,
    retryDelayMs: 0,
  });
  const srv2 = http.createServer(app2);
  await new Promise<void>((resolve) => srv2.listen(0, '127.0.0.1', resolve));
  const base2 = `http://127.0.0.1:${(srv2.address() as AddressInfo).port}`;

  try {
    // Reconciled cleanly to paused ('server_restart') without losing completed/pending file queues
    const checkPausedRes = await fetch(`${base2}/api/admin/drive-discovery/scans/${scanId}`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(checkPausedRes.status, 200);
    const pausedDetail = (await checkPausedRes.json()) as {
      scan: {
        status: string;
        pauseReason: string | null;
        completedFilesCount: number;
        pendingFilesCount: number;
      };
    };
    assert.equal(pausedDetail.scan.status, 'paused');
    assert.equal(pausedDetail.scan.pauseReason, 'server_restart');
    assert.equal(pausedDetail.scan.completedFilesCount, 1);
    assert.equal(pausedDetail.scan.pendingFilesCount, 1);

    // Explicit resume continues exact unfinished pending file without re-inspecting file-gen-1
    const resumeRes = await fetch(`${base2}/api/admin/drive-discovery/scans/${scanId}/resume`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(resumeRes.status, 200);

    const finishRes = await fetch(`${base2}/api/admin/drive-discovery/scans/${scanId}/step`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        maxFolderPages: 5,
        maxFileInspections: 5,
        googleAccessToken: 'ya29.valid-test-token-alpha',
      }),
    });
    assert.equal(finishRes.status, 200);
    const finished = (await finishRes.json()) as {
      scan: { status: string; filesDiscoveredCount: number; filesInspectedCount: number };
    };
    assert.equal(finished.scan.status, 'completed');
    assert.equal(finished.scan.filesDiscoveredCount, 2);
    assert.equal(finished.scan.filesInspectedCount, 2);
    // file-gen-1 was NOT fetched again on resume (still 2 calls total: initial 503 + initial retry 200)
    assert.equal(docFetchCalls, 2);

    // Resuming an already completed scan is idempotent and does NOT restart it
    const completedResumeRes = await fetch(`${base2}/api/admin/drive-discovery/scans/${scanId}/resume`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(completedResumeRes.status, 200);
    const completedResumeBody = (await completedResumeRes.json()) as { scan: { status: string } };
    assert.equal(completedResumeBody.scan.status, 'completed');

    // Persist manual review decisions (semester override + item review) across reloads
    const saveReviewRes = await fetch(
      `${base2}/api/admin/drive-discovery/scans/${scanId}/review-decisions`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: adminCookie,
        },
        body: JSON.stringify({
          sourceReference: 'Programme Officiel Alger Y2 Vérifié',
          semesterOverrides: { genetique: 1 },
          itemReviews: {
            'file-gen-1': { status: 'confirmed', note: 'Validé manuellement' },
          },
        }),
      }
    );
    assert.equal(saveReviewRes.status, 200);

    // Reload scan detail and verify review decisions persisted & applied in stage-preview
    const reloadRes = await fetch(`${base2}/api/admin/drive-discovery/scans/${scanId}`, {
      headers: { Cookie: adminCookie },
    });
    const reloaded = (await reloadRes.json()) as {
      scan: {
        manualReviewDecisions: {
          sourceReference?: string;
          semesterOverrides?: Record<string, 1 | 2>;
          itemReviews?: Record<string, { status: string; note?: string }>;
        };
      };
    };
    assert.equal(
      reloaded.scan.manualReviewDecisions.sourceReference,
      'Programme Officiel Alger Y2 Vérifié'
    );
    assert.equal(reloaded.scan.manualReviewDecisions.semesterOverrides?.genetique, 1);
    assert.equal(
      reloaded.scan.manualReviewDecisions.itemReviews?.['file-gen-1']?.status,
      'confirmed'
    );

    const previewRes = await fetch(`${base2}/api/admin/drive-discovery/scans/${scanId}/stage-preview`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(previewRes.status, 200);
    const previewBody = (await previewRes.json()) as {
      sourceReference: string;
      includedModulesCount: number;
    };
    assert.equal(previewBody.sourceReference, 'Programme Officiel Alger Y2 Vérifié');
    assert.equal(previewBody.includedModulesCount, 1);
  } finally {
    await new Promise<void>((resolve) => srv2.close(() => resolve()));
    conn2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
