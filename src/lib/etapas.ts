import fs from "fs";
import path from "path";
import { randomUUID } from "crypto";

/**
 * Cronograma em etapas de um evento: meta, prazo e passos concretos.
 *
 * Guardado em arquivo (mesmo padrão do delegate-contacts), não em
 * `extendedProperties` do Google: o limite de 1 KB por valor / 8 KB por evento
 * não comporta um plano com várias etapas. Sem imports do app — o Node lê
 * este arquivo direto nos testes.
 */

export type StatusEtapa = "pendente" | "em_andamento" | "concluida" | "pulada";
export type QuemFaz = "usuario" | "delegado" | "visao";

export interface Etapa {
  id: string;
  /** Passo concreto, começando com verbo. */
  titulo: string;
  status: StatusEtapa;
  quem: QuemFaz;
  /** Nome de quem tem a etapa, quando `quem` = "delegado". */
  responsavel?: string;
  /** Data prevista (YYYY-MM-DD). */
  previsto?: string;
  /** Esforço estimado em minutos. */
  minutos?: number;
  /** Quantas vezes o passo foi adiado (2 → sugerir dividir). */
  adiamentos: number;
  concluidaEm?: string;
}

export interface PlanoEtapas {
  eventoId: string;
  /** Resultado esperado — define quando o evento está concluído. */
  meta?: string;
  /** Data de conclusão (YYYY-MM-DD). */
  prazo?: string;
  etapas: Etapa[];
  atualizadoEm: string;
}

export interface EntradaEtapa {
  id?: string;
  titulo: string;
  status?: StatusEtapa;
  quem?: QuemFaz;
  responsavel?: string;
  previsto?: string;
  minutos?: number;
  adiamentos?: number;
  concluidaEm?: string;
}

export interface EntradaPlano {
  meta?: string | null;
  prazo?: string | null;
  etapas: EntradaEtapa[];
}

export interface Progresso {
  total: number;
  concluidas: number;
  puladas: number;
  /** "3 de 7 etapas concluídas" */
  texto: string;
}

const STATUS: StatusEtapa[] = ["pendente", "em_andamento", "concluida", "pulada"];
const QUEM: QuemFaz[] = ["usuario", "delegado", "visao"];
const MAX_ETAPAS = 50;
const MAX_TITULO = 300;

function ehDataISO(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
}

/** Valida e normaliza um plano vindo de fora. Lança Error com mensagem em português. */
export function normalizarPlano(
  eventoId: string,
  entrada: EntradaPlano,
  agora: Date = new Date()
): PlanoEtapas {
  if (!entrada || !Array.isArray(entrada.etapas)) {
    throw new Error("`etapas` deve ser uma lista.");
  }
  if (entrada.etapas.length > MAX_ETAPAS) {
    throw new Error(`Máximo de ${MAX_ETAPAS} etapas por evento.`);
  }

  const prazo = entrada.prazo ?? undefined;
  if (prazo !== undefined && !ehDataISO(prazo)) {
    throw new Error("`prazo` deve estar no formato YYYY-MM-DD.");
  }
  const meta = entrada.meta?.trim() || undefined;

  const vistos = new Set<string>();
  const etapas = entrada.etapas.map((e, i): Etapa => {
    const n = i + 1;
    const titulo = typeof e?.titulo === "string" ? e.titulo.trim() : "";
    if (!titulo) throw new Error(`Etapa ${n}: título obrigatório.`);
    if (titulo.length > MAX_TITULO) throw new Error(`Etapa ${n}: título passa de ${MAX_TITULO} caracteres.`);

    const status = e.status ?? "pendente";
    if (!STATUS.includes(status)) throw new Error(`Etapa ${n}: status inválido.`);
    const quem = e.quem ?? "usuario";
    if (!QUEM.includes(quem)) throw new Error(`Etapa ${n}: "quem" inválido.`);
    if (e.previsto !== undefined && !ehDataISO(e.previsto)) {
      throw new Error(`Etapa ${n}: \`previsto\` deve estar no formato YYYY-MM-DD.`);
    }
    if (e.minutos !== undefined && (!Number.isInteger(e.minutos) || e.minutos <= 0)) {
      throw new Error(`Etapa ${n}: \`minutos\` deve ser um inteiro positivo.`);
    }
    const adiamentos = e.adiamentos ?? 0;
    if (!Number.isInteger(adiamentos) || adiamentos < 0) {
      throw new Error(`Etapa ${n}: \`adiamentos\` inválido.`);
    }

    let id = e.id?.trim() || randomUUID().slice(0, 8);
    if (vistos.has(id)) throw new Error(`Etapa ${n}: id repetido.`);
    vistos.add(id);

    const responsavel = e.responsavel?.trim() || undefined;
    return {
      id,
      titulo,
      status,
      quem,
      responsavel: quem === "delegado" ? responsavel : undefined,
      previsto: e.previsto,
      minutos: e.minutos,
      adiamentos,
      concluidaEm:
        status === "concluida" ? (e.concluidaEm ?? agora.toISOString()) : undefined,
    };
  });

  return { eventoId, meta, prazo, etapas, atualizadoEm: agora.toISOString() };
}

