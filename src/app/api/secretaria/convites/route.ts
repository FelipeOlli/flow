import { NextRequest } from "next/server";
import { secretariaRoute } from "@/lib/secretaria-route";
import { listarConvites } from "@/lib/secretaria-service";

/** Convites em aberto (de ontem a 90 dias à frente). */
export async function GET(req: NextRequest) {
  return secretariaRoute(req, (ctx) => listarConvites(ctx));
}
