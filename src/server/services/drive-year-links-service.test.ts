import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { createApiApp } from '../../../server';
import {
  DriveYearLinkError,
  DriveYearLinksService,
  type DriveProbeFetch,
} from './drive-year-links-service';

function makeResponse(status: number, headers: Record<string, string> = {}): Response {
  return new Response(null, { status, headers });
}

test('DriveYearLinksService initializes 6 empty disabled records (no fabricated URLs)', async () => {
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn);
    const service = new DriveYearLinksService(conn);

    const adminRows = await service.listForAdmin();
    assert.equal(adminRows.length, 6);
    assert.deepEqual(
      adminRows.map((r) => r.studyYear),
      [1, 2, 3, 4, 5, 6]
    );
    for (const row of adminRows) {
      assert.equal(row.folderUrl, null);
      assert.equal(row.isEnabled, false);
      assert.equal(row.lastTestStatus, 'untested');
    }

    const studentRows = await service.listForStudent();
    assert.equal(studentRows.length, 6);
    for (const row of studentRows) {
      assert.equal(row.isAvailable, false);
      assert.equal(row.folderUrl, null);
      assert.equal(row.status, 'unconfigured');
    }
  } finally {
    await conn.close();
  }
});

test('DriveYearLinksService validates folder URLs, enforces enable rule, and hides disabled URLs from students', async () => {
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn);
    await seedDatabase(conn.db);
    const { authService } = await createApiApp(conn);
    const admin = await authService.claimInitialAdmin({
      username: 'admin1',
      password: 'AdminPassword123!',
      fullName: 'Admin One',
    });

    const service = new DriveYearLinksService(conn);

    // Cannot enable without a URL
    await assert.rejects(
      () => service.updateYearLink(admin.id, 2, { isEnabled: true }),
      (err: unknown) => err instanceof DriveYearLinkError && err.code === 'FOLDER_URL_REQUIRED'
    );

    // Rejects file links and unsafe URLs
    await assert.rejects(
      () =>
        service.updateYearLink(admin.id, 2, {
          folderUrl: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQr/view',
        }),
      (err: unknown) => err instanceof DriveYearLinkError && err.statusCode === 400
    );

    // Save valid URL disabled first -> student must NOT receive the URL yet
    const savedDisabled = await service.updateYearLink(admin.id, 2, {
      folderUrl: 'https://drive.google.com/drive/u/0/folders/1TestFolderIdYear2abc?usp=sharing',
      isEnabled: false,
      noteFr: 'Promos 2023–2025 · Modules S1/S2',
      noteAr: 'الدفعات 2023–2025 · السداسي 1 و 2',
    });
    assert.equal(savedDisabled.isEnabled, false);
    assert.equal(
      savedDisabled.folderUrl,
      'https://drive.google.com/drive/u/0/folders/1TestFolderIdYear2abc?usp=sharing'
    );

    const studentWhileDisabled = (await service.listForStudent()).find((y) => y.studyYear === 2)!;
    assert.equal(studentWhileDisabled.isAvailable, false);
    assert.equal(studentWhileDisabled.folderUrl, null);
    assert.equal(studentWhileDisabled.status, 'disabled');

    // Enable -> student receives normalized URL
    const savedEnabled = await service.updateYearLink(admin.id, 2, { isEnabled: true });
    assert.equal(savedEnabled.isEnabled, true);

    const studentWhileEnabled = (await service.listForStudent()).find((y) => y.studyYear === 2)!;
    assert.equal(studentWhileEnabled.isAvailable, true);
    assert.equal(
      studentWhileEnabled.folderUrl,
      'https://drive.google.com/drive/u/0/folders/1TestFolderIdYear2abc?usp=sharing'
    );
    assert.equal(studentWhileEnabled.status, 'enabled');
  } finally {
    await conn.close();
  }
});

test('DriveYearLinksService diagnostic probe handles public, restricted, 404, and blocks unsafe SSRF redirects', async () => {
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn);
    const { authService } = await createApiApp(conn);
    const admin = await authService.claimInitialAdmin({
      username: 'admin2',
      password: 'AdminPassword123!',
      fullName: 'Admin Two',
    });

    let nextProbe: () => Response = () => makeResponse(200);
    const mockFetch: DriveProbeFetch = async () => nextProbe();

    const service = new DriveYearLinksService(
      conn,
      () => new Date('2026-11-28T12:00:00.000Z'),
      mockFetch
    );

    await service.updateYearLink(admin.id, 1, {
      folderUrl: 'https://drive.google.com/drive/folders/1ValidFolderYear1XYZ',
      isEnabled: true,
    });

    // 1. Public 200 -> reachable
    nextProbe = () => makeResponse(200);
    const resReachable = await service.testYearLink(admin.id, 1);
    assert.equal(resReachable.diagnostic.status, 'reachable');
    assert.equal(resReachable.diagnostic.isDiagnosticOnly, true);
    assert.equal(resReachable.item.lastTestStatus, 'reachable');

    // 2. Redirect to accounts.google.com -> restricted
    nextProbe = () =>
      makeResponse(302, {
        location: 'https://accounts.google.com/ServiceLogin?continue=https://drive.google.com',
      });
    const resRestricted = await service.testYearLink(admin.id, 1);
    assert.equal(resRestricted.diagnostic.status, 'restricted');
    assert.equal(resRestricted.diagnostic.redirectHost, 'accounts.google.com');
    assert.equal(resRestricted.item.lastTestStatus, 'restricted');

    // 3. 404 -> not_found
    nextProbe = () => makeResponse(404);
    const resNotFound = await service.testYearLink(admin.id, 1);
    assert.equal(resNotFound.diagnostic.status, 'not_found');

    // 4. Redirect to internal/non-Google host -> blocked as unreachable (SSRF safety)
    nextProbe = () =>
      makeResponse(302, {
        location: 'http://169.254.169.254/latest/meta-data/',
      });
    const resSsrfBlocked = await service.testYearLink(admin.id, 1);
    assert.equal(resSsrfBlocked.diagnostic.status, 'unreachable');
  } finally {
    await conn.close();
  }
});

