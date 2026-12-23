import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type {
  AgendaSecretaria,
  CategoriaEvento,
  Escopo,
  EventoSecretaria,
  ParamsAcaoEtapa,
  ParamsAtualizarEvento,
  ParamsCriarEvento,
  ParamsDefinirEtapas,
  PlanoSecretaria,
  ParamsListarEmAberto,
  ParamsListarEventos,
  ParamsListarPorResponsavel,
  ParamsListarProximos,
  Pagina,
  PilarEvento,
  SecretariaBackend,
  ParamsExcluirEvento,
  ParamsResponderConvite,
  ConviteSecretaria,
  EstatisticasSecretaria,
  CobrancaSecretaria,
  ContatosSecretaria,
  RespostaConvite,
} from "./secretaria-backend";

/**
 * Ferramentas MCP da secretária do Flow.
 *
 * Fica fora de `src/components` e sem import de "@/..." de propósito: o mesmo
 * arquivo é usado pela rota HTTP do app (`/mcp`) e pelo servidor stdio que roda
 * no Claude Code/Desktop (`mcp/server.ts`), que roda o TypeScript direto pelo
 * Node (sem webpack, sem alias).
 *
 * O MCP nunca fala com o Google Calendar: ele lê a agenda por um *backend*,
 * que pode ser a API REST (servidor stdio, que roda fora do app) ou a lógica
 * da secretária dentro do próprio processo (rota `/mcp` do app).
 */

const BASE_URL = (process.env.FLOW_API_URL ?? "http://localhost:3000").replace(/\/$/, "");
const API_TOKEN = process.env.FLOW_API_TOKEN ?? "";
/** Token de escrita (Fase 4). Vazio = escrita desabilitada no servidor. */
const WRITE_TOKEN = process.env.FLOW_API_WRITE_TOKEN ?? "";

/** Tempo máximo de espera por uma chamada à API do Flow. */
const TIMEOUT_API_MS = 30_000;

