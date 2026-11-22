import crypto from "crypto";
import fs from "fs";
import path from "path";

/**
 * Chaves de acesso da API e do MCP da secretária.
 *
 * Duas origens, uma lista só:
 * - **env** — `FLOW_API_TOKEN` (leitura) e `FLOW_API_WRITE_TOKEN` (escrita).
 *   Já existem e já estão em uso nos conectores; aparecem no painel
 *   automaticamente, sem ninguém cadastrar. O valor vive só no ambiente — no
 *   arquivo ficam apenas os ajustes (nome, agendas, pausada).
 * - **painel** — geradas pela tela de acesso. Só o hash SHA-256 é gravado; o
 *   valor aparece uma única vez, na criação.
 *
 * Estado em `/app/data/.api-keys.json` (mesmo padrão do token-store). Sem
 * imports do app de propósito: o Node lê este arquivo direto nos testes.
 */

const DATA_DIR = process.env.NODE_ENV === "production" ? "/app/data" : process.cwd();
const KEYS_FILE = process.env.API_KEYS_FILE ?? path.join(DATA_DIR, ".api-keys.json");

/** Intervalo mínimo entre gravações do "último uso" de uma mesma chave. */
const USO_INTERVALO_MS = 60_000;

export type Permissao = "leitura" | "escrita";
export type OrigemChave = "env" | "painel";

export const ID_ENV_LEITURA = "env-leitura";
export const ID_ENV_ESCRITA = "env-escrita";

/** Ajustes que valem pra qualquer chave. `agendas: null` = todas. */
interface Ajustes {
  nome: string;
  agendas: string[] | null;
  ativa: boolean;
  ultimoUso?: string;
}

interface ChaveGerada extends Ajustes {
  id: string;
  permissao: Permissao;
  hash: string;
  final: string;
  criadaEm: string;
}

interface Arquivo {
  chaves: ChaveGerada[];
  /** Ajustes das chaves de ambiente, por id (`env-leitura`/`env-escrita`). */
  env: Record<string, Partial<Ajustes>>;
}

/** Quem está chamando — o que o resto do app precisa saber. */
export interface Principal {
  id: string;
  nome: string;
  permissao: Permissao;
  origem: OrigemChave;
  /** Ids das agendas liberadas. `null` = todas. */
  agendas: string[] | null;
}

/** Chave como o painel enxerga: nunca inclui o valor nem o hash. */
export interface ChavePublica {
  id: string;
  nome: string;
  permissao: Permissao;
  origem: OrigemChave;
  /** Últimos 4 caracteres, só pra reconhecer a chave. */
  final: string;
  agendas: string[] | null;
  ativa: boolean;
  criadaEm?: string;
  ultimoUso?: string;
}

// ───────────────────────────── Arquivo ─────────────────────────────

let cache: { mtimeMs: number; dados: Arquivo } | null = null;

function ler(): Arquivo {
  try {
    const { mtimeMs } = fs.statSync(KEYS_FILE);
    if (cache && cache.mtimeMs === mtimeMs) return cache.dados;
    const bruto = JSON.parse(fs.readFileSync(KEYS_FILE, "utf-8"));
    const dados: Arquivo = {
      chaves: Array.isArray(bruto?.chaves) ? bruto.chaves : [],
      env: bruto?.env && typeof bruto.env === "object" ? bruto.env : {},
    };
    cache = { mtimeMs, dados };
    return dados;
  } catch {
    return { chaves: [], env: {} };
  }
}

