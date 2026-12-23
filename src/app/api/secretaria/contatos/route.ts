import { NextRequest } from "next/server";
import { secretariaRoute } from "@/lib/secretaria-route";
import { listarContatos } from "@/lib/secretaria-service";

/** Nomes já usados como responsável + convidados frequentes. */
export async function GET(req: NextRequest) {
  return secretariaRoute(req, (ctx) => listarContatos(ctx));
}