export class FlowApiError extends Error {
  // Sem parameter property: o Node roda TS em modo strip-only, que não aceita essa sintaxe.
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(
  caminho: string,
  params: Record<string, string | number | undefined> = {},
  init?: { method?: "POST" | "PATCH" | "PUT" | "DELETE"; body?: unknown; token?: string }
): Promise<T> {
  if (!API_TOKEN) {
    throw new FlowApiError(
      500,
      "FLOW_API_TOKEN não definido. Configure a variável de ambiente antes de rodar o servidor MCP."
    );
  }

  const url = new URL(`${BASE_URL}${caminho}`);
  for (const [chave, valor] of Object.entries(params)) {
    if (valor !== undefined && valor !== "") url.searchParams.set(chave, String(valor));
  }

  // Sem timeout, uma consulta lenta ao Google segura a conexão até o cliente
  // desistir — e o erro chega como "fetch failed", sem dizer o que houve.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_API_MS);

  let res: Response;
  try {
    res = await fetch(url, {
      method: init?.method ?? "GET",
      headers: {
        Authorization: `Bearer ${init?.token || API_TOKEN}`,
        ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
    });
  } catch (e) {
    const mensagem =
      e instanceof Error && e.name === "AbortError"
        ? `A API do Flow demorou mais de ${TIMEOUT_API_MS / 1000}s para responder. Tente uma janela menor.`
        : `Não foi possível alcançar a API do Flow (${BASE_URL}): ${e instanceof Error ? e.message : String(e)}`;
    throw new FlowApiError(504, mensagem);
  } finally {
    clearTimeout(timer);
  }

  const texto = await res.text();
  let corpo: unknown = null;
  try {
    corpo = texto ? JSON.parse(texto) : null;
  } catch {
    throw new FlowApiError(
      res.status,
      `Resposta não-JSON da API (${res.status}): ${texto.slice(0, 200)}`
    );
  }

  if (!res.ok) {
    const erro = (corpo as { erro?: string } | null)?.erro ?? `HTTP ${res.status}`;
    throw new FlowApiError(res.status, erro);
  }
  return corpo as T;
}

function paginas<T>(dados: T[], paginacao: { total: number; limite: number; offset: number }): Pagina<T> {
  return { dados, paginacao };
}

/**
 * Backend que fala com a API REST do Flow.
 *
 * É o padrão porque o servidor stdio roda **fora** do app — ele só conhece a
 * API, e o token do Google nunca sai do servidor.
 */
export function criarBackendHttp(): SecretariaBackend {
  return {
    listarAgendas: async () => {
      const { agendas } = await request<{ agendas: AgendaSecretaria[] }>("/api/secretaria/agendas");
      return { agendas };
    },

    listarEventos: async (params: ParamsListarEventos) => {
      const pagina = await request<Pagina<EventoSecretaria>>("/api/secretaria/eventos", {
        busca: params.busca,
        de: params.de,
        ate: params.ate,
        agenda: params.agenda,
        status: params.status,
        limite: params.limite,
        offset: params.offset,
        incluir_feriados: params.incluirFeriados ? "true" : undefined,
      });
      return paginas(pagina.dados, pagina.paginacao);
    },

    listarProximos: async (params: ParamsListarProximos) => {
      const pagina = await request<Pagina<EventoSecretaria>>("/api/secretaria/eventos/proximos", {
        minutos: params.minutos,
        limite: params.limite,
        offset: params.offset,
        incluir_feriados: params.incluirFeriados ? "true" : undefined,
      });
      return paginas(pagina.dados, pagina.paginacao);
    },

    listarEmAberto: async (params: ParamsListarEmAberto) => {
      const pagina = await request<Pagina<EventoSecretaria>>("/api/secretaria/eventos/em-aberto", {
        dias_parado: params.diasParado,
        limite: params.limite,
        offset: params.offset,
        incluir_feriados: params.incluirFeriados ? "true" : undefined,
      });
      return paginas(pagina.dados, pagina.paginacao);
    },

    listarPorResponsavel: async (params: ParamsListarPorResponsavel) => {
      const pagina = await request<Pagina<EventoSecretaria>>(
        "/api/secretaria/eventos/por-responsavel",
        {
          pessoa: params.pessoa,
          limite: params.limite,
          offset: params.offset,
          incluir_feriados: params.incluirFeriados ? "true" : undefined,
        }
      );
      return paginas(pagina.dados, pagina.paginacao);
    },

    listarEventoPorId: async (params: { id: string }) =>
      request<{ evento: EventoSecretaria }>(`/api/secretaria/eventos/${encodeURIComponent(params.id)}`),

    criarEvento: async (params: ParamsCriarEvento) =>
      request<{ evento: EventoSecretaria }>(
        "/api/secretaria/eventos",
        {},
        { method: "POST", body: params, token: WRITE_TOKEN }
      ),

    atualizarEvento: async (params: ParamsAtualizarEvento) => {
      const { id, ...corpo } = params;
      return request<{ evento: EventoSecretaria }>(
        `/api/secretaria/eventos/${encodeURIComponent(id)}`,
        {},
        { method: "PATCH", body: corpo, token: WRITE_TOKEN }
      );
    },

    obterEtapas: async (params) =>
      request<PlanoSecretaria>(`/api/secretaria/eventos/${encodeURIComponent(params.id)}/etapas`),

    definirEtapas: async (params: ParamsDefinirEtapas) => {
      const { id, ...corpo } = params;
      return request<PlanoSecretaria>(
        `/api/secretaria/eventos/${encodeURIComponent(id)}/etapas`,
        {},
        { method: "PUT", body: corpo, token: WRITE_TOKEN }
      );
    },

    acaoEtapa: async (params: ParamsAcaoEtapa) => {
      const { id, ...corpo } = params;
      return request<PlanoSecretaria & { sugerirDividir: boolean }>(
        `/api/secretaria/eventos/${encodeURIComponent(id)}/etapas`,
        {},
        { method: "POST", body: corpo, token: WRITE_TOKEN }
      );
    },

    excluirEvento: async (params: ParamsExcluirEvento) =>
      request<{ apagado: true; id: string; titulo: string }>(
        `/api/secretaria/eventos/${encodeURIComponent(params.id)}`,
        { escopo: params.escopo },
        { method: "DELETE", token: WRITE_TOKEN }
      ),

    listarConvites: async () => request<{ convites: ConviteSecretaria[] }>("/api/secretaria/convites"),

    responderConvite: async (params: ParamsResponderConvite) => {
      const { id, ...corpo } = params;
      return request<{ evento: EventoSecretaria; resposta: RespostaConvite }>(
        `/api/secretaria/eventos/${encodeURIComponent(id)}/rsvp`,
        {},
        { method: "POST", body: corpo, token: WRITE_TOKEN }
      );
    },

    obterEstatisticas: async (params) =>
      request<EstatisticasSecretaria>("/api/secretaria/estatisticas", { ano: params.ano }),

    listarCobranca: async () => request<CobrancaSecretaria>("/api/secretaria/cobranca"),

    listarContatos: async () => request<ContatosSecretaria>("/api/secretaria/contatos"),
  };
}

/** Texto curto do plano de etapas. */
function formatarPlano(plano: PlanoSecretaria): string {
  if (!plano.etapas.length) return "Este evento ainda não tem etapas.";
  const icone = { pendente: "○", em_andamento: "◐", concluida: "✓", pulada: "↷" } as const;
  const linhas = [
    plano.progresso + (plano.meta ? ` · meta: ${plano.meta}` : "") + (plano.prazo ? ` · prazo: ${plano.prazo}` : ""),
    ...plano.etapas.map(
      (e) =>
        `${icone[e.status]} ${e.titulo}${e.previsto ? ` (${e.previsto})` : ""}` +
        (e.quem === "delegado" && e.responsavel ? ` — com ${e.responsavel}` : e.quem === "visao" ? " — Visão faz" : "") +
        `  [id: ${e.id}]`
    ),
  ];
  if (plano.ritmo?.atrasado) linhas.push(`⚠ Abaixo do ritmo: ${plano.ritmo.real} de ${plano.ritmo.esperado} etapas esperadas.`);
  linhas.push(plano.proximoPasso ? `Próximo passo: ${plano.proximoPasso.titulo}` : "Sem passos abertos.");
  return linhas.join("\n");
}

/** Texto curto de um evento, pro Claude ler sem parsear JSON. */
function formatarEvento(evento: EventoSecretaria): string {
  const quando = evento.dia_inteiro
    ? "dia inteiro"
    : `${evento.inicio.slice(11, 16)}–${evento.fim.slice(11, 16)}`;
  const partes = [`${quando}  ${evento.titulo}`];
  partes.push(`[${evento.agenda}]`);
  if (evento.status !== "aberto") partes.push(`(${evento.status})`);
  if (evento.responsavel) partes.push(`→ ${evento.responsavel}`);
  if (evento.dias_em_aberto > 0) partes.push(`(${evento.dias_em_aberto}d em aberto)`);
  if (evento.local) partes.push(`| ${evento.local}`);
  if (evento.link_virtual) partes.push(`| 🎥 ${evento.link_virtual}`);
  return partes.join(" ");
}

/** Evento + o que só o detalhe traz. */
function formatarDetalhe(evento: EventoSecretaria): string {
  const linhas = [formatarEvento(evento)];
  if (evento.descricao) linhas.push(`Descrição: ${evento.descricao}`);
  if (evento.recorrencia_resumo) linhas.push(`Repete: ${evento.recorrencia_resumo}`);
  if (evento.minha_resposta) linhas.push(`Minha resposta: ${evento.minha_resposta}`);
  if (evento.convidados_detalhe?.length) {
    linhas.push(
      "Convidados: " +
        evento.convidados_detalhe.map((c) => `${c.nome ? `${c.nome} <${c.email}>` : c.email} (${c.resposta})`).join(", ")
    );
  }
  if (evento.progresso_etapas) linhas.push(`Etapas: ${evento.progresso_etapas}`);
  if (evento.proximo_passo) linhas.push(`Próximo passo: ${evento.proximo_passo}`);
  return linhas.join("\n");
}

function formatarLista(eventos: EventoSecretaria[], total: number): string {
  if (eventos.length === 0) return "Nenhum evento encontrado.";
  const linhas = eventos.map((e) => `• ${formatarEvento(e)}`);
  if (total > eventos.length) {
    linhas.push(`(mostrando ${eventos.length} de ${total} — use limite/offset para o resto)`);
  }
  return linhas.join("\n");
}

/** Resposta padrão das ferramentas: texto formatado + JSON bruto. */
function resposta(dados: unknown, texto: string) {
  return {
    content: [
      { type: "text" as const, text: texto },
      { type: "text" as const, text: JSON.stringify(dados, null, 2) },
    ],
  };
}

function erro(e: unknown) {
  // Erros com `status` (FlowApiError, HttpError) carregam o código da API.
  const status =
    typeof e === "object" && e !== null && "status" in e
      ? Number((e as { status: unknown }).status)
      : undefined;
  const mensagem =
    status !== undefined && Number.isFinite(status)
      ? `Erro da API do Flow (${status}): ${e instanceof Error ? e.message : String(e)}`
      : `Erro ao consultar a API do Flow: ${e instanceof Error ? e.message : String(e)}`;
  return { content: [{ type: "text" as const, text: mensagem }], isError: true };
}

/**
 * Cria o servidor MCP com todas as ferramentas da secretária.
 *
 * `backend` é onde os dados vêm. Sem ele, usa a API REST (servidor stdio).
 * `podeEscrever` liga as ferramentas de escrita — só é true quando o cliente
 * apresentou o token de escrita.
 */
export function criarServidorSecretaria(
  backend?: SecretariaBackend,
  opcoes?: { podeEscrever?: boolean }
): McpServer {
  const dados = backend ?? criarBackendHttp();
  const podeEscrever = opcoes?.podeEscrever ?? false;

  const semPermissao = {
    content: [
      {
        type: "text" as const,
        text:
          "Este conector está com o token de LEITURA: só consulta a agenda. " +
          "Para criar, editar, concluir, apagar ou responder convites no Flow, o conector precisa do " +
          "token de escrita (FLOW_API_WRITE_TOKEN).",
      },
    ],
    isError: true,
  };

  const server = new McpServer({
    name: "flow-secretaria",
    version: "1.0.0",
  });

  server.registerTool(
    "listar_eventos",
    {
      title: "Listar eventos da agenda",
      description:
        "Lista eventos do Flow (calendário do Felipe) por período, agenda e status. Use para perguntas como " +
        '"o que tenho hoje", "o que tem na agenda da Infotec/CF/DevPoint essa semana", "quais reuniões tenho ' +
        'amanhã". Use `busca` para achar um evento pelo texto ("cadê a reunião do dossiê"): sem acento nem ' +
        "maiúscula, todas as palavras precisam aparecer no título, descrição, local, agenda ou responsável. " +
        "Sem `de`/`ate`, cobre de 7 dias atrás a 60 dias à frente (com `busca`, 180 dias pra cada lado). " +
        "Feriados são omitidos por padrão.",
      inputSchema: {
        busca: z.string().optional().describe("Texto a procurar (ex.: \"dossie contabil\")."),
        de: z.string().optional().describe("Data inicial (YYYY-MM-DD)."),
        ate: z.string().optional().describe("Data final (YYYY-MM-DD)."),
        agenda: z.string().optional().describe("Nome ou id da agenda (ex.: \"DevPoint\", \"TI CF Contabilidade\")."),
        status: z
          .enum(["aberto", "concluido", "cancelado", "recusado"])
          .optional()
          .describe('Filtra por status. "aberto" = ainda não concluído.'),
        limite: z.number().int().min(1).max(500).optional().describe("Máximo de itens (padrão 100)."),
        offset: z.number().int().min(0).optional().describe("Ponto de partida da paginação."),
      },
    },
    async ({ busca, de, ate, agenda, status, limite, offset }) => {
      try {
        const pagina = await dados.listarEventos({ busca, de, ate, agenda, status, limite, offset });
        return resposta(pagina, formatarLista(pagina.dados, pagina.paginacao.total));
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "eventos_proximos",
    {
      title: "Eventos que começam em breve",
      description:
        "Retorna os eventos que começam dentro da próxima janela, em ordem cronológica. Use para \"o que vem " +
        'a seguir", "tenho reunião agora", "qual é a próxima compromisso". Não devolve eventos já concluídos, ' +
        "cancelados ou recusados.",
      inputSchema: {
        minutos: z
          .number()
          .int()
          .min(1)
          .max(10080)
          .optional()
          .describe("Janela em minutos a partir de agora (padrão 120)."),
      },
    },
    async ({ minutos }) => {
      try {
        const pagina = await dados.listarProximos({ minutos: minutos ?? 120 });
        return resposta(pagina, formatarLista(pagina.dados, pagina.paginacao.total));
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "eventos_em_aberto",
    {
      title: "Pendências (eventos em aberto)",
      description:
        'Retorna o que está em aberto: eventos vencidos (o horário já passou) ou parados há X dias. Use para ' +
        '"o que está em aberto", "o que está atrasado", "o que ficou pendente". É a fonte para cobrar a equipe — ' +
        "eventos com campo `responsavel` foram delegadas a alguém. Ordenado pelo mais antigo primeiro.",
      inputSchema: {
        dias_parado: z
          .number()
          .int()
          .min(0)
          .max(365)
          .optional()
          .describe("Há quantos dias a pendência está parada (padrão 7). 0 = só vencidos."),
      },
    },
    async ({ dias_parado }) => {
      try {
        const pagina = await dados.listarEmAberto({ diasParado: dias_parado ?? 7 });
        return resposta(pagina, formatarLista(pagina.dados, pagina.paginacao.total));
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "eventos_por_responsavel",
    {
      title: "Eventos por responsável (delegação)",
      description:
        'Retorna os eventos delegado a uma pessoa. Use para "o que o André tem", "quais tarefas são do ' +
        'Gabriel", "o que está com a Yasmim". Aceita nome parcial, sem acento e sem diferenciar maiúsculas de ' +
        'minúsculas, ou o e-mail. Se a pessoa não existir, devolve lista vazia — tente `listar_agendas` ou um nome ' +
        "parcial.",
      inputSchema: {
        pessoa: z.string().min(1).describe("Nome (parcial) ou e-mail do responsável."),
      },
    },
    async ({ pessoa }) => {
      try {
        const pagina = await dados.listarPorResponsavel({ pessoa });
        return resposta(pagina, formatarLista(pagina.dados, pagina.paginacao.total));
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "listar_agendas",
    {
      title: "Listar agendas",
      description:
        "Lista as agendas (calendários) disponíveis: TI CF Contabilidade, Soluções Inteligentes, Felipe Oliveira, " +
        "DevPoint, YFLume. Use quando o usuário citar uma agenda pelo nome e você precisar do id exato, ou para " +
        "descobrir quais agendas existem.",
      inputSchema: {},
    },
    async () => {
      try {
        const { agendas } = await dados.listarAgendas();
        const texto = agendas.length
          ? agendas.map((a) => `• ${a.nome} — id: ${a.id}`).join("\n")
          : "Nenhuma agenda encontrada.";
        return resposta({ agendas }, texto);
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "detalhe_evento",
    {
      title: "Detalhe de um evento",
      description:
        "Traz um evento específico pelo id, com descrição completa, responsável, convidados (e-mail + resposta), " +
        "minha resposta ao convite, a regra de repetição (`regra_recorrencia` + resumo) e o próximo passo das etapas. " +
        "Consulte antes de mudar convidados ou a repetição de um evento.",
      inputSchema: {
        id: z.string().min(1).describe("Id do evento (campo `id` da listagem)."),
      },
    },
    async ({ id }) => {
      try {
        const { evento } = await dados.listarEventoPorId({ id });
        return resposta({ evento }, formatarDetalhe(evento));
      } catch (e) {
        return erro(e);
      }
    }
  );

  // ───────────────────────── Escrita (Fase 4) ─────────────────────────
  const recorrenciaSchema = z
    .object({
      frequencia: z.enum(["diaria", "semanal", "mensal", "anual"]).optional().describe("Com que frequência repete."),
      intervalo: z.number().int().min(1).optional().describe("A cada N períodos (2 + semanal = quinzenal). Padrão: 1."),
      dias_semana: z
        .array(z.enum(["dom", "seg", "ter", "qua", "qui", "sex", "sab"]))
        .optional()
        .describe("Dias da semana (só com frequência semanal). Ex.: [\"seg\",\"qua\"]."),
      ate: z.string().optional().describe("Última data (YYYY-MM-DD), inclusiva. Exclusivo com `vezes`."),
      vezes: z.number().int().min(1).optional().describe("Total de ocorrências. Exclusivo com `ate`."),
      rrule: z
        .string()
        .optional()
        .describe("RRULE crua para padrões que os campos não cobrem (ex.: \"FREQ=MONTHLY;BYDAY=2TU\" = 2ª terça do mês). Se vier, ignora os outros campos."),
    })
    .describe("Repetição do evento. Sem `ate` nem `vezes`, repete sem fim.");

  type RecorrenciaArgs = z.infer<typeof recorrenciaSchema>;

  const etapaSchema = z.object({
    id: z.string().optional().describe("Id da etapa existente (mantém o histórico). Omita em etapa nova."),
    titulo: z.string().min(1).describe("Passo concreto, começando com verbo."),
    status: z.enum(["pendente", "em_andamento", "concluida", "pulada"]).optional(),
    quem: z.enum(["usuario", "delegado", "visao"]).optional(),
    responsavel: z.string().optional().describe("Nome de quem tem a etapa (quem = delegado)."),
    previsto: z.string().optional().describe("Data prevista (YYYY-MM-DD)."),
    minutos: z.number().int().positive().optional().describe("Esforço estimado."),
    adiamentos: z.number().int().min(0).optional(),
  });

  const confirmarSchema = z.boolean().optional().describe("Gravar de verdade. Só true depois do usuário autorizar.");
  const previa = (linhas: (string | false | undefined)[]) => ({
    content: [{ type: "text" as const, text: [...linhas.filter(Boolean), "", "Confirme para eu gravar."].join("\n") }],
  });
  const paraRecorrencia = (r: RecorrenciaArgs | undefined) =>
    r && {
      frequencia: r.frequencia,
      intervalo: r.intervalo,
      diasSemana: r.dias_semana,
      ate: r.ate,
      vezes: r.vezes,
      rrule: r.rrule,
    };
  const descreverRecorrencia = (r: RecorrenciaArgs | undefined): string => {
    if (!r) return "";
    if (r.rrule) return r.rrule;
    return [
      r.frequencia,
      r.intervalo && r.intervalo > 1 ? `a cada ${r.intervalo}` : "",
      r.dias_semana?.length ? `(${r.dias_semana.join(", ")})` : "",
      r.ate ? `até ${r.ate}` : "",
      r.vezes ? `${r.vezes} vezes` : "",
    ]
      .filter(Boolean)
      .join(" ");
  };
  // Toda ferramenta de escrita exige `confirmar: true`. Sem isso, ela devolve
  // só a prévia do que vai acontecer — o Claude mostra ao usuário, o usuário
  // responde "pode criar", e aí a chamada é repetida com confirmar: true.

  server.registerTool(
    "criar_evento",
    {
      title: "Criar evento no Flow",
      description:
        "Cria um evento na agenda do Flow. IMPORTANTE: chame em duas etapas — primeiro " +
        "SEM `confirmar`, para mostrar ao usuário o que será criado, e só depois que o " +
        "usuário autorizar, chame de novo com `confirmar: true`. Nunca grave sem ter " +
        "pedido confirmação. " +
        "Sobre as marcações: `responsavel` é quem fica com a entrega desta tarefa; " +
        "`delegavel` é a tag D (tarefa que pode virar delegação permanente, aparece na " +
        "Revisão Semanal) — são coisas diferentes. `categoria` (O/E) e `delegavel` (D) são " +
        "mutuamente exclusivos: use um ou outro, nunca os dois. " +
        "Duração: `hora_fim` OU `duracao_minutos` (sem nenhum, 1h). " +
        "Repetição: `recorrencia` (ex.: toda segunda até 31/03 = {frequencia:\"semanal\", dias_semana:[\"seg\"], ate:\"2027-03-31\"}).",
      inputSchema: {
        titulo: z.string().min(1).describe("Título do evento."),
        data: z.string().describe("Data do evento (YYYY-MM-DD)."),
        hora_inicio: z.string().optional().describe("Hora de início (HH:MM). Sem ela: dia inteiro."),
        hora_fim: z.string().optional().describe("Hora de término (HH:MM). Padrão: 1h depois do início."),
        duracao_minutos: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Duração em minutos, contada da hora de início (ex.: 90). Use no lugar de `hora_fim`."),
        recorrencia: recorrenciaSchema.optional(),
        etapas: z
          .object({
            meta: z.string().optional().describe("Resultado esperado."),
            prazo: z.string().optional().describe("Data de conclusão (YYYY-MM-DD)."),
            etapas: z.array(etapaSchema).describe("Passos em ordem (verbo de ação, ~15 min cada)."),
          })
          .optional()
          .describe("Cronograma em etapas já na criação (mesmas regras do `definir_etapas`)."),
        agenda: z.string().optional().describe("Nome ou id da agenda (ex.: \"DevPoint\"). Padrão: principal."),
        descricao: z.string().optional().describe("Descrição do evento."),
        local: z.string().optional().describe("Local físico do evento (endereço, sala, prédio)."),
        lembrete_minutos: z.number().int().optional().describe("Aviso antes do início. 0 = sem lembrete."),
        pilar: z
          .enum(["trabalho", "saude", "familia", "espiritualidade"])
          .optional()
          .describe("Pilar do evento."),
        categoria: z.enum(["operacional", "estrategico"]).optional().describe("Categoria O/E. Exclusivo com `delegavel`."),
        delegavel: z
          .boolean()
          .optional()
          .describe("Tag D: marca a tarefa como delegável (candidata a delegação permanente, aparece na Revisão Semanal). Exclusivo com `categoria` — envie um ou outro."),
        importante: z.boolean().optional().describe("Destaca o evento com estrela. Independe das tags."),
        responsavel: z.string().optional().describe("Nome de quem fica responsável pela entrega."),
        convidados: z.array(z.string()).optional().describe("E-mails dos convidados."),
        confirmar: z.boolean().optional().describe("Gravar de verdade. Só true depois do usuário autorizar."),
      },
    },
    async (args) => {
      if (!podeEscrever) return semPermissao;

      const quando = args.hora_inicio
        ? `${args.data} ${args.hora_inicio}${
            args.hora_fim ? `–${args.hora_fim}` : args.duracao_minutos ? ` (${args.duracao_minutos} min)` : ""
          }`
        : `${args.data} (dia inteiro)`;

      if (!args.confirmar) {
        const linhas = [
          "Vou criar no Flow:",
          `• ${args.titulo}`,
          `• Quando: ${quando}`,
          args.recorrencia ? `• Repete: ${descreverRecorrencia(args.recorrencia)}` : "",
          args.convidados?.length ? `• Convidados: ${args.convidados.join(", ")}` : "",
          ...(args.etapas
            ? [
                `• Etapas (${args.etapas.etapas.length})${args.etapas.meta ? ` — meta: ${args.etapas.meta}` : ""}${args.etapas.prazo ? ` — prazo: ${args.etapas.prazo}` : ""}`,
                ...args.etapas.etapas.map((e, i) => `   ${i + 1}. ${e.titulo}${e.previsto ? ` (${e.previsto})` : ""}`),
              ]
            : []),
          args.agenda ? `• Agenda: ${args.agenda}` : "",
          args.descricao ? `• Descrição: ${args.descricao}` : "",
          args.local ? `• Local: ${args.local}` : "",
          args.responsavel ? `• Responsável: ${args.responsavel}` : "",
          args.categoria ? `• Categoria: ${args.categoria}` : "",
          args.delegavel ? "• Delegável (tag D)" : "",
          args.importante ? "• Importante (estrela)" : "",
          "",
          "Confirme para eu gravar.",
        ].filter(Boolean);
        return { content: [{ type: "text" as const, text: linhas.join("\n") }] };
      }

      try {
        const { evento } = await dados.criarEvento({
          titulo: args.titulo,
          data: args.data,
          horaInicio: args.hora_inicio,
          horaFim: args.hora_fim,
          duracaoMinutos: args.duracao_minutos,
          agenda: args.agenda,
          descricao: args.descricao,
          local: args.local,
          lembreteMinutos: args.lembrete_minutos,
          pilar: args.pilar as PilarEvento | undefined,
          categoria: args.categoria as CategoriaEvento | undefined,
          delegavel: args.delegavel,
          importante: args.importante,
          responsavel: args.responsavel,
          convidados: args.convidados,
          recorrencia: paraRecorrencia(args.recorrencia),
          etapas: args.etapas,
        });
        return resposta({ evento }, `Criado ✓ ${formatarEvento(evento)}`);
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "atualizar_evento",
    {
      title: "Atualizar evento no Flow",
      description:
        "Altera um evento existente (título, data, hora, descrição, local, lembrete, pilar, " +
        "categoria, tag delegável, destaque, responsável) ou o move para outra agenda " +
        "(`agenda_destino`) ou marca como concluído. " +
        "Também converte o evento entre dia inteiro e horário fixo: use `dia_inteiro` " +
        "(true = dia inteiro, false = horário fixo com `hora_inicio`). " +
        "Duração: `duracao_minutos` muda o fim (mantém o início); sem ela, mudar a hora mantém a duração atual. " +
        "Repetição: `recorrencia` define/troca o padrão da SÉRIE INTEIRA (também transforma evento avulso em recorrente); " +
        "`remover_recorrencia: true` encerra a repetição a partir desta ocorrência. " +
        "Convidados: `adicionar_convidados`/`remover_convidados` (e-mails) mexem só nesses; `convidados` substitui a lista. " +
        "`acao: \"reabrir\"` desfaz a conclusão. " +
        "Agenda só convidada (o organizador é outra pessoa): repetição, \"seguintes\" e convidados dão erro 409, " +
        "porque o Google ignoraria — explique isso ao usuário. " +
        "IMPORTANTE: chame em duas etapas — primeiro SEM `confirmar` para mostrar ao " +
        "usuário o que vai mudar, e só depois que o usuário autorizar, chame de novo " +
        "com `confirmar: true`. " +
        "Sobre as marcações: `responsavel` é quem fica com a entrega desta tarefa; " +
        "`delegavel` é a tag D (tarefa que pode virar delegação permanente, aparece na " +
        "Revisão Semanal) — são coisas diferentes. `categoria` (O/E) e `delegavel` (D) são " +
        "mutuamente exclusivos: use um ou outro, nunca os dois.",
      inputSchema: {
        id: z.string().min(1).describe("Id do evento (campo `id` da listagem)."),
        titulo: z.string().optional().describe("Novo título."),
        data: z.string().optional().describe("Nova data (YYYY-MM-DD)."),
        hora_inicio: z.string().optional().describe("Nova hora de início (HH:MM)."),
        hora_fim: z.string().optional().describe("Nova hora de término (HH:MM)."),
        dia_inteiro: z
          .boolean()
          .optional()
          .describe(
            "Converte o evento entre dia inteiro e horário fixo. " +
              "true = dia inteiro (a data vem de `data`; o fim é o dia seguinte). " +
              "false = horário fixo (a hora vem de `hora_inicio`). " +
              "Exclusivo com `hora_inicio`/`hora_fim`."
          ),
        duracao_minutos: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Nova duração em minutos, a partir do início. Exclusivo com `hora_fim` e `dia_inteiro: true`."),
        recorrencia: recorrenciaSchema.optional(),
        remover_recorrencia: z
          .boolean()
          .optional()
          .describe("true encerra a repetição: esta ocorrência vira a última da série. Exclusivo com `recorrencia`."),
        descricao: z.string().optional().describe("Nova descrição."),
        local: z.string().optional().describe("Novo local físico do evento (endereço, sala, prédio). String vazia limpa."),
        agenda_destino: z
          .string()
          .optional()
          .describe(
            "Move o evento para outra agenda (nome ou id, ex.: \"DevPoint\"). Sem `escopo`, move o evento inteiro."
          ),
        lembrete_minutos: z.number().int().optional().describe("Novo aviso. 0 = sem lembrete."),
        pilar: z
          .enum(["trabalho", "saude", "familia", "espiritualidade"])
          .optional()
          .describe("Novo pilar."),
        categoria: z.enum(["operacional", "estrategico"]).optional().describe("Nova categoria O/E. Exclusivo com `delegavel`."),
        delegavel: z
          .boolean()
          .optional()
          .describe("Tag D: marca (true) ou desmarca (false) a tarefa como delegável — candidata a delegação permanente, aparece na Revisão Semanal. Exclusivo com `categoria`."),
        importante: z.boolean().optional().describe("Marca (true) ou desmarca (false) o destaque com estrela. Independe das tags."),
        responsavel: z.string().optional().describe("Novo responsável. String vazia remove a delegação."),
        convidados: z.array(z.string()).optional().describe("Substitui a lista inteira de convidados (e-mails). [] remove todos."),
        adicionar_convidados: z.array(z.string()).optional().describe("E-mails a acrescentar, mantendo os atuais."),
        remover_convidados: z.array(z.string()).optional().describe("E-mails a tirar (veja os e-mails no `detalhe_evento`)."),
        acao: z
          .enum(["concluir", "reabrir"])
          .optional()
          .describe("\"concluir\" marca como concluído; \"reabrir\" desfaz a conclusão (restaura a cor)."),
        escopo: z
          .enum(["esta", "seguintes", "todas"])
          .optional()
          .describe("Alcance em recorrentes. Padrão: só esta ocorrência."),
        confirmar: z.boolean().optional().describe("Gravar de verdade. Só true depois do usuário autorizar."),
      },
    },
    async (args) => {
      if (!podeEscrever) return semPermissao;

      if (!args.confirmar) {
        const mudancas = Object.entries({
          titulo: args.titulo,
          data: args.data,
          hora_inicio: args.hora_inicio,
          hora_fim: args.hora_fim,
          dia_inteiro: args.dia_inteiro,
          duracao_minutos: args.duracao_minutos,
          recorrencia: args.recorrencia ? `${descreverRecorrencia(args.recorrencia)} (série inteira)` : undefined,
          remover_recorrencia: args.remover_recorrencia,
          descricao: args.descricao,
          local: args.local,
          agenda_destino: args.agenda_destino,
          lembrete_minutos: args.lembrete_minutos,
          pilar: args.pilar,
          categoria: args.categoria,
          delegavel: args.delegavel,
          importante: args.importante,
          responsavel: args.responsavel,
          convidados: args.convidados?.join(", "),
          adicionar_convidados: args.adicionar_convidados?.join(", "),
          remover_convidados: args.remover_convidados?.join(", "),
          acao: args.acao,
        })
          .filter(([, valor]) => valor !== undefined)
          .map(([chave, valor]) => `• ${chave}: ${valor}`);

        const linhas = [
          `Vou atualizar o evento ${args.id}:`,
          ...mudancas,
          "",
          "Confirme para eu gravar.",
        ];
        return { content: [{ type: "text" as const, text: linhas.join("\n") }] };
      }

      try {
        const { evento } = await dados.atualizarEvento({
          id: args.id,
          titulo: args.titulo,
          data: args.data,
          horaInicio: args.hora_inicio,
          horaFim: args.hora_fim,
          diaInteiro: args.dia_inteiro,
          duracaoMinutos: args.duracao_minutos,
          recorrencia: paraRecorrencia(args.recorrencia),
          removerRecorrencia: args.remover_recorrencia,
          descricao: args.descricao,
          local: args.local,
          agendaDestino: args.agenda_destino,
          lembreteMinutos: args.lembrete_minutos,
          pilar: args.pilar as PilarEvento | undefined,
          categoria: args.categoria as CategoriaEvento | undefined,
          delegavel: args.delegavel,
          importante: args.importante,
          responsavel: args.responsavel,
          convidados: args.convidados,
          adicionarConvidados: args.adicionar_convidados,
          removerConvidados: args.remover_convidados,
          acao: args.acao,
          escopo: args.escopo as Escopo | undefined,
        });
        return resposta({ evento }, `Atualizado ✓ ${formatarEvento(evento)}`);
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "apagar_evento",
    {
      title: "Apagar evento no Flow",
      description:
        "Apaga um evento. NÃO TEM VOLTA: chame primeiro SEM `confirmar`, mostre o evento ao usuário e só apague " +
        "com `confirmar: true` depois de um \"pode apagar\" explícito. Em série recorrente, `escopo`: \"esta\" " +
        "(padrão), \"seguintes\" ou \"todas\". Em agenda só convidada, \"seguintes\" tira a série inteira daquela agenda. " +
        "Para tarefa feita, prefira `atualizar_evento` com `acao: \"concluir\"` — apagar perde o histórico.",
      inputSchema: {
        id: z.string().min(1).describe("Id do evento."),
        escopo: z.enum(["esta", "seguintes", "todas"]).optional().describe("Alcance em recorrentes. Padrão: só esta."),
        confirmar: z.boolean().optional().describe("Apagar de verdade. Só true depois do usuário autorizar."),
      },
    },
    async (args) => {
      if (!podeEscrever) return semPermissao;
      if (!args.confirmar) {
        try {
          const { evento } = await dados.listarEventoPorId({ id: args.id });
          return {
            content: [
              {
                type: "text" as const,
                text: [
                  "Vou APAGAR do Flow (não tem volta):",
                  `• ${evento.dia} ${formatarEvento(evento)}`,
                  evento.recorrente ? `• Escopo: ${args.escopo ?? "esta"} (evento recorrente)` : "",
                  "",
                  "Confirme para eu apagar.",
                ]
                  .filter(Boolean)
                  .join("\n"),
              },
            ],
          };
        } catch (e) {
          return erro(e);
        }
      }
      try {
        const r = await dados.excluirEvento({ id: args.id, escopo: args.escopo as Escopo | undefined });
        return resposta(r, `Apagado ✓ ${r.titulo}`);
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "listar_convites",
    {
      title: "Convites em aberto",
      description:
        "Lista os convites que ainda esperam resposta (de ontem a 90 dias à frente), com quem convidou. " +
        "Para responder, use `responder_convite` com o `id` e o `agenda_id` daqui.",
      inputSchema: {},
    },
    async () => {
      try {
        const { convites } = await dados.listarConvites();
        const texto = convites.length
          ? convites
              .map(
                (c) =>
                  `• ${c.dia_inteiro ? c.inicio : `${c.inicio.slice(0, 10)} ${c.inicio.slice(11, 16)}`}  ${c.titulo} ` +
                  `[${c.agenda}]${c.organizador ? ` — de ${c.organizador}` : ""}  [id: ${c.id}]`
              )
              .join("\n")
          : "Nenhum convite em aberto.";
        return resposta({ convites }, texto);
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "responder_convite",
    {
      title: "Responder convite",
      description:
        "Aceita, marca talvez ou recusa um convite (RSVP no Google). Chame primeiro SEM `confirmar` e só grave " +
        "com `confirmar: true` depois do usuário autorizar. Passe o `agenda_id` que veio do `listar_convites` — " +
        "é a cópia que guarda a resposta. Em série, o padrão responde a série toda.",
      inputSchema: {
        id: z.string().min(1).describe("Id do evento (de `listar_convites`)."),
        resposta: z.enum(["aceito", "talvez", "recusado"]),
        agenda_id: z.string().optional().describe("Agenda da cópia (de `listar_convites`)."),
        escopo: z.enum(["esta", "todas"]).optional().describe("Série recorrente: todas (padrão) ou só esta ocorrência."),
        confirmar: confirmarSchema,
      },
    },
    async (args) => {
      if (!podeEscrever) return semPermissao;
      if (!args.confirmar) {
        return previa([
          `Vou responder "${args.resposta}" ao convite ${args.id}`,
          args.escopo === "esta" ? "• Só esta ocorrência" : "• Série inteira (se for recorrente)",
        ]);
      }
      try {
        const r = await dados.responderConvite({
          id: args.id,
          resposta: args.resposta as RespostaConvite,
          agendaId: args.agenda_id,
          escopo: args.escopo,
        });
        return resposta(r, `Respondido (${r.resposta}) ✓ ${formatarEvento(r.evento)}`);
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "estatisticas",
    {
      title: "Estatísticas (dashboard)",
      description:
        "Os números do dashboard do Flow: concluídos no ano e por mês, taxa, sequência de dias, melhor dia, tempo " +
        "médio até concluir, horas por pilar na semana (e há quantos dias um pilar está sem atividade) e as tarefas " +
        "operacionais que se repetem (candidatas a delegar ou automatizar). Use para \"como estou indo\", " +
        "\"equilíbrio dos pilares\", revisão semanal.",
      inputSchema: {
        ano: z.number().int().min(2020).max(2035).optional().describe("Ano (padrão: o atual)."),
      },
    },
    async ({ ano }) => {
      try {
        const e = await dados.obterEstatisticas({ ano });
        const linhas = [
          `${e.ano}: ${e.concluidos} de ${e.total} concluídos (${e.taxa}%) · sequência ${e.sequencia_atual} dia(s), melhor ${e.melhor_sequencia}`,
          e.media_dias_para_concluir !== null ? `Tempo médio até concluir: ${e.media_dias_para_concluir} dia(s)` : "",
          "Pilares na semana: " +
            e.pilares_semana
              .map((p) => `${p.pilar} ${p.horas}h (${p.pct}%)${p.dias_sem_atividade >= 3 ? ` ⚠ ${p.dias_sem_atividade}d parado` : ""}`)
              .join(" · "),
          e.operacional_repetitivo.length
            ? "Operacional repetitivo: " + e.operacional_repetitivo.slice(0, 5).map((r) => `${r.titulo} (${r.semanas} sem.)`).join(", ")
            : "",
        ].filter(Boolean);
        return resposta(e, linhas.join("\n"));
      } catch (err) {
        return erro(err);
      }
    }
  );

  server.registerTool(
    "cobranca",
    {
      title: "Painel de cobrança",
      description:
        "Todas as delegações em aberto agrupadas por pessoa, com as atrasadas primeiro (prazo = dia do evento). " +
        "Use para \"quem está devendo\", \"o que preciso cobrar\". Para uma pessoa só, `eventos_por_responsavel`.",
      inputSchema: {},
    },
    async () => {
      try {
        const c = await dados.listarCobranca();
        const texto = c.pessoas.length
          ? [
              `${c.total_atrasadas} atrasada(s) no total.`,
              ...c.pessoas.map(
                (p) =>
                  `\n${p.nome}: ${p.atrasadas} atrasada(s), ${p.vence_hoje} hoje, ${p.em_dia} em dia\n` +
                  p.itens
                    .map(
                      (i) =>
                        `  • ${i.evento.titulo} — ${i.situacao === "atrasada" ? `${i.dias_atraso}d de atraso` : i.situacao === "vence_hoje" ? "vence hoje" : `prazo ${i.prazo}`}  [id: ${i.evento.id}]`
                    )
                    .join("\n")
              ),
            ].join("\n")
          : "Nenhuma delegação em aberto.";
        return resposta(c, texto);
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "contatos",
    {
      title: "Responsáveis e convidados conhecidos",
      description:
        "Nomes já usados como responsável (use a grafia exata daqui ao preencher `responsavel` — nome diferente vira " +
        "outra pessoa na cobrança) e os convidados mais frequentes com e-mail (pra preencher `convidados`).",
      inputSchema: {},
    },
    async () => {
      try {
        const c = await dados.listarContatos();
        const linhas = [
          "Responsáveis: " + (c.responsaveis.map((r) => `${r.nome} (${r.usos}×)`).join(", ") || "nenhum"),
          "Convidados frequentes: " +
            (c.convidados_frequentes.map((f) => (f.nome ? `${f.nome} <${f.email}>` : f.email)).join(", ") || "nenhum"),
        ];
        return resposta(c, linhas.join("\n"));
      } catch (e) {
        return erro(e);
      }
    }
  );

  // ───────────────────────── Etapas do evento ─────────────────────────

  server.registerTool(
    "etapas_evento",
    {
      title: "Etapas de um evento",
      description:
        "Traz o cronograma em etapas de um evento: meta, prazo, cada etapa com status e data prevista, " +
        "progresso e o PRÓXIMO PASSO. No lembrete e na cobrança, mostre ao usuário só o `proximoPasso`, " +
        "nunca a lista inteira. Evento sem plano devolve `etapas` vazio.",
      inputSchema: {
        id: z.string().min(1).describe("Id do evento."),
      },
    },
    async ({ id }) => {
      try {
        const plano = await dados.obterEtapas({ id });
        return resposta({ plano }, formatarPlano(plano));
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "definir_etapas",
    {
      title: "Definir etapas de um evento",
      description:
        "Grava o cronograma de um evento (substitui o plano inteiro: mande a lista completa e ordenada). " +
        "Cada etapa é um passo físico e pequeno, com verbo de ação, cabendo em ~15 min. " +
        "`quem`: usuario | delegado (com `responsavel`) | visao. " +
        "Com `prazo`, distribua as `previsto` de trás pra frente e deixe folga antes dele. " +
        "Para mudar o status de uma etapa só, prefira `acao_etapa`. " +
        "IMPORTANTE: chame primeiro SEM `confirmar` para mostrar o plano ao usuário; só grave com `confirmar: true` depois que ele aprovar.",
      inputSchema: {
        id: z.string().min(1).describe("Id do evento."),
        meta: z.string().optional().describe("Resultado esperado — define quando o evento está concluído."),
        prazo: z.string().optional().describe("Data de conclusão (YYYY-MM-DD)."),
        etapas: z.array(etapaSchema).describe("Lista completa e ordenada das etapas."),
        confirmar: z.boolean().optional().describe("Gravar de verdade. Só true depois do usuário aprovar."),
      },
    },
    async (args) => {
      if (!podeEscrever) return semPermissao;
      if (!args.confirmar) {
        const linhas = [
          `Vou gravar ${args.etapas.length} etapa(s) no evento ${args.id}:`,
          ...(args.meta ? [`• meta: ${args.meta}`] : []),
          ...(args.prazo ? [`• prazo: ${args.prazo}`] : []),
          ...args.etapas.map((e, i) => `${i + 1}. ${e.titulo}${e.previsto ? ` (${e.previsto})` : ""}`),
          "",
          "Confirme para eu gravar.",
        ];
        return { content: [{ type: "text" as const, text: linhas.join("\n") }] };
      }
      try {
        const plano = await dados.definirEtapas({
          id: args.id,
          meta: args.meta,
          prazo: args.prazo,
          etapas: args.etapas,
        });
        return resposta({ plano }, `Gravado ✓\n${formatarPlano(plano)}`);
      } catch (e) {
        return erro(e);
      }
    }
  );

  server.registerTool(
    "acao_etapa",
    {
      title: "Concluir, pular ou adiar uma etapa",
      description:
        "Atualiza uma etapa: `concluir` (usuário respondeu \"feito\"), `pular`, `adiar` (opcionalmente com `nova_data`) " +
        "ou `iniciar`. Devolve o progresso e o próximo passo; se `sugerirDividir` vier true (2º adiamento), " +
        "proponha quebrar o passo em algo menor. Use depois que o usuário confirmar o que aconteceu.",
      inputSchema: {
        id: z.string().min(1).describe("Id do evento."),
        etapa_id: z.string().min(1).describe("Id da etapa (campo `id` em `etapas_evento`)."),
        acao: z.enum(["concluir", "pular", "adiar", "iniciar"]),
        nova_data: z.string().optional().describe("Só com `adiar`: nova data prevista (YYYY-MM-DD)."),
        confirmar: z.boolean().optional().describe("Gravar de verdade. Só true depois do usuário confirmar."),
      },
    },
    async (args) => {
      if (!podeEscrever) return semPermissao;
      if (!args.confirmar) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Vou marcar a etapa ${args.etapa_id} do evento ${args.id} como: ${args.acao}${args.nova_data ? ` (para ${args.nova_data})` : ""}.\n\nConfirme para eu gravar.`,
            },
          ],
        };
      }
      try {
        const r = await dados.acaoEtapa({
          id: args.id,
          etapaId: args.etapa_id,
          acao: args.acao,
          novaData: args.nova_data,
        });
        const aviso = r.sugerirDividir ? "\n⚠ Adiada 2 vezes: sugira dividir o passo em algo menor." : "";
        return resposta({ plano: r, sugerirDividir: r.sugerirDividir }, `Feito ✓\n${formatarPlano(r)}${aviso}`);
      } catch (e) {
        return erro(e);
      }
    }
  );

  return server;
}
