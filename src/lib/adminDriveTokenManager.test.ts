import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDatabase } from '../server/db/client';
import { runMigrations } from '../server/db/migrate';
import { seedDatabase } from '../server/db/seed';
import { createApiApp } from '../../server';
import type { DriveApiFetch } from '../server/services/drive-discovery-service';
import express from 'express';
import { apiFetchWithGoogleToken } from './api';
import {
  ADMIN_DRIVE_READONLY_SCOPE,
  createAdminDriveTokenManager,
} from './adminDriveTokenManager';
import { executeAdminDrivePreflight } from './adminDriveDiscoveryPreflight';

test('Drive OAuth Token Manager & Preflight Regression: rejects unusable tokens, survives proxy stripping X-Google-* headers and admin tab remounts, preserves token on Google errors, and prompts on true expiry', async () => {
  let currentNowMs = 1_700_000_000_000;
  const tokenManager = createAdminDriveTokenManager({
    nowProvider: () => currentNowMs,
  });

  // Must refuse empty or malformed tokens before ever displaying "Active token"
  assert.throws(() =>
    tokenManager.setToken({
      accessToken: '   short   ',
      account: { email: 'admin@example.com', displayName: 'Admin', photoURL: null },
    })
  );
  assert.equal(tokenManager.getSnapshot().hasToken, false);
  assert.equal(tokenManager.getSnapshot().status, 'disconnected');

  const ISSUING_TOKEN = 'ya29.a0AfB_valid_regression_token_987654321';
  let googleSignInInvocations = 0;
  const capturedAuthHeaders: string[] = [];

  // Real local Express preflight server; Google Drive API returns realistic ERROR responses only
  // (never simulating a successful 200 Google API response).
  let nextGoogleErrorMode: 'api_disabled_403' | 'scope_401' | 'folder_404' = 'api_disabled_403';
  const driveApiFetch: DriveApiFetch = async (input, init) => {
    const url = String(input);
    if (url.includes('oauth2.googleapis.com/tokeninfo')) {
      const scope =
        nextGoogleErrorMode === 'scope_401'
          ? 'openid https://www.googleapis.com/auth/userinfo.email'
          : `${ADMIN_DRIVE_READONLY_SCOPE} openid`;
      return new Response(
        JSON.stringify({ scope, expires_in: '3599' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const headers = init?.headers as Record<string, string> | undefined;
    const authHeader = headers?.Authorization ?? '';
    capturedAuthHeaders.push(authHeader);

    if (nextGoogleErrorMode === 'api_disabled_403') {
      return new Response(
        JSON.stringify({
          error: {
            code: 403,
            status: 'PERMISSION_DENIED',
            message: 'Google Drive API has not been used in project 1029457696920 before or it is disabled.',
            errors: [
              {
                domain: 'usageLimits',
                reason: 'accessNotConfigured',
                message: 'API disabled',
              },
            ],
            details: [
              {
                '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
                reason: 'SERVICE_DISABLED',
              },
            ],
          },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (nextGoogleErrorMode === 'scope_401') {
      return new Response(
        JSON.stringify({
          error: {
            code: 401,
            status: 'PERMISSION_DENIED',
            message: 'Request had insufficient authentication scopes.',
            details: [
              {
                '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
                reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT',
              },
            ],
          },
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        error: {
          code: 404,
          status: 'NOT_FOUND',
          message: 'File not found: 15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR.',
          errors: [{ domain: 'global', reason: 'notFound', message: 'File not found' }],
        },
      }),
      { status: 404, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const { app, authService } = await createApiApp(conn, { driveApiFetch });

  // Wrap Express behind a Google Front End (GFE) proxy simulation that strips ALL x-google-* headers
  const proxyWrapper = express();
  proxyWrapper.use((req, _res, next) => {
    for (const headerName of Object.keys(req.headers)) {
      if (headerName.toLowerCase().startsWith('x-google-')) {
        delete req.headers[headerName];
      }
    }
    next();
  });
  proxyWrapper.use(app);

  const server = http.createServer(proxyWrapper);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const originalFetch = globalThis.fetch;

  try {
    const admin = await authService.claimInitialAdmin({
      username: 'admin',
      fullName: 'Admin',
      password: 'AdminPassword123!',
    });
    const adminSess = await authService.createSession(admin.id);

    // Bridge relative /api/* fetches used by apiFetchWithGoogleToken directly to our proxy-wrapped Express server
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      if (typeof input === 'string' && input.startsWith('/')) {
        const headers = new Headers(init?.headers);
        headers.set('Cookie', `ph_session=${adminSess.rawToken}`);
        return originalFetch(`${baseUrl}${input}`, { ...init, headers });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const httpRequestExecutor = <T>(
      url: string,
      googleToken: string | null | undefined,
      init?: RequestInit
    ): Promise<T> => apiFetchWithGoogleToken<T>(url, googleToken, init);

    // Before OAuth connect: verify reports no token without calling backend or prompting error
    const beforeConnect = await executeAdminDrivePreflight({
      folderUrl: 'https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
      tokenManager,
      requestExecutor: httpRequestExecutor,
    });
    assert.equal(beforeConnect.status, 'no_token');
    assert.equal(beforeConnect.reason, 'disconnected');
    assert.equal(beforeConnect.diagnostics.client.tokenManagerStatus, 'disconnected');
    assert.equal(beforeConnect.diagnostics.client.tokenPresent, false);
    assert.equal(beforeConnect.diagnostics.client.tokenExpired, false);
    assert.equal(beforeConnect.diagnostics.client.requestBodyIncludesToken, false);
    assert.equal(beforeConnect.diagnostics.client.failedStage, 'client_token_missing');
    assert.equal(beforeConnect.diagnostics.server, null);

    // Step 1-3: Connect Google Drive, receive OAuth access token, display connected account
    let uiSnapshot = tokenManager.getSnapshot();
    const unsubView1 = tokenManager.subscribe(() => {
      uiSnapshot = tokenManager.getSnapshot();
    });

    googleSignInInvocations += 1;
    tokenManager.setToken({
      accessToken: ISSUING_TOKEN,
      account: {
        email: 'admin.pharmacy@univ-alger.dz',
        displayName: 'Pharmacy Admin',
        photoURL: null,
      },
      scope: ADMIN_DRIVE_READONLY_SCOPE,
      expiresInSeconds: 3600,
    });

    assert.equal(uiSnapshot.status, 'connected');
    assert.equal(uiSnapshot.hasToken, true);
    assert.equal(uiSnapshot.account?.email, 'admin.pharmacy@univ-alger.dz');
    assert.equal(uiSnapshot.scope, ADMIN_DRIVE_READONLY_SCOPE);
    assert.equal(uiSnapshot.remainingSeconds, 3600);
    assert.equal(uiSnapshot.expiresAt, currentNowMs + 3_600_000);

    // Step 4: Simulate navigating within the admin interface (unmount view 1, remount view 2)
    unsubView1();
    let remountedSnapshot = tokenManager.getSnapshot();
    const unsubView2 = tokenManager.subscribe(() => {
      remountedSnapshot = tokenManager.getSnapshot();
    });
    assert.equal(remountedSnapshot.status, 'connected');
    assert.equal(remountedSnapshot.account?.email, 'admin.pharmacy@univ-alger.dz');
    assert.equal(tokenManager.getValidAccessToken(), ISSUING_TOKEN);

    // Step 5-6: Click Verify -> exact same token reaches preflight handler without another sign-in
    nextGoogleErrorMode = 'api_disabled_403';
    const verifyRes1 = await executeAdminDrivePreflight({
      folderUrl: 'https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
      tokenManager,
      requestExecutor: httpRequestExecutor,
    });

    assert.equal(googleSignInInvocations, 1, 'Verify must not trigger another Google sign-in');
    assert.equal(capturedAuthHeaders.length, 1);
    assert.equal(capturedAuthHeaders[0], `Bearer ${ISSUING_TOKEN}`);
    assert.equal(verifyRes1.status, 'checked');
    assert.equal(verifyRes1.preflight.blockerCode, 'DRIVE_API_DISABLED');
    assert.equal(verifyRes1.preflight.googleHttpStatus, 403);
    assert.match(verifyRes1.preflight.googleErrorMessage ?? '', /Google Drive API has not been used/i);
    assert.equal(verifyRes1.diagnostics.client.correlationId, verifyRes1.diagnostics.correlationId);
    assert.equal(verifyRes1.diagnostics.client.tokenManagerStatus, 'connected');
    assert.equal(verifyRes1.diagnostics.client.tokenPresent, true);
    assert.equal(verifyRes1.diagnostics.client.tokenExpired, false);
    assert.equal(verifyRes1.diagnostics.client.contentTypeSent, 'application/json');
    assert.equal(verifyRes1.diagnostics.client.requestBodyIncludesToken, true);
    assert.equal(verifyRes1.diagnostics.client.failedStage, 'google_drive_api_about');
    assert.ok(verifyRes1.diagnostics.server);
    assert.equal(verifyRes1.diagnostics.server.correlationId, verifyRes1.diagnostics.correlationId);
    assert.equal(verifyRes1.diagnostics.server.expressJsonExecuted, true);
    assert.equal(verifyRes1.diagnostics.server.jsonBodyParsed, true);
    assert.equal(verifyRes1.diagnostics.server.tokenReceived, true);
    assert.equal(verifyRes1.diagnostics.server.tokenSource, 'body');
    assert.equal(verifyRes1.diagnostics.server.tokenAcceptedByValidation, true);
    assert.equal(verifyRes1.diagnostics.server.googleApiHttpStatus, 403);
    assert.equal(verifyRes1.diagnostics.server.googleErrorReason, 'SERVICE_DISABLED');
    assert.match(
      verifyRes1.diagnostics.server.googleErrorMessage ?? '',
      /Google Drive API has not been used/i
    );
    assert.equal(verifyRes1.diagnostics.server.failedStage, 'google_drive_api_about');
    assert.equal(JSON.stringify(verifyRes1.diagnostics).includes(ISSUING_TOKEN), false);
    // Token must NOT be cleared by Verify failure
    assert.equal(tokenManager.getValidAccessToken(), ISSUING_TOKEN);
    assert.equal(remountedSnapshot.status, 'connected');

    // Step 7: Verify Google 401 scope insufficiency displays actual error instead of TOKEN_MISSING_OR_EXPIRED
    nextGoogleErrorMode = 'scope_401';
    const verifyRes2 = await executeAdminDrivePreflight({
      folderUrl: 'https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
      tokenManager,
      requestExecutor: httpRequestExecutor,
    });
    assert.equal(verifyRes2.status, 'checked');
    assert.equal(verifyRes2.preflight.blockerCode, 'INSUFFICIENT_SCOPE');
    assert.equal(verifyRes2.preflight.googleHttpStatus, 401);
    assert.equal(verifyRes2.preflight.googleErrorReason, 'ACCESS_TOKEN_SCOPE_INSUFFICIENT');
    assert.match(verifyRes2.preflight.message, /insufficient authentication scopes/i);
    assert.equal(verifyRes2.diagnostics.client.correlationId, verifyRes2.diagnostics.correlationId);
    assert.equal(verifyRes2.diagnostics.client.requestBodyIncludesToken, true);
    assert.equal(verifyRes2.diagnostics.client.failedStage, 'google_token_insufficient_scope');
    assert.ok(verifyRes2.diagnostics.server);
    assert.equal(verifyRes2.diagnostics.server.correlationId, verifyRes2.diagnostics.correlationId);
    assert.equal(verifyRes2.diagnostics.server.expressJsonExecuted, true);
    assert.equal(verifyRes2.diagnostics.server.jsonBodyParsed, true);
    assert.equal(verifyRes2.diagnostics.server.tokenReceived, true);
    assert.equal(verifyRes2.diagnostics.server.tokenSource, 'body');
    assert.equal(verifyRes2.diagnostics.server.tokenAcceptedByValidation, true);
    assert.equal(verifyRes2.diagnostics.server.googleApiHttpStatus, 401);
    assert.equal(verifyRes2.diagnostics.server.googleErrorReason, 'ACCESS_TOKEN_SCOPE_INSUFFICIENT');
    assert.equal(verifyRes2.diagnostics.server.failedStage, 'google_token_insufficient_scope');
    assert.equal(JSON.stringify(verifyRes2.diagnostics).includes(ISSUING_TOKEN), false);
    assert.equal(tokenManager.getValidAccessToken(), ISSUING_TOKEN);

    // Step 8: Actual token expiration triggers proper explicit reconnect state
    currentNowMs += 3_600_000; // Advance 1 hour past expiresAt
    const afterExpiry = await executeAdminDrivePreflight({
      folderUrl: 'https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR',
      tokenManager,
      requestExecutor: httpRequestExecutor,
    });

    assert.equal(afterExpiry.status, 'no_token');
    assert.equal(afterExpiry.reason, 'expired');
    assert.equal(afterExpiry.diagnostics.client.tokenManagerStatus, 'expired');
    assert.equal(afterExpiry.diagnostics.client.tokenPresent, false);
    assert.equal(afterExpiry.diagnostics.client.tokenExpired, true);
    assert.equal(afterExpiry.diagnostics.client.requestBodyIncludesToken, false);
    assert.equal(afterExpiry.diagnostics.client.failedStage, 'client_token_expired');
    assert.equal(afterExpiry.diagnostics.server, null);
    assert.equal(JSON.stringify(afterExpiry.diagnostics).includes(ISSUING_TOKEN), false);
    assert.equal(remountedSnapshot.status, 'expired');
    assert.equal(remountedSnapshot.isExpired, true);
    assert.equal(remountedSnapshot.hasToken, false);
    // Preserves connected account identity so UI can prompt the admin explicitly to reconnect
    assert.equal(remountedSnapshot.account?.email, 'admin.pharmacy@univ-alger.dz');
    // Must not have fired an empty-token HTTP request after local expiry
    assert.equal(capturedAuthHeaders.length, 2);

    unsubView2();
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
  }
});
