import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { ChaveErro, criarChave, listarChaves } from "@/lib/api-keys";
import { listReadableCalendars } from "@/lib/google-calendar";
import { getValidAccessToken } from "@/lib/token-store";

/**
 * Painel de acesso da API e do MCP (sessão do app, não bearer).
 *
 * GET  → chaves (as de ambiente já vêm vinculadas), agendas e endereços.
 * POST → gera uma chave nova; o valor só aparece nesta resposta.
 */

export const dynamic = "force-dynamic";

const SEM_CACHE = { "Cache-Control": "no-store" };

function responderErro(err: unknown): NextResponse {
  if (err instanceof ChaveErro) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error("[ACESSO] erro:", err);
  return NextResponse.json({ error: "Erro interno" }, { status: 500 });
}

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let agendas: { id: string; nome: string; cor: string | null }[] = [];
  const accessToken = await getValidAccessToken();
  if (accessToken) {
    try {
      const lista = await listReadableCalendars(accessToken);
      agendas = lista.map((a) => ({ id: a.id, nome: a.name, cor: a.bgColor ?? null }));
    } catch (err) {
      console.error("[ACESSO] falha ao listar agendas:", err);
    }
  }

  const base = (process.env.NEXTAUTH_URL ?? req.nextUrl.origin).replace(/\/$/, "");
  return NextResponse.json(
    {
      chaves: listarChaves(),
      agendas,
      googleConectado: Boolean(accessToken),
      enderecos: { mcp: `${base}/mcp`, api: `${base}/api/secretaria` },
    },
    { headers: SEM_CACHE }
  );
}

export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    const { chave, valor } = criarChave({
      nome: body?.nome,
      permissao: body?.permissao,
      agendas: body?.agendas,
    });
    return NextResponse.json({ chave, valor }, { status: 201, headers: SEM_CACHE });
  } catch (err) {
    return responderErro(err);
  }
}
