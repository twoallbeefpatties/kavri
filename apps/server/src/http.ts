import type { FastifyRequest } from "fastify";
import type { Role } from "./access.js";

/** Who a request is from. Everything it reads or changes is limited to this person. */
export interface Caller {
  /** Null only for devices added before the server had its first account. */
  userId: string | null;
  role: Role | null;
  deviceId: string;
  /** Set when a person signed in, and missing for a device. */
  signIn?: string;
  /** Set for an AI agent's token. It records only as itself, unless it may use the person's timer too. */
  agent?: { id: string; forPerson: boolean; expiresAt: number };
}

declare module "fastify" {
  interface FastifyContextConfig {
    /** Works before someone has turned on two-factor on a server that requires it. */
    beforeTwoFactor?: boolean;
  }
  interface FastifyRequest {
    caller: Caller;
  }
}

export class ApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const text = (maxLength: number) => ({ type: "string", minLength: 1, maxLength });

export const errorBody = {
  type: "object",
  properties: {
    error: {
      type: "object",
      properties: { code: { type: "string" }, message: { type: "string" } },
    },
  },
};

const COOKIE = "kavri_session";
/** From when Kavri was called Tymora. It can go once those sign-ins have ended, after January 2027. */
const OLD_COOKIE = "tymora_session";

export function readCookie(request: FastifyRequest): string | undefined {
  const find = (wanted: string) => {
    for (const part of (request.headers.cookie ?? "").split(";")) {
      const [name, value] = part.trim().split("=");
      if (name === wanted && value) return value;
    }
    return undefined;
  };
  return find(COOKIE) ?? find(OLD_COOKIE);
}

/**
 * Whether the browser reached Kavri over HTTPS, directly or through a proxy such as Traefik that says so. With several
 * proxies, one that says so is enough: a wrong "yes" only makes the cookie stricter, and a wrong "no" would make it weaker.
 */
export function isHttps(request: FastifyRequest): boolean {
  const forwarded = String(request.headers["x-forwarded-proto"] ?? "").split(",");
  return request.protocol === "https" || forwarded.some((one) => one.trim().toLowerCase() === "https");
}

/** Scripts cannot read it, and other sites cannot make the browser send it. */
export function cookie(request: FastifyRequest, token: string, maxAgeMs: number): string {
  const secure = isHttps(request);
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? "; Secure" : ""}`;
}

/** SameSite treats every port on one computer as the same site, so pages are checked by their full address too. */
export function fromAnotherSite(request: FastifyRequest): boolean {
  const site = request.headers["sec-fetch-site"];
  if (site !== undefined) return site !== "same-origin" && site !== "none";
  const { origin } = request.headers;
  if (origin === undefined) return false;
  try {
    return new URL(origin).host !== request.headers.host;
  } catch {
    return true;
  }
}

/** True when the page was opened at an address that only works on the server's own computer. */
export function isLocalAddress(request: FastifyRequest): boolean {
  // A proxy can pass on requests from anywhere under a local name.
  if (["forwarded", "via", "x-forwarded-for", "x-forwarded-host"].some((name) => name in request.headers)) return false;
  try {
    const { hostname } = new URL(`http://${request.headers.host}`);
    return ["localhost", "127.0.0.1", "[::1]"].includes(hostname) || hostname.endsWith(".localhost");
  } catch {
    return false;
  }
}
