import { NextRequest } from "next/server";
import { secretariaRoute } from "@/lib/secretaria-route";
import { listarCobranca } from "@/lib/secretaria-service";

/** Painel de Cobrança: delegações em aberto por pessoa, atrasadas primeiro. */
export async function GET(req: NextRequest) {
  return secretariaRoute(req, (ctx) => listarCobranca(ctx));
}
