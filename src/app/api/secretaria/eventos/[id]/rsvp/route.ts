import { NextRequest } from "next/server";
import { secretariaRoute } from "@/lib/secretaria-route";
import { responderConvite } from "@/lib/secretaria-service";
import type { ParamsResponderConvite } from "@/lib/secretaria-backend";

/**
 * Responde um convite. Body: `{ resposta: "aceito"|"talvez"|"recusado", agendaId?, escopo?: "esta"|"todas" }`.
 * Exige o token de escrita.
 */
export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return secretariaRoute(
    req,
    async (ctx) => {
      const { id } = await context.params;
      const body = (await req.json()) as Omit<ParamsResponderConvite, "id">;
      return responderConvite(ctx, { ...body, id });
    },
    { exigirEscrita: true }
  );
}
