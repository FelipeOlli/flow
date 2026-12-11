import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import {
  aplicarAcao,
  lerPlano,
  normalizarPlano,
  progresso,
  proximoPasso,
  ritmo,
  salvarPlano,
  type AcaoEtapa,
  type EntradaPlano,
  type PlanoEtapas,
} from "@/lib/etapas";
import { getDateKeyInTimeZone } from "@/lib/timezone";

/** Etapas de um evento para a tela (sessão NextAuth). */

type Ctx = { params: Promise<{ eventId: string }> };

function resposta(eventId: string, plano: PlanoEtapas | null) {
  const tz = process.env.DEFAULT_TIMEZONE ?? "America/Sao_Paulo";
  const base = plano ?? { eventoId: eventId, etapas: [], atualizadoEm: "" };
  return {
    ...base,
    progresso: progresso(base as PlanoEtapas).texto,
    proximoPasso: proximoPasso(plano),
    ritmo:
      plano && plano.etapas.some((e) => e.previsto)
        ? ritmo(plano, getDateKeyInTimeZone(new Date(), tz))
        : undefined,
  };
}

const headers = { "Cache-Control": "no-store" };

export async function GET(_req: NextRequest, { params }: Ctx) {
  if (!(await auth())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { eventId } = await params;
  return NextResponse.json(resposta(eventId, lerPlano(eventId)), { headers });
}

/** Substitui o plano inteiro (editar, reordenar, dividir etapas). */
export async function PUT(req: NextRequest, { params }: Ctx) {
  if (!(await auth())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { eventId } = await params;
  try {
    const plano = normalizarPlano(eventId, (await req.json()) as EntradaPlano);
    salvarPlano(plano);
    return NextResponse.json(resposta(eventId, plano), { headers });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Plano inválido" }, { status: 400 });
  }
}

/** Concluir / pular / adiar / iniciar uma etapa. */
export async function POST(req: NextRequest, { params }: Ctx) {
  if (!(await auth())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { eventId } = await params;
  const atual = lerPlano(eventId);
  if (!atual) return NextResponse.json({ error: "Evento sem etapas" }, { status: 404 });
  try {
    const body = (await req.json()) as { etapaId: string; acao: AcaoEtapa["tipo"]; novaData?: string };
    const acao: AcaoEtapa =
      body.acao === "adiar" ? { tipo: "adiar", novaData: body.novaData } : ({ tipo: body.acao } as AcaoEtapa);
    if (!["concluir", "pular", "adiar", "iniciar"].includes(body.acao)) {
      return NextResponse.json({ error: "Ação inválida" }, { status: 400 });
    }
    const { plano, sugerirDividir } = aplicarAcao(atual, body.etapaId, acao);
    salvarPlano(plano);
    return NextResponse.json({ ...resposta(eventId, plano), sugerirDividir }, { headers });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Ação inválida" }, { status: 400 });
  }
}
