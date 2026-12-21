import assert from "node:assert/strict";
import test from "node:test";
import request from "supertest";
import { pool } from "../db.js";
import { createApp } from "../index.js";
import { hashToken } from "../lib/crypto.js";
import type { OAuthApplicationRow } from "./types.js";

const clientSecret = "amt_secret_test_value_1234567890";
const secretHash = hashToken(clientSecret);

function makeApplication(overrides: Partial<OAuthApplicationRow> = {}): OAuthApplicationRow {
  return {
    id: "app-1",
    workspace_id: "ws-1",
    environment_id: "env-1",
    environment_slug: "production",
    issuer: "https://auth.example.com",
    name: "Coolify",
    slug: "coolify",
    client_id: "amt_client_coolify",
    client_id_source: "auto",
    type: "web",
    status: "active",
    redirect_uris: ["https://coolify.example.com/auth/oidc/callback"],
    post_logout_redirect_uris: [],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "client_secret_basic",
    require_pkce: true,
    require_consent: false,
    allowed_scopes: ["openid", "profile", "email"],
    access_token_lifetime_seconds: 900,
    refresh_token_lifetime_seconds: 2_592_000,
    authorization_code_lifetime_seconds: 60,
    rotate_refresh_tokens: true,
    refresh_token_reuse_grace_seconds: 0,
    ...overrides,
  };
}

interface TraceInsert {
  status: string;
  oauthError: string | null;
  steps: Array<{ name: string; status: string; summary: string }>;
  redactedRequest: { query: Record<string, string>; headers: Record<string, string> };
}

function mockTokenPool(
  t: test.TestContext,
  application: OAuthApplicationRow | undefined,
  options: { secretHashes?: string[] } = {},
) {
  const traces: TraceInsert[] = [];
  let lastUsedUpdated = false;
  const hashes = options.secretHashes ?? [secretHash];

  t.mock.method(pool, "query", async (statement: string, values?: unknown[]) => {
    if (statement.includes("FROM oauth_applications a JOIN environments e")) {
      return { rows: application && values?.[0] === application.client_id ? [application] : [] };
    }
    if (statement.includes("SELECT secret_hash FROM client_credentials")) {
      return { rows: hashes.map((secret_hash) => ({ secret_hash })) };
    }
    if (statement.includes("UPDATE client_credentials SET last_used_at")) {
      lastUsedUpdated = true;
      return { rows: [] };
    }
    if (statement.includes("INSERT INTO authorization_traces")) {
      traces.push({
        status: String(values?.[4] ?? ""),
        oauthError: (values?.[17] as string | null) ?? null,
        steps: JSON.parse(String(values?.[19] ?? "[]")) as TraceInsert["steps"],
        redactedRequest: JSON.parse(String(values?.[20] ?? "{}")) as TraceInsert["redactedRequest"],
      });
      return { rows: [] };
    }
    return { rows: [] };
  });

  return {
    traces,
    wasLastUsedUpdated: () => lastUsedUpdated,
  };
}

await test("confidential client configured as client_secret_basic accepts both HTTP Basic and form-body client_secret_post", async (t) => {
  const app = createApp();
  const application = makeApplication({ token_endpoint_auth_method: "client_secret_basic" });

  // 1. Form-body client_secret_post (used by Coolify / Laravel Socialite) authenticates and passes client auth
  const postState = mockTokenPool(t, application);
  const postResponse = await request(app)
    .post("/oauth/token")
    .type("form")
    .send({
      grant_type: "client_credentials",
      client_id: application.client_id,
      client_secret: clientSecret,
    })
    .expect(400);
  // Client auth succeeded (updated credential last_used_at) before hitting the grant check.
  assert.equal(postResponse.body.error, "unauthorized_client");
  assert.equal(postState.wasLastUsedUpdated(), true);
  assert.equal(postState.traces.length, 1);
  assert.equal(postState.traces[0]?.status, "denied");
  assert.equal(postState.traces[0]?.oauthError, "unauthorized_client");
  assert.equal(
    postState.traces[0]?.steps.some(
      (step) => step.name === "Client authenticated" && step.summary.includes("client_secret_post"),
    ),
    true,
  );
  assert.equal(postState.traces[0]?.redactedRequest.query.client_secret, "[redacted]");

  // 2. HTTP Basic also authenticates cleanly
  t.mock.restoreAll();
  const basicState = mockTokenPool(t, application);
  const basicHeader = `Basic ${Buffer.from(`${application.client_id}:${clientSecret}`).toString("base64")}`;
  const basicResponse = await request(app)
    .post("/oauth/token")
    .set("authorization", basicHeader)
    .type("form")
    .send({ grant_type: "client_credentials" })
    .expect(400);
  assert.equal(basicResponse.body.error, "unauthorized_client");
  assert.equal(basicState.wasLastUsedUpdated(), true);
  assert.equal(
    basicState.traces[0]?.steps.some(
      (step) =>
        step.name === "Client authenticated" && step.summary.includes("client_secret_basic"),
    ),
    true,
  );
  assert.equal(basicState.traces[0]?.redactedRequest.headers.authorization, "[redacted]");
});

