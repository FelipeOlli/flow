import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { ChaveErro, atualizarChave, excluirChave, rotacionarChave } from "@/lib/api-keys";

/**
 * PATCH  → renomeia, muda as agendas liberadas, pausa/reativa
 *          (`{ rotacionar: true }` troca o valor de uma chave do painel).
 * DELETE → apaga uma chave do painel. As de ambiente só podem ser pausadas.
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

type Params = { params: { id: string } };

export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    if (body?.rotacionar === true) {
      const { chave, valor } = rotacionarChave(params.id);
      return NextResponse.json({ chave, valor }, { headers: SEM_CACHE });
    }
    const chave = atualizarChave(params.id, {
      nome: body?.nome,
      agendas: body?.agendas,
      ativa: body?.ativa,
    });
    return NextResponse.json({ chave }, { headers: SEM_CACHE });
  } catch (err) {
    return responderErro(err);
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    excluirChave(params.id);
    return NextResponse.json({ ok: true }, { headers: SEM_CACHE });
  } catch (err) {
    return responderErro(err);
  }
}
