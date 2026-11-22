import { NextRequest, NextResponse } from "next/server";
import { autenticarChave, existeChave, registrarUso, type Principal } from "./api-keys";

/**
 * Autenticação e proteção da API da secretária.
 *
 * As chaves vêm de dois lugares (ver `api-keys.ts`):
 * - variáveis de ambiente: `FLOW_API_TOKEN` (leitura) e `FLOW_API_WRITE_TOKEN`
 *   (escrita) — já vinculadas ao painel;
 * - chaves geradas no painel de acesso, com agendas liberadas por chave.
 *
 * A chave de escrita também lê (é um superconjunto). O token do Google nunca sai do servidor — a API usa o
 * token store interno.
 */

const RATE_LIMIT_MAX = 120; // requisições
const RATE_LIMIT_WINDOW_MS = 60_000; // por minuto

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

export function getClientKey(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "local";
}

export interface TokenCheck {
  ok: boolean;
  status: number;
  erro?: string;
  /** Quem chamou (só quando `ok`): permissão e agendas liberadas. */
  principal?: Principal;
}

/**
 * Token apresentado na requisição.
 *
 * A API REST exige o prefixo `Bearer ` — a rota `/mcp` é que aceita outras
 * formas, porque o conector do claude.ai só deixa usar nomes de cabeçalho
 * aprovados por ele.
 */
export function extrairToken(req: NextRequest): string {
  const header = req.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
}

/**
 * Confere um valor de chave contra as chaves de ambiente e as do painel.
 *
 * Sem `exigirEscrita`, qualquer chave ativa passa. Com `exigirEscrita`, só
 * chave de escrita. A chave de escrita também lê (é superconjunto).
 */
export function avaliarToken(token: string, opts?: { exigirEscrita?: boolean }): TokenCheck {
  if (!existeChave()) {
    return { ok: false, status: 503, erro: "FLOW_API_TOKEN não configurado no servidor" };
  }
  if (opts?.exigirEscrita && !existeChave("escrita")) {
    return {
      ok: false,
      status: 503,
      erro: "FLOW_API_WRITE_TOKEN não configurado no servidor — escrita desabilitada",
    };
  }

  const auth = autenticarChave(token);
  if (!auth.ok) {
    return {
      ok: false,
      status: 401,
      erro: auth.motivo === "pausada" ? "Chave pausada no painel" : "Token inválido",
    };
  }
  if (opts?.exigirEscrita && auth.principal.permissao !== "escrita") {
    return { ok: false, status: 401, erro: "Token sem permissão de escrita" };
  }
  return { ok: true, status: 200, principal: auth.principal };
}

/** Confere o token da requisição (cabeçalho `Authorization: Bearer`). */
export function checkToken(
  req: NextRequest,
  opts?: { exigirEscrita?: boolean }
): TokenCheck {
  const token = extrairToken(req);
  if (!token) {
    return {
      ok: false,
      status: 401,
      erro: "Token ausente. Use: Authorization: Bearer <FLOW_API_TOKEN>",
    };
  }
  return avaliarToken(token, opts);
}

export interface RateLimitResult {
  ok: boolean;
  restante: number;
  resetAt: number;
}

export function checkRateLimit(key: string): RateLimitResult {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    const fresh = { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS };
    buckets.set(key, fresh);
    return { ok: true, restante: RATE_LIMIT_MAX - 1, resetAt: fresh.resetAt };
  }
  bucket.count += 1;
  if (bucket.count > RATE_LIMIT_MAX) {
    return { ok: false, restante: 0, resetAt: bucket.resetAt };
  }
  return { ok: true, restante: RATE_LIMIT_MAX - bucket.count, resetAt: bucket.resetAt };
}

/** Log de acesso da API — quem chamou, o quê e quanto tempo levou. */
export function logAccess(
  req: NextRequest,
  status: number,
  startedAt: number,
  extra?: Record<string, unknown>
): void {
  const durMs = Date.now() - startedAt;
  const path = req.nextUrl.pathname;
  const query = req.nextUrl.search;
  console.log(
    `[SECRETARIA] ${new Date().toISOString()} ${req.method} ${path}${query} ` +
      `${status} ${durMs}ms ip=${getClientKey(req)}${extra ? ` ${JSON.stringify(extra)}` : ""}`
  );
}

export type GuardResult =
  | { ok: true; principal: Principal }
  | { ok: false; response: NextResponse };

/**
 * Guarda comum das rotas: token + rate limit. Devolve a resposta de erro
 * pronta (401/429/503) quando o acesso não é permitido.
 */
export function guardSecretaria(
  req: NextRequest,
  startedAt: number,
  opts?: { exigirEscrita?: boolean }
): GuardResult {
  const token = checkToken(req, opts);
  if (!token.ok) {
    const res = NextResponse.json({ erro: token.erro }, { status: token.status });
    logAccess(req, token.status, startedAt, { motivo: "token" });
    return { ok: false, response: res };
  }

  const limit = checkRateLimit(getClientKey(req));
  if (!limit.ok) {
    const res = NextResponse.json(
      { erro: "Limite de requisições excedido. Tente em instantes." },
      { status: 429, headers: { "Retry-After": String(Math.ceil((limit.resetAt - Date.now()) / 1000)) } }
    );
    logAccess(req, 429, startedAt, { motivo: "rate_limit" });
    return { ok: false, response: res };
  }

  registrarUso(token.principal!.id);
  return { ok: true, principal: token.principal! };
}
