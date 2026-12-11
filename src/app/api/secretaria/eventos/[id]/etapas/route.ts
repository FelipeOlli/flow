import { NextRequest } from "next/server";
import { secretariaRoute } from "@/lib/secretaria-route";
import { acaoEtapa, definirEtapas, obterEtapas } from "@/lib/secretaria-service";
import type { ParamsAcaoEtapa, ParamsDefinirEtapas } from "@/lib/secretaria-backend";

type Ctx = { params: Promise<{ id: string }> };

/** Cronograma em etapas do evento (leitura). */
export async function GET(req: NextRequest, context: Ctx) {
  return secretariaRoute(req, async (ctx) => obterEtapas(ctx, { id: (await context.params).id }));
}

/** Substitui o plano inteiro. Exige o token de escrita. */
export async function PUT(req: NextRequest, context: Ctx) {
  return secretariaRoute(
    req,
    async (ctx) => {
      const { id } = await context.params;
      const body = (await req.json()) as Omit<ParamsDefinirEtapas, "id">;
      return definirEtapas(ctx, { ...body, id });
    },
    { exigirEscrita: true }
  );
}

/** Concluir / pular / adiar / iniciar uma etapa. Exige o token de escrita. */
export async function POST(req: NextRequest, context: Ctx) {
  return secretariaRoute(
    req,
    async (ctx) => {
      const { id } = await context.params;
      const body = (await req.json()) as Omit<ParamsAcaoEtapa, "id">;
      return acaoEtapa(ctx, { ...body, id });
    },
    { exigirEscrita: true }
  );
}