await test("confidential client configured as client_secret_post accepts HTTP Basic and form-body secrets", async (t) => {
  const app = createApp();
  const application = makeApplication({ token_endpoint_auth_method: "client_secret_post" });

  const state = mockTokenPool(t, application);
  const basicHeader = `Basic ${Buffer.from(`${application.client_id}:${clientSecret}`).toString("base64")}`;
  const response = await request(app)
    .post("/oauth/token")
    .set("authorization", basicHeader)
    .type("form")
    .send({ grant_type: "client_credentials" })
    .expect(400);

  assert.equal(response.body.error, "unauthorized_client");
  assert.equal(state.wasLastUsedUpdated(), true);
});

await test("token endpoint rejects mixed Basic and form-body credentials and records a denied trace", async (t) => {
  const app = createApp();
  const application = makeApplication({ token_endpoint_auth_method: "client_secret_basic" });
  const state = mockTokenPool(t, application);
  const basicHeader = `Basic ${Buffer.from(`${application.client_id}:${clientSecret}`).toString("base64")}`;

  const response = await request(app)
    .post("/oauth/token")
    .set("authorization", basicHeader)
    .type("form")
    .send({
      grant_type: "authorization_code",
      client_id: application.client_id,
      client_secret: clientSecret,
      code: "code-123",
    })
    .expect(401);

  assert.equal(response.body.error, "invalid_client");
  assert.match(response.body.error_description as string, /one client authentication method/i);
  assert.equal(state.wasLastUsedUpdated(), false);
  assert.equal(state.traces.length, 1);
  assert.equal(state.traces[0]?.status, "denied");
  assert.equal(state.traces[0]?.oauthError, "invalid_client");
  assert.equal(state.traces[0]?.redactedRequest.query.client_secret, "[redacted]");
  assert.equal(state.traces[0]?.redactedRequest.headers.authorization, "[redacted]");
});

await test("token endpoint rejects wrong client secret and records a denied trace", async (t) => {
  const app = createApp();
  const application = makeApplication();
  const state = mockTokenPool(t, application);

  const response = await request(app)
    .post("/oauth/token")
    .type("form")
    .send({
      grant_type: "authorization_code",
      client_id: application.client_id,
      client_secret: "wrong-secret",
      code: "code-123",
    })
    .expect(401);

  assert.equal(response.body.error, "invalid_client");
  assert.equal(state.wasLastUsedUpdated(), false);
  assert.equal(state.traces.length, 1);
  assert.equal(state.traces[0]?.status, "denied");
  assert.equal(state.traces[0]?.oauthError, "invalid_client");
  assert.equal(state.traces[0]?.redactedRequest.query.client_secret, "[redacted]");
});

await test("token endpoint rejects mismatched client_id between Basic auth and request body", async (t) => {
  const app = createApp();
  const application = makeApplication();
  const state = mockTokenPool(t, application);
  const basicHeader = `Basic ${Buffer.from(`${application.client_id}:${clientSecret}`).toString("base64")}`;

  const response = await request(app)
    .post("/oauth/token")
    .set("authorization", basicHeader)
    .type("form")
    .send({
      grant_type: "authorization_code",
      client_id: "amt_client_other",
      code: "code-123",
    })
    .expect(401);

  assert.equal(response.body.error, "invalid_client");
  assert.match(response.body.error_description as string, /does not match/i);
  assert.equal(state.traces.length, 1);
});

await test("token endpoint rejects malformed Basic authorization headers", async (t) => {
  const app = createApp();
  const application = makeApplication();
  const state = mockTokenPool(t, application);

  const response = await request(app)
    .post("/oauth/token")
    .set("authorization", `Basic ${Buffer.from("missing-colon").toString("base64")}`)
    .type("form")
    .send({
      grant_type: "authorization_code",
      client_id: application.client_id,
      client_secret: clientSecret,
    })
    .expect(401);

  assert.equal(response.body.error, "invalid_client");
  assert.match(response.body.error_description as string, /malformed/i);
  assert.equal(state.traces.length, 1);
});

await test("public client rejects secrets at the token endpoint and records a denied trace", async (t) => {
  const app = createApp();
  const application = makeApplication({
    type: "spa",
    token_endpoint_auth_method: "none",
  });
  const state = mockTokenPool(t, application);

  const response = await request(app)
    .post("/oauth/token")
    .type("form")
    .send({
      grant_type: "authorization_code",
      client_id: application.client_id,
      client_secret: clientSecret,
    })
    .expect(401);

  assert.equal(response.body.error, "invalid_client");
  assert.match(response.body.error_description as string, /public client/i);
  assert.equal(state.traces.length, 1);
  assert.equal(state.traces[0]?.oauthError, "invalid_client");
});
