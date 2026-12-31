import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDatabase } from './client';
import { getMigrationsDir, runMigrations } from './migrate';
import {
  DrivePdfImportError,
  countMeaningfulPdfChars,
  ensureRevisionPdfCacheTable,
  extractDriveVirusScanConfirmUrl,
  extractVerifiedDriveFileId,
  fetchGoogleDrivePdfBuffer,
  isAllowedGoogleDownloadUrl,
  loadOrExtractRevisionPdf,
} from '../services/drive-pdf-import';

function setupLocalMemoryEnv() {
  const prev = {
    DATABASE_PROVIDER: process.env.DATABASE_PROVIDER,
    SQLITE_PATH: process.env.SQLITE_PATH,
    TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL,
    TURSO_AUTH_TOKEN: process.env.TURSO_AUTH_TOKEN,
  };
  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  return () => {
    if (prev.DATABASE_PROVIDER === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prev.DATABASE_PROVIDER;
    if (prev.SQLITE_PATH === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prev.SQLITE_PATH;
    if (prev.TURSO_DATABASE_URL === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prev.TURSO_DATABASE_URL;
    if (prev.TURSO_AUTH_TOKEN === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prev.TURSO_AUTH_TOKEN;
  };
}

function copyMigrationsBefore(targetName: string): { dir: string; cleanup: () => void } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-pdfcache-mig-'));
  const realDir = getMigrationsDir();
  for (const file of fs.readdirSync(realDir).sort()) {
    if (file.endsWith('.sql') && file < targetName) {
      fs.copyFileSync(path.join(realDir, file), path.join(tmpDir, file));
    }
  }
  return {
    dir: tmpDir,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

const VALID_ID_1 = '1GlucidesCourseFileId_ABCDEF1234';
const VALID_ID_2 = '1GlucidesCourseFileId_UPDATED567';
const FAKE_PDF_BYTES = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
const LONG_READABLE_TEXT =
  'Biochimie structurale — Les glucides sont des biomolécules polyhydroxylées jouant un rôle énergétique et structural fondamental en pharmacie. Le glucose, ose réducteur en C6, est la principale source d’énergie cellulaire.';

test('SSRF guard validates Drive file IDs and rejects non-Drive or spoofed URLs', () => {
  assert.equal(
    extractVerifiedDriveFileId(`https://drive.google.com/file/d/${VALID_ID_1}/view?usp=sharing`),
    VALID_ID_1
  );
  assert.equal(
    extractVerifiedDriveFileId(`https://drive.google.com/uc?export=download&id=${VALID_ID_1}`),
    VALID_ID_1
  );

  const rejectedUrls = [
    'http://169.254.169.254/latest/meta-data/',
    'https://evil.example.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWx/view',
    'https://drive.google.com.evil.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWx/view',
    'javascript:alert(1)',
    'data:application/pdf;base64,JVBERi0=',
    'https://drive.google.com/file/d/short/view',
    '',
  ];
  for (const url of rejectedUrls) {
    assert.throws(
      () => extractVerifiedDriveFileId(url),
      (err: unknown) => err instanceof DrivePdfImportError && err.code === 'DRIVE_PDF_INVALID_URL',
      `Expected SSRF rejection for URL: ${url}`
    );
  }

  assert.ok(isAllowedGoogleDownloadUrl('https://drive.google.com/uc?export=download&id=abc'));
  assert.ok(isAllowedGoogleDownloadUrl('https://drive.usercontent.google.com/download?id=abc'));
  assert.ok(isAllowedGoogleDownloadUrl('https://doc-0a-1b-docs.googleusercontent.com/docs/securesc/x'));
  assert.equal(isAllowedGoogleDownloadUrl('http://drive.google.com/uc?id=abc'), null);
  assert.equal(isAllowedGoogleDownloadUrl('https://accounts.google.com/ServiceLogin'), null);
  assert.equal(isAllowedGoogleDownloadUrl('https://127.0.0.1/secret.pdf'), null);
  assert.equal(isAllowedGoogleDownloadUrl('https://googleusercontent.com.evil.org/x'), null);
});

test('fetchGoogleDrivePdfBuffer blocks unsafe redirects and detects HTML login walls', async () => {
  // 1) Redirect to evil host must be blocked
  const evilRedirectFetch: typeof fetch = async () =>
    new Response(null, {
      status: 302,
      headers: { location: 'https://evil.example.com/steal' },
    });
  await assert.rejects(
    () => fetchGoogleDrivePdfBuffer(VALID_ID_1, { fetchImpl: evilRedirectFetch, apiKey: null }),
    (err: unknown) => err instanceof DrivePdfImportError && err.code === 'DRIVE_PDF_NOT_PUBLIC'
  );

  // 2) Redirect to accounts.google.com login wall => DRIVE_PDF_NOT_PUBLIC
  const loginRedirectFetch: typeof fetch = async () =>
    new Response(null, {
      status: 302,
      headers: { location: 'https://accounts.google.com/ServiceLogin?continue=...' },
    });
  await assert.rejects(
    () => fetchGoogleDrivePdfBuffer(VALID_ID_1, { fetchImpl: loginRedirectFetch, apiKey: null }),
    (err: unknown) => err instanceof DrivePdfImportError && err.code === 'DRIVE_PDF_NOT_PUBLIC'
  );

  // 3) Direct 200 text/html login page => DRIVE_PDF_NOT_PUBLIC
  const htmlLoginFetch: typeof fetch = async () =>
    new Response('<!DOCTYPE html><html><title>Sign in</title><body>ServiceLogin</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  await assert.rejects(
    () => fetchGoogleDrivePdfBuffer(VALID_ID_1, { fetchImpl: htmlLoginFetch, apiKey: null }),
    (err: unknown) => err instanceof DrivePdfImportError && err.code === 'DRIVE_PDF_NOT_PUBLIC'
  );

  // 4) Non-PDF magic bytes => DRIVE_PDF_INVALID_FORMAT
  const badMagicFetch: typeof fetch = async () =>
    new Response(Buffer.from('NOT_A_PDF_BINARY_PAYLOAD'), {
      status: 200,
      headers: { 'content-type': 'application/pdf' },
    });
  await assert.rejects(
    () => fetchGoogleDrivePdfBuffer(VALID_ID_1, { fetchImpl: badMagicFetch, apiKey: null }),
    (err: unknown) => err instanceof DrivePdfImportError && err.code === 'DRIVE_PDF_INVALID_FORMAT'
  );

  // 5) Virus-scan confirm form is followed strictly on Google host
  const confirmHtml = `<!DOCTYPE html><html><body>
    <form id="download-form" action="https://drive.usercontent.google.com/download" method="get">
      <input type="hidden" name="id" value="${VALID_ID_1}" />
      <input type="hidden" name="export" value="download" />
      <input type="hidden" name="confirm" value="t" />
      <input type="hidden" name="uuid" value="abc-123" />
    </form>
  </body></html>`;
  const parsedConfirm = extractDriveVirusScanConfirmUrl(confirmHtml, VALID_ID_1);
  assert.ok(parsedConfirm && parsedConfirm.startsWith('https://drive.usercontent.google.com/download'));

  let calls = 0;
  const confirmFlowFetch: typeof fetch = async (input) => {
    calls += 1;
    const urlStr = String(input);
    if (calls === 1) {
      return new Response(confirmHtml, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    assert.ok(urlStr.includes('drive.usercontent.google.com/download'));
    assert.ok(urlStr.includes('confirm=t'));
    return new Response(FAKE_PDF_BYTES, {
      status: 200,
      headers: { 'content-type': 'application/pdf' },
    });
  };
  const pdf = await fetchGoogleDrivePdfBuffer(VALID_ID_1, {
    fetchImpl: confirmFlowFetch,
    apiKey: null,
  });
  assert.equal(calls, 2);
  assert.equal(pdf.subarray(0, 5).toString('utf8'), '%PDF-');
});

test('fetchGoogleDrivePdfBuffer enforces max byte limit via Content-Length and streaming', async () => {
  const tooLargeHeaderFetch: typeof fetch = async () =>
    new Response(FAKE_PDF_BYTES, {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-length': String(11 * 1024 * 1024),
      },
    });
  await assert.rejects(
    () => fetchGoogleDrivePdfBuffer(VALID_ID_1, { fetchImpl: tooLargeHeaderFetch, apiKey: null }),
    (err: unknown) => err instanceof DrivePdfImportError && err.code === 'DRIVE_PDF_TOO_LARGE'
  );

  const tooLargeStreamFetch: typeof fetch = async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(64));
        controller.enqueue(new Uint8Array(64));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'application/pdf' },
    });
  };
  await assert.rejects(
    () =>
      fetchGoogleDrivePdfBuffer(VALID_ID_1, {
        fetchImpl: tooLargeStreamFetch,
        apiKey: null,
        maxBytes: 100,
      }),
    (err: unknown) => err instanceof DrivePdfImportError && err.code === 'DRIVE_PDF_TOO_LARGE'
  );
});

test('0028_revision_pdf_cache preserves existing rows, detects scanned PDFs, hits cache, and invalidates on Drive URL change', async () => {
  const restoreEnv = setupLocalMemoryEnv();
  const pre = copyMigrationsBefore('0028_revision_pdf_cache.sql');
  const conn = await createDatabase();

  try {
    await runMigrations(conn, pre.dir);

    await conn.execute(
      `INSERT INTO modules (id, code, slug, study_year, semester, semester_status, title_fr, title_ar, coefficient, sort_order, is_active)
       VALUES ('mod-bioch', 'BIOCH2', 'biochimie', 2, 1, 's1', 'Biochimie', 'الكيمياء الحيوية', 3, 1, 1)`
    );
    await conn.execute(
      `INSERT INTO revision_resources (id, module_id, type, title, chapter_order, file_url, file_format, is_published)
       VALUES ('res-glucides', 'mod-bioch', 'cours', '1 - Glucides', 1, 'https://drive.google.com/file/d/${VALID_ID_1}/view', 'pdf', 1)`
    );

    const applied = await runMigrations(conn, getMigrationsDir());
    assert.ok(applied.includes('0028_revision_pdf_cache.sql'));
    await ensureRevisionPdfCacheTable(conn);

    // Existing row preserved
    const resRow = await conn.queryGet<{ id: string }>(
      `SELECT id FROM revision_resources WHERE id = 'res-glucides'`
    );
    assert.equal(resRow?.id, 'res-glucides');

    // Scanned / empty PDF detection (and must NOT cache empty text)
    assert.equal(countMeaningfulPdfChars('-- 1 of 12 --\n  -- 2 of 12 --'), 0);
    await assert.rejects(
      () =>
        loadOrExtractRevisionPdf(
          conn,
          {
            id: 'res-glucides',
            fileUrl: `https://drive.google.com/file/d/${VALID_ID_1}/view`,
            fileFormat: 'pdf',
          },
          async () => ({ text: '-- 1 of 3 --\n  \n-- 2 of 3 --', pageCount: 3 }),
          {
            apiKey: null,
            fetchImpl: async () =>
              new Response(FAKE_PDF_BYTES, {
                status: 200,
                headers: { 'content-type': 'application/pdf' },
              }),
          }
        ),
      (err: unknown) => err instanceof DrivePdfImportError && err.code === 'DRIVE_PDF_SCANNED_OR_EMPTY'
    );
    const cacheAfterScanned = await conn.queryGet<{ count: number }>(
      `SELECT count(*) AS count FROM revision_pdf_cache WHERE resource_id = 'res-glucides'`
    );
    assert.equal(Number(cacheAfterScanned?.count ?? 0), 0);

    // First valid import => fetches Drive & caches
    let fetchCount = 0;
    const mockFetch: typeof fetch = async () => {
      fetchCount += 1;
      return new Response(FAKE_PDF_BYTES, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    };

    const first = await loadOrExtractRevisionPdf(
      conn,
      {
        id: 'res-glucides',
        fileUrl: `https://drive.google.com/file/d/${VALID_ID_1}/view`,
        fileFormat: 'pdf',
      },
      async () => ({ text: LONG_READABLE_TEXT, pageCount: 14 }),
      { apiKey: null, fetchImpl: mockFetch }
    );
    assert.equal(first.cacheHit, false);
    assert.equal(first.pageCount, 14);
    assert.equal(fetchCount, 1);

    // Second import with same Drive fileId => cache HIT, zero Drive fetch
    const second = await loadOrExtractRevisionPdf(
      conn,
      {
        id: 'res-glucides',
        fileUrl: `https://drive.google.com/file/d/${VALID_ID_1}/view`,
        fileFormat: 'pdf',
      },
      async () => {
        throw new Error('Extractor should not run on cache hit');
      },
      { apiKey: null, fetchImpl: mockFetch }
    );
    assert.equal(second.cacheHit, true);
    assert.equal(second.extractedText, LONG_READABLE_TEXT);
    assert.equal(second.pageCount, 14);
    assert.equal(fetchCount, 1);

    // Changed Drive URL/fileId => cache invalidated, re-fetches and updates cache
    const updatedText = `${LONG_READABLE_TEXT} Édition révisée avec exemples cliniques supplémentaires.`;
    const third = await loadOrExtractRevisionPdf(
      conn,
      {
        id: 'res-glucides',
        fileUrl: `https://drive.google.com/file/d/${VALID_ID_2}/view`,
        fileFormat: 'pdf',
      },
      async () => ({ text: updatedText, pageCount: 18 }),
      { apiKey: null, fetchImpl: mockFetch }
    );
    assert.equal(third.cacheHit, false);
    assert.equal(third.driveFileId, VALID_ID_2);
    assert.equal(third.pageCount, 18);
    assert.equal(third.extractedText, updatedText);
    assert.equal(fetchCount, 2);

    const storedCache = await conn.queryGet<{ drive_file_id: string; page_count: number }>(
      `SELECT drive_file_id, page_count FROM revision_pdf_cache WHERE resource_id = 'res-glucides'`
    );
    assert.equal(storedCache?.drive_file_id, VALID_ID_2);
    assert.equal(Number(storedCache?.page_count ?? 0), 18);
  } finally {
    conn.close();
    pre.cleanup();
    restoreEnv();
  }
});