test('HTTP RBAC: admin can configure/test drive year links; student and moderator receive 403', async () => {
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn);
    await seedDatabase(conn.db);

    const { app, authService } = await createApiApp(conn, {
      driveProbeFetch: async () => makeResponse(200),
    });

    const admin = await authService.claimInitialAdmin({
      username: 'adminrbac',
      password: 'AdminPassword123!',
      fullName: 'Admin RBAC',
    });
    const student = await authService.registerStudent({
      username: 'studentrbac',
      password: 'StudentPassword123!',
      fullName: 'Student RBAC',
      studyYear: 3,
    });
    const modAccount = await authService.registerStudent({
      username: 'modrbac',
      password: 'ModPassword123!',
      fullName: 'Moderator RBAC',
      studyYear: 5,
    });
    await authService.assignUserRole(admin.id, modAccount.id, 'moderator');

    const adminLogin = await authService.login({
      username: 'adminrbac',
      password: 'AdminPassword123!',
    });
    const studentLogin = await authService.login({
      username: 'studentrbac',
      password: 'StudentPassword123!',
    });
    const modLogin = await authService.login({
      username: 'modrbac',
      password: 'ModPassword123!',
    });

    const server = app.listen(0);
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Unauthenticated cannot read student drive years
      const unauthRes = await fetch(`${baseUrl}/api/library/drive-years`);
      assert.equal(unauthRes.status, 401);

      // Student & moderator forbidden from admin endpoints
      for (const token of [studentLogin.token, modLogin.token]) {
        const listRes = await fetch(`${baseUrl}/api/admin/drive-year-links`, {
          headers: { Cookie: `ph_session=${token}` },
        });
        assert.equal(listRes.status, 403);

        const putRes = await fetch(`${baseUrl}/api/admin/drive-year-links/3`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Cookie: `ph_session=${token}`,
          },
          body: JSON.stringify({
            folderUrl: 'https://drive.google.com/drive/folders/1ValidFolderYear3XYZ',
            isEnabled: true,
          }),
        });
        assert.equal(putRes.status, 403);

        const testRes = await fetch(`${baseUrl}/api/admin/drive-year-links/3/test`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Cookie: `ph_session=${token}`,
          },
          body: JSON.stringify({}),
        });
        assert.equal(testRes.status, 403);
      }

      // Admin updates Year 3 and runs diagnostic test
      const adminPut = await fetch(`${baseUrl}/api/admin/drive-year-links/3`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: `ph_session=${adminLogin.token}`,
        },
        body: JSON.stringify({
          folderUrl: 'https://drive.google.com/drive/folders/1ValidFolderYear3XYZ',
          isEnabled: true,
          noteFr: 'Promos 2024–2025',
        }),
      });
      assert.equal(adminPut.status, 200);

      const adminTest = await fetch(`${baseUrl}/api/admin/drive-year-links/3/test`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: `ph_session=${adminLogin.token}`,
        },
        body: JSON.stringify({}),
      });
      assert.equal(adminTest.status, 200);
      const testJson = (await adminTest.json()) as {
        link: { studyYear: number; lastTestStatus: string };
        diagnostic: { status: string; isDiagnosticOnly: boolean };
      };
      assert.equal(testJson.link.studyYear, 3);
      assert.equal(testJson.link.lastTestStatus, 'reachable');
      assert.equal(testJson.diagnostic.status, 'reachable');
      assert.equal(testJson.diagnostic.isDiagnosticOnly, true);

      // Student reads /api/library/drive-years and sees Year 3 enabled and others unavailable
      const studentGet = await fetch(`${baseUrl}/api/library/drive-years`, {
        headers: { Cookie: `ph_session=${studentLogin.token}` },
      });
      assert.equal(studentGet.status, 200);
      const studentPayload = (await studentGet.json()) as {
        years: Array<{ studyYear: number; isAvailable: boolean; folderUrl: string | null }>;
      };
      assert.equal(studentPayload.years.length, 6);
      assert.equal(studentPayload.years[2].studyYear, 3);
      assert.equal(studentPayload.years[2].isAvailable, true);
      assert.equal(
        studentPayload.years[2].folderUrl,
        'https://drive.google.com/drive/folders/1ValidFolderYear3XYZ'
      );
      assert.equal(studentPayload.years[0].isAvailable, false);
      assert.equal(studentPayload.years[0].folderUrl, null);
    } finally {
      server.close();
    }
  } finally {
    await conn.close();
  }
});
