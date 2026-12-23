import { NextRequest } from "next/server";
import { secretariaRoute } from "@/lib/secretaria-route";
import { obterEstatisticas } from "@/lib/secretaria-service";

/** Números do dashboard. Query: `ano` (padrão: o atual). */
export async function GET(req: NextRequest) {
  return secretariaRoute(req, (ctx) => {
    const ano = req.nextUrl.searchParams.get("ano");
    return obterEstatisticas(ctx, { ano: ano ? Number(ano) : undefined });
  });
}