/** Primeira etapa ainda aberta, em ordem. É o único passo que vai pro lembrete. */
export function proximoPasso(plano: PlanoEtapas | null | undefined): Etapa | null {
  if (!plano) return null;
  return (
    plano.etapas.find((e) => e.status === "em_andamento") ??
    plano.etapas.find((e) => e.status === "pendente") ??
    null
  );
}

export function progresso(plano: PlanoEtapas): Progresso {
  const total = plano.etapas.length;
  const concluidas = plano.etapas.filter((e) => e.status === "concluida").length;
  const puladas = plano.etapas.filter((e) => e.status === "pulada").length;
  const sufixo = puladas ? ` (${puladas} pulada${puladas > 1 ? "s" : ""})` : "";
  return {
    total,
    concluidas,
    puladas,
    texto: `${concluidas} de ${total} etapa${total === 1 ? "" : "s"} concluída${total === 1 ? "" : "s"}${sufixo}`,
  };
}

/**
 * Ritmo: quantas etapas já deveriam estar fechadas hoje (pela data prevista)
 * contra quantas estão. `atrasado` = real abaixo do esperado.
 */
export function ritmo(
  plano: PlanoEtapas,
  hoje: string
): { esperado: number; real: number; atrasado: boolean } {
  const esperado = plano.etapas.filter((e) => e.previsto && e.previsto < hoje).length;
  const real = plano.etapas.filter(
    (e) => e.previsto && e.previsto < hoje && (e.status === "concluida" || e.status === "pulada")
  ).length;
  return { esperado, real, atrasado: real < esperado };
}

export type AcaoEtapa =
  | { tipo: "concluir" }
  | { tipo: "pular" }
  | { tipo: "adiar"; novaData?: string }
  | { tipo: "iniciar" };

/** Aplica uma ação a uma etapa e devolve o novo plano (não muta o original). */
export function aplicarAcao(
  plano: PlanoEtapas,
  etapaId: string,
  acao: AcaoEtapa,
  agora: Date = new Date()
): { plano: PlanoEtapas; sugerirDividir: boolean } {
  const idx = plano.etapas.findIndex((e) => e.id === etapaId);
  if (idx < 0) throw new Error("Etapa não encontrada.");
  const etapas = plano.etapas.map((e) => ({ ...e }));
  const alvo = etapas[idx];
  let sugerirDividir = false;

  switch (acao.tipo) {
    case "concluir":
      alvo.status = "concluida";
      alvo.concluidaEm = agora.toISOString();
      break;
    case "pular":
      alvo.status = "pulada";
      break;
    case "iniciar":
      alvo.status = "em_andamento";
      break;
    case "adiar":
      if (acao.novaData !== undefined && !ehDataISO(acao.novaData)) {
        throw new Error("`novaData` deve estar no formato YYYY-MM-DD.");
      }
      alvo.adiamentos += 1;
      alvo.status = "pendente";
      if (acao.novaData) alvo.previsto = acao.novaData;
      sugerirDividir = alvo.adiamentos >= 2;
      break;
  }

  return {
    plano: { ...plano, etapas, atualizadoEm: agora.toISOString() },
    sugerirDividir,
  };
}

// ───────────────────────────── Armazenamento ─────────────────────────────

const DATA_DIR = process.env.NODE_ENV === "production" ? "/app/data" : process.cwd();
const ARQUIVO = process.env.ETAPAS_FILE ?? path.join(DATA_DIR, ".etapas.json");

function lerTudo(): Record<string, PlanoEtapas> {
  try {
    const dados = JSON.parse(fs.readFileSync(ARQUIVO, "utf-8"));
    return dados && typeof dados === "object" && !Array.isArray(dados) ? dados : {};
  } catch {
    return {};
  }
}

function gravarTudo(tudo: Record<string, PlanoEtapas>): void {
  fs.mkdirSync(path.dirname(ARQUIVO), { recursive: true });
  const tmp = `${ARQUIVO}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(tudo, null, 2), "utf-8");
  fs.renameSync(tmp, ARQUIVO);
}

export function lerPlano(eventoId: string): PlanoEtapas | null {
  return lerTudo()[eventoId] ?? null;
}

export function salvarPlano(plano: PlanoEtapas): void {
  const tudo = lerTudo();
  tudo[plano.eventoId] = plano;
  gravarTudo(tudo);
}

export function removerPlano(eventoId: string): void {
  const tudo = lerTudo();
  if (!(eventoId in tudo)) return;
  delete tudo[eventoId];
  gravarTudo(tudo);
}
