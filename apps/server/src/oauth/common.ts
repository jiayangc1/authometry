import type { Request, Response } from "express";
import { query } from "../db.js";
import { ApiError } from "../lib/http.js";
import { constantTimeEqual, hashToken } from "../lib/crypto.js";
import type { OAuthApplicationRow } from "./types.js";
import { verifyAgentAssertion } from "./agents.js";

export async function findApplicationByClientId(
  clientId: string,
): Promise<OAuthApplicationRow | undefined> {
  const [application] = await query<OAuthApplicationRow>(
    `SELECT a.*, e.issuer, e.slug AS environment_slug
     FROM oauth_applications a JOIN environments e ON e.id = a.environment_id
     WHERE a.client_id = $1 AND e.status = 'active'`,
    [clientId],
  );
  return application;
}

function normalizedIssuerPath(issuer: string): string {
  const path = new URL(issuer).pathname.replace(/\/$/, "");
  return path === "/" ? "" : path;
}

export function assertApplicationRoute(application: OAuthApplicationRow, request: Request): void {
  const requestPath = new URL(request.originalUrl, application.issuer).pathname;
  const marker = requestPath.indexOf("/oauth/");
  if (marker < 0 || requestPath.slice(0, marker) !== normalizedIssuerPath(application.issuer)) {
    throw new ApiError(400, "invalid_client", "The OAuth client is not available at this issuer.");
  }
}

export type AuthenticatedClientMethod =
  "none" | "client_secret_basic" | "client_secret_post" | "private_key_jwt";

export interface AuthenticateClientOptions {
  onApplicationResolved?: (application: OAuthApplicationRow) => void;
  onAuthenticated?: (method: AuthenticatedClientMethod) => void;
}

function decodeFormComponent(value: string): string {
  return decodeURIComponent(value.replace(/\+/g, "%20"));
}

function parseBasicAuthorization(request: Request):
  | { present: false }
  | { present: true; valid: false }
  | {
      present: true;
      valid: true;
      clientId: string;
      secret: string;
    } {
  const value = request.get("authorization");
  const match = value?.match(/^Basic\s+(.+)$/i);
  if (!match) return { present: false };
  try {
    const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0) return { present: true, valid: false };
    return {
      present: true,
      valid: true,
      clientId: decodeFormComponent(decoded.slice(0, separator)),
      secret: decodeFormComponent(decoded.slice(separator + 1)),
    };
  } catch {
    return { present: true, valid: false };
  }
}

export async function authenticateClient(
  request: Request,
  options?: AuthenticateClientOptions,
): Promise<OAuthApplicationRow> {
  const basic = parseBasicAuthorization(request);
  const body = (request.body ?? {}) as Record<string, unknown>;
  const bodyClientId = typeof body.client_id === "string" ? body.client_id : "";
  const bodyClientSecret = typeof body.client_secret === "string" ? body.client_secret : "";
  const bodyAssertionType =
    typeof body.client_assertion_type === "string" ? body.client_assertion_type : "";
  const bodyAssertion = typeof body.client_assertion === "string" ? body.client_assertion : "";

  const basicCredentials = basic.present && basic.valid ? basic : undefined;
  const clientId = basicCredentials?.clientId || bodyClientId;
  const application = clientId ? await findApplicationByClientId(clientId) : undefined;
  if (application) options?.onApplicationResolved?.(application);

  if (basic.present && !basic.valid) {
    throw new ApiError(401, "invalid_client", "The HTTP Basic authorization header is malformed.");
  }
  if (!application || application.status !== "active") {
    throw new ApiError(401, "invalid_client", "Client authentication failed.");
  }
  assertApplicationRoute(application, request);

  const hasBasic = Boolean(basicCredentials);
  const hasBodySecret = bodyClientSecret.length > 0;
  const hasAssertion = bodyAssertion.length > 0 || bodyAssertionType.length > 0;
  if (Number(hasBasic) + Number(hasBodySecret) + Number(hasAssertion) > 1) {
    throw new ApiError(
      401,
      "invalid_client",
      "Use only one client authentication method per request.",
    );
  }
  if (basicCredentials && bodyClientId && bodyClientId !== basicCredentials.clientId) {
    throw new ApiError(
      401,
      "invalid_client",
      "The client ID in HTTP Basic authentication does not match the request body.",
    );
  }

  if (application.token_endpoint_auth_method === "none") {
    if (hasBasic || hasBodySecret || hasAssertion) {
      throw new ApiError(401, "invalid_client", "This public client does not use a client secret.");
    }
    options?.onAuthenticated?.("none");
    return application;
  }
  if (application.token_endpoint_auth_method === "private_key_jwt") {
    if (
      bodyAssertionType !== "urn:ietf:params:oauth:client-assertion-type:jwt-bearer" ||
      !bodyAssertion
    ) {
      throw new ApiError(401, "invalid_client", "A private_key_jwt client assertion is required.");
    }
    await verifyAgentAssertion(
      bodyAssertion,
      application.client_id,
      `${application.issuer}/oauth/token`,
    );
    options?.onAuthenticated?.("private_key_jwt");
    return application;
  }

  if (hasAssertion) {
    throw new ApiError(
      401,
      "invalid_client",
      "This client must authenticate with a client secret.",
    );
  }
  const suppliedSecret = basicCredentials?.secret ?? bodyClientSecret;
  if (!suppliedSecret) throw new ApiError(401, "invalid_client", "Client authentication failed.");
  const credentials = await query<{ secret_hash: string }>(
    `SELECT secret_hash FROM client_credentials
     WHERE application_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
    [application.id],
  );
  const suppliedHash = hashToken(suppliedSecret);
  if (!credentials.some(({ secret_hash }) => constantTimeEqual(secret_hash, suppliedHash))) {
    throw new ApiError(401, "invalid_client", "Client authentication failed.");
  }
  await query(
    "UPDATE client_credentials SET last_used_at = now() WHERE application_id = $1 AND secret_hash = $2",
    [application.id, suppliedHash],
  );
  options?.onAuthenticated?.(basicCredentials ? "client_secret_basic" : "client_secret_post");
  return application;
}

export function oauthError(
  response: Response,
  status: number,
  error: string,
  description: string,
): void {
  response.set("Cache-Control", "no-store");
  response.set("Pragma", "no-cache");
  response.status(status).json({ error, error_description: description });
}