function gravar(dados: Arquivo): void {
  fs.mkdirSync(path.dirname(KEYS_FILE), { recursive: true });
  // Grava num temporário e renomeia: leitura concorrente nunca vê arquivo pela metade.
  const tmp = `${KEYS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(dados, null, 2), { encoding: "utf-8", mode: 0o600 });
  fs.renameSync(tmp, KEYS_FILE);
  cache = null;
}

// ───────────────────────────── Chaves de ambiente ─────────────────────────────

interface ChaveEnv {
  id: string;
  permissao: Permissao;
  valor: string;
  nomePadrao: string;
}

function chavesEnv(): ChaveEnv[] {
  const lista: ChaveEnv[] = [];
  const leitura = process.env.FLOW_API_TOKEN?.trim();
  const escrita = process.env.FLOW_API_WRITE_TOKEN?.trim();
  if (leitura) {
    lista.push({
      id: ID_ENV_LEITURA,
      permissao: "leitura",
      valor: leitura,
      nomePadrao: "Chave de leitura (FLOW_API_TOKEN)",
    });
  }
  if (escrita) {
    lista.push({
      id: ID_ENV_ESCRITA,
      permissao: "escrita",
      valor: escrita,
      nomePadrao: "Chave de escrita (FLOW_API_WRITE_TOKEN)",
    });
  }
  return lista;
}

// ───────────────────────────── Hash e comparação ─────────────────────────────

export function hashDaChave(valor: string): string {
  return crypto.createHash("sha256").update(valor, "utf8").digest("hex");
}

function iguais(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function final4(valor: string): string {
  return valor.slice(-4);
}

// ───────────────────────────── Autenticação ─────────────────────────────

export type ResultadoAuth =
  | { ok: true; principal: Principal }
  | { ok: false; motivo: "invalida" | "pausada" };

/** Confere o valor apresentado contra todas as chaves (ambiente e painel). */
export function autenticarChave(valor: string): ResultadoAuth {
  if (!valor) return { ok: false, motivo: "invalida" };
  const hash = hashDaChave(valor);
  const arquivo = ler();

  for (const env of chavesEnv()) {
    if (!iguais(hash, hashDaChave(env.valor))) continue;
    const ajustes = arquivo.env[env.id] ?? {};
    if (ajustes.ativa === false) return { ok: false, motivo: "pausada" };
    return {
      ok: true,
      principal: {
        id: env.id,
        nome: ajustes.nome?.trim() || env.nomePadrao,
        permissao: env.permissao,
        origem: "env",
        agendas: normalizarAgendas(ajustes.agendas),
      },
    };
  }

  for (const chave of arquivo.chaves) {
    if (!iguais(hash, chave.hash)) continue;
    if (chave.ativa === false) return { ok: false, motivo: "pausada" };
    return {
      ok: true,
      principal: {
        id: chave.id,
        nome: chave.nome,
        permissao: chave.permissao,
        origem: "painel",
        agendas: normalizarAgendas(chave.agendas),
      },
    };
  }

  return { ok: false, motivo: "invalida" };
}

/** Existe alguma chave (de qualquer origem) com essa permissão? */
export function existeChave(permissao?: Permissao): boolean {
  const env = chavesEnv().some((c) => !permissao || c.permissao === permissao);
  if (env) return true;
  return ler().chaves.some((c) => !permissao || c.permissao === permissao);
}

function normalizarAgendas(agendas: unknown): string[] | null {
  if (!Array.isArray(agendas)) return null;
  return agendas.filter((a): a is string => typeof a === "string" && a.length > 0);
}

/**
 * Anota o último uso. Grava no máximo uma vez por minuto por chave — a API é
 * chamada o tempo todo e não vale reescrever o arquivo a cada requisição.
 */
const ultimaGravacao = new Map<string, number>();

export function registrarUso(id: string): void {
  const agora = Date.now();
  if (agora - (ultimaGravacao.get(id) ?? 0) < USO_INTERVALO_MS) return;
  ultimaGravacao.set(id, agora);
  try {
    const arquivo = ler();
    const iso = new Date(agora).toISOString();
    if (id.startsWith("env-")) {
      arquivo.env[id] = { ...arquivo.env[id], ultimoUso: iso };
    } else {
      const chave = arquivo.chaves.find((c) => c.id === id);
      if (!chave) return;
      chave.ultimoUso = iso;
    }
    gravar(arquivo);
  } catch (err) {
    console.error("[API KEYS] não foi possível registrar o uso:", err);
  }
}

// ───────────────────────────── Painel ─────────────────────────────

/** Todas as chaves — as de ambiente primeiro, já vinculadas. */
export function listarChaves(): ChavePublica[] {
  const arquivo = ler();
  const doAmbiente: ChavePublica[] = chavesEnv().map((env) => {
    const ajustes = arquivo.env[env.id] ?? {};
    return {
      id: env.id,
      nome: ajustes.nome?.trim() || env.nomePadrao,
      permissao: env.permissao,
      origem: "env",
      final: final4(env.valor),
      agendas: normalizarAgendas(ajustes.agendas),
      ativa: ajustes.ativa !== false,
      ultimoUso: ajustes.ultimoUso,
    };
  });
  const doPainel: ChavePublica[] = arquivo.chaves.map((c) => ({
    id: c.id,
    nome: c.nome,
    permissao: c.permissao,
    origem: "painel",
    final: c.final,
    agendas: normalizarAgendas(c.agendas),
    ativa: c.ativa !== false,
    criadaEm: c.criadaEm,
    ultimoUso: c.ultimoUso,
  }));
  return [...doAmbiente, ...doPainel];
}

export class ChaveErro extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function validarNome(nome: unknown): string {
  const limpo = typeof nome === "string" ? nome.trim() : "";
  if (!limpo) throw new ChaveErro(400, "Dê um nome à chave");
  if (limpo.length > 60) throw new ChaveErro(400, "Nome com no máximo 60 caracteres");
  return limpo;
}

function validarAgendas(agendas: unknown): string[] | null {
  if (agendas === null || agendas === undefined) return null;
  if (!Array.isArray(agendas) || agendas.some((a) => typeof a !== "string" || !a)) {
    throw new ChaveErro(400, "`agendas` deve ser uma lista de ids ou null (todas)");
  }
  if (agendas.length === 0) {
    throw new ChaveErro(400, "Escolha ao menos uma agenda — ou libere todas");
  }
  return Array.from(new Set(agendas as string[]));
}

function validarPermissao(permissao: unknown): Permissao {
  if (permissao === "leitura" || permissao === "escrita") return permissao;
  throw new ChaveErro(400, "`permissao` deve ser \"leitura\" ou \"escrita\"");
}

function novoValor(): string {
  return `flw_${crypto.randomBytes(24).toString("base64url")}`;
}

/** Gera uma chave. O valor devolvido aparece só desta vez. */
export function criarChave(entrada: {
  nome: unknown;
  permissao: unknown;
  agendas?: unknown;
}): { chave: ChavePublica; valor: string } {
  const nome = validarNome(entrada.nome);
  const permissao = validarPermissao(entrada.permissao);
  const agendas = validarAgendas(entrada.agendas);

  const valor = novoValor();
  const gerada: ChaveGerada = {
    id: `chv_${crypto.randomBytes(6).toString("hex")}`,
    nome,
    permissao,
    agendas,
    ativa: true,
    hash: hashDaChave(valor),
    final: final4(valor),
    criadaEm: new Date().toISOString(),
  };

  const arquivo = ler();
  gravar({ ...arquivo, chaves: [...arquivo.chaves, gerada] });
  const publica = listarChaves().find((c) => c.id === gerada.id)!;
  return { chave: publica, valor };
}

/** Ajusta nome, agendas ou pausa. Vale pras duas origens. */
export function atualizarChave(
  id: string,
  mudancas: { nome?: unknown; agendas?: unknown; ativa?: unknown }
): ChavePublica {
  const arquivo = ler();
  const ehEnv = id === ID_ENV_LEITURA || id === ID_ENV_ESCRITA;

  const patch: Partial<Ajustes> = {};
  if (mudancas.nome !== undefined) patch.nome = validarNome(mudancas.nome);
  if (mudancas.agendas !== undefined) patch.agendas = validarAgendas(mudancas.agendas);
  if (mudancas.ativa !== undefined) {
    if (typeof mudancas.ativa !== "boolean") throw new ChaveErro(400, "`ativa` deve ser booleano");
    patch.ativa = mudancas.ativa;
  }

  if (ehEnv) {
    if (!chavesEnv().some((c) => c.id === id)) throw new ChaveErro(404, "Chave não encontrada");
    gravar({ ...arquivo, env: { ...arquivo.env, [id]: { ...arquivo.env[id], ...patch } } });
  } else {
    const alvo = arquivo.chaves.find((c) => c.id === id);
    if (!alvo) throw new ChaveErro(404, "Chave não encontrada");
    gravar({
      ...arquivo,
      chaves: arquivo.chaves.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    });
  }

  return listarChaves().find((c) => c.id === id)!;
}

/** Troca o valor de uma chave do painel (o antigo para de funcionar). */
export function rotacionarChave(id: string): { chave: ChavePublica; valor: string } {
  if (id === ID_ENV_LEITURA || id === ID_ENV_ESCRITA) {
    throw new ChaveErro(
      400,
      "Chave de ambiente: o valor é trocado na variável do EasyPanel (FLOW_API_TOKEN / FLOW_API_WRITE_TOKEN)"
    );
  }
  const arquivo = ler();
  if (!arquivo.chaves.some((c) => c.id === id)) throw new ChaveErro(404, "Chave não encontrada");

  const valor = novoValor();
  gravar({
    ...arquivo,
    chaves: arquivo.chaves.map((c) =>
      c.id === id ? { ...c, hash: hashDaChave(valor), final: final4(valor), ultimoUso: undefined } : c
    ),
  });
  return { chave: listarChaves().find((c) => c.id === id)!, valor };
}

/** Apaga uma chave do painel de vez. As de ambiente só podem ser pausadas. */
export function excluirChave(id: string): void {
  if (id === ID_ENV_LEITURA || id === ID_ENV_ESCRITA) {
    throw new ChaveErro(
      400,
      "Chave de ambiente não se apaga pelo painel: pause aqui ou remova a variável no EasyPanel"
    );
  }
  const arquivo = ler();
  if (!arquivo.chaves.some((c) => c.id === id)) throw new ChaveErro(404, "Chave não encontrada");
  gravar({ ...arquivo, chaves: arquivo.chaves.filter((c) => c.id !== id) });
}
