import { listarEmailDoUsuario, getEventFromAnyCalendar, getEventsInRange, listReadableCalendars, listWritableCalendars, createEvent, updateEvent, deleteEvent, definirConvidados, getEventRecurrenceRule, getFrequentAttendees, listarConvites as listarConvitesGoogle, updateEventRsvp, markEventIncomplete, ErroAgendaConvidada, markEventComplete, markEventImportant, markEventUnimportant, markEventDelegable, markEventUndelegable, setEventDelegate, setEventCategory, setEventPillar, moverEventoParaAgenda } from "@/lib/google-calendar";
import {
  DEFAULT_LIMIT,
  MAX_RANGE_DAYS,
  filterEvents,
  findByResponsavel,
  findOpenTasks,
  findUpcoming,
  isDateKeyParam,
  paginate,
  parseStatusParam,
  toSecretariaEvent,
} from "@/lib/secretaria";
import {
  diffDateKeysInDays,
  getDateKeyInTimeZone,
  getTaskGridDateKey,
  getTimePartsInTimeZone,
  getUtcRangeForDateKey,
  shiftDateKey,
  zonedDateTimeToUtc,
} from "@/lib/timezone";
import { HttpError } from "@/lib/secretaria-route";
import { aplicarAcao, lerPlano, normalizarPlano, progresso, proximoPasso, ritmo, salvarPlano } from "@/lib/etapas";
import type { PlanoEtapas } from "@/lib/etapas";
import { extractErrorStatus } from "@/lib/migration";
import { getValidAccessToken } from "@/lib/token-store";
import { normalizeText } from "@/lib/text";
import { formatGoogleRecurrence } from "@/lib/recurrence-format";
import { calcularEstatisticas } from "@/lib/stats";
import { groupDelegations } from "@/lib/delegation";
import { listDelegateContacts } from "@/lib/delegate-contacts";
import { selecionarConvitesPendentes } from "@/lib/novos-eventos";
import type { FlowTask } from "@/types/task";
import type {
  AgendaSecretaria,
  CategoriaEvento,
  Escopo,
  EventoSecretaria,
  ParamsAcaoEtapa,
  ParamsAtualizarEvento,
  ParamsExcluirEvento,
  ParamsResponderConvite,
  ConviteSecretaria,
  ConvidadoSecretaria,
  RespostaConvite,
  EstatisticasSecretaria,
  CobrancaSecretaria,
  ContatosSecretaria,
  ParamsCriarEvento,
  ParamsDefinirEtapas,
  PlanoSecretaria,
  RecorrenciaSimples,
  ParamsListarEmAberto,
  ParamsListarEventos,
  ParamsListarPorResponsavel,
  ParamsListarProximos,
  Pagina,
  PilarEvento,
  SecretariaBackend,
} from "@/lib/secretaria-backend";

/**
 * Lógica de consulta da secretária.
 *
 * Fica fora das rotas de propósito: as rotas HTTP e o MCP do app chamam as
 * mesmas funções, então a resposta é idêntica nos dois caminhos e não existe
 * uma segunda cópia da regra de negócio.
 */

export interface SecretariaCtx {
  accessToken: string;
  timeZone: string;
  /**
   * Ids das agendas que a chave enxerga (definido no painel de acesso).
   * `null`/ausente = todas.
   */
  agendasPermitidas?: string[] | null;
}

function agendaPermitida(ctx: SecretariaCtx, calendarId?: string): boolean {
  if (!ctx.agendasPermitidas) return true;
  return !!calendarId && ctx.agendasPermitidas.includes(calendarId);
}

/** Tira dos resultados o que a chave não tem direito de ver. */
function restringir(ctx: SecretariaCtx, tasks: FlowTask[]): FlowTask[] {
  const permitidas = ctx.agendasPermitidas;
  if (!permitidas) return tasks;
  return tasks.filter((t) => !!t.calendarId && permitidas.includes(t.calendarId));
}

/** Lista as agendas visíveis pelo token (inclui compartilhadas só-leitura). */
export async function listarAgendas(ctx: SecretariaCtx): Promise<{ agendas: AgendaSecretaria[] }> {
  const agendas = await listReadableCalendars(ctx.accessToken);
  return {
    agendas: agendas
      .filter((a) => agendaPermitida(ctx, a.id))
      .map((a) => ({
      id: a.id,
      nome: a.name,
      cor: a.bgColor ?? null,
    })),
  };
}

/**
 * Eventos por período, agenda e status.
 * Sem `de`/`ate`, cobre de 7 dias atrás a 60 dias à frente.
 */
export async function listarEventos(
  ctx: SecretariaCtx,
  params: ParamsListarEventos
): Promise<Pagina<EventoSecretaria>> {
  const { de, ate } = params;
  if (de && !isDateKeyParam(de)) throw new HttpError(400, "`de` deve ser YYYY-MM-DD");
  if (ate && !isDateKeyParam(ate)) throw new HttpError(400, "`ate` deve ser YYYY-MM-DD");

  const agenda = params.agenda?.trim() || undefined;
  const status = parseStatusParam(params.status ?? null) ?? undefined;

  // Com busca, a janela padrão é maior: quem procura "dossiê" não sabe a data.
  const busca = params.busca?.trim() ? normalizeText(params.busca) : "";
  const todayKey = getDateKeyInTimeZone(new Date(), ctx.timeZone);
  const fromKey = de ?? shiftDateKey(todayKey, busca ? -180 : -7);
  const toKey = ate ?? shiftDateKey(todayKey, busca ? 180 : 60);
  if (fromKey > toKey) throw new HttpError(400, "`de` não pode ser depois de `ate`");

  // Janela máxima: acima disso o Google vira a consulta em várias páginas
  // e a resposta demora demais.
  const dias = diffDateKeysInDays(fromKey, toKey);
  if (dias > MAX_RANGE_DAYS) {
    throw new HttpError(
      400,
      `Janela máxima de ${MAX_RANGE_DAYS} dias (pedido: ${dias}). Faça várias consultas.`
    );
  }

  const { startUtc } = getUtcRangeForDateKey(fromKey, ctx.timeZone);
  const endUtc = getUtcRangeForDateKey(toKey, ctx.timeZone).endUtc;

  const tasks = restringir(ctx, await getEventsInRange(ctx.accessToken, startUtc, endUtc, ctx.timeZone));
  const filtered = filterEvents(tasks, {
    agenda,
    de: fromKey,
    ate: toKey,
    status,
    incluirFeriados: params.incluirFeriados,
    timeZone: ctx.timeZone,
  });

  // Todas as palavras precisam aparecer (título, descrição, local, agenda,
  // responsável) — mesmo critério da busca da tela, sem acento/maiúscula.
  const palavras = busca.split(" ").filter(Boolean);
  const encontrados = palavras.length
    ? filtered.filter((t) => {
        const texto = normalizeText(
          [t.title, t.description ?? "", t.location ?? "", t.calendarName ?? "", t.delegateTo?.name ?? ""].join(" ")
        );
        return palavras.every((p) => texto.includes(p));
      })
    : filtered;

  const sorted = [...encontrados].sort(
    (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
  );
  const { dados, paginacao } = paginate(
    sorted.map((t) => toSecretariaEvent(t, ctx.timeZone)),
    params.limite ?? DEFAULT_LIMIT,
    params.offset ?? 0
  );

  return { dados, paginacao };
}

/** Eventos que começam dentro da janela informada. */
export async function listarProximos(
  ctx: SecretariaCtx,
  params: ParamsListarProximos
): Promise<Pagina<EventoSecretaria>> {
  const minutos = Math.min(params.minutos, 60 * 24 * 7);
  if (!Number.isFinite(minutos) || minutos <= 0) {
    throw new HttpError(400, "`minutos` deve ser um número positivo");
  }

  const now = new Date();
  // Busca desde 1h atrás pra não perder evento que começa na borda da janela.
  const searchStart = new Date(now.getTime() - 60 * 60_000);
  const searchEnd = new Date(now.getTime() + minutos * 60_000);

  const tasks = restringir(ctx, await getEventsInRange(ctx.accessToken, searchStart, searchEnd, ctx.timeZone));
  const upcoming = findUpcoming(
    tasks,
    now.getTime(),
    minutos,
    ctx.timeZone,
    params.incluirFeriados
  );

  const { dados, paginacao } = paginate(
    upcoming.map((t) => toSecretariaEvent(t, ctx.timeZone)),
    params.limite ?? DEFAULT_LIMIT,
    params.offset ?? 0
  );

  return { dados, paginacao };
}

/** Eventos em aberto: vencidos (início já passou) ou parados há X dias. */
export async function listarEmAberto(
  ctx: SecretariaCtx,
  params: ParamsListarEmAberto
): Promise<Pagina<EventoSecretaria>> {
  if (!Number.isFinite(params.diasParado) || params.diasParado < 0) {
    throw new HttpError(400, "`dias_parado` deve ser um número >= 0");
  }
  const diasParado = Math.floor(params.diasParado);

  // Janela ampla: atrasos antigos ainda importam para a cobrança.
  const todayKey = getDateKeyInTimeZone(new Date(), ctx.timeZone);
  const fromKey = shiftDateKey(todayKey, -180);
  const toKey = shiftDateKey(todayKey, 60);
  const { startUtc } = getUtcRangeForDateKey(fromKey, ctx.timeZone);
  const { endUtc } = getUtcRangeForDateKey(toKey, ctx.timeZone);

  const tasks = restringir(ctx, await getEventsInRange(ctx.accessToken, startUtc, endUtc, ctx.timeZone));
  const abertos = findOpenTasks(
    tasks,
    Date.now(),
    diasParado,
    ctx.timeZone,
    params.incluirFeriados
  );

  const { dados, paginacao } = paginate(
    abertos.map((t) => toSecretariaEvent(t, ctx.timeZone)),
    params.limite ?? DEFAULT_LIMIT,
    params.offset ?? 0
  );

  return { dados, paginacao };
}

/** Eventos delegados a uma pessoa (campo de delegação). */
export async function listarPorResponsavel(
  ctx: SecretariaCtx,
  params: ParamsListarPorResponsavel
): Promise<Pagina<EventoSecretaria>> {
  const pessoa = params.pessoa?.trim();
  if (!pessoa) throw new HttpError(400, "`pessoa` é obrigatório");

  const todayKey = getDateKeyInTimeZone(new Date(), ctx.timeZone);
  const { startUtc } = getUtcRangeForDateKey(shiftDateKey(todayKey, -180), ctx.timeZone);
  const { endUtc } = getUtcRangeForDateKey(shiftDateKey(todayKey, 60), ctx.timeZone);

  const tasks = restringir(ctx, await getEventsInRange(ctx.accessToken, startUtc, endUtc, ctx.timeZone));
  const encontrados = findByResponsavel(tasks, pessoa, params.incluirFeriados);

  const { dados, paginacao } = paginate(
    encontrados.map((t) => toSecretariaEvent(t, ctx.timeZone)),
    params.limite ?? DEFAULT_LIMIT,
    params.offset ?? 0
  );

  return { dados, paginacao };
}

/** Detalhe de um evento (procura em todas as agendas visíveis pelo token). */
export async function listarEventoPorId(
  ctx: SecretariaCtx,
  params: { id: string }
): Promise<{ evento: EventoSecretaria }> {
  const task = await getEventFromAnyCalendar(ctx.accessToken, params.id);
  // Fora das agendas da chave: 404, pra não revelar que o evento existe.
  if (!task || !agendaPermitida(ctx, task.calendarId)) {
    throw new HttpError(404, "Evento não encontrado");
  }
  const evento: EventoSecretaria = toSecretariaEvent(task, ctx.timeZone);

  evento.convidados_detalhe = (task.attendees ?? [])
    .filter((a) => a.email)
    .map((a): ConvidadoSecretaria => ({
      email: a.email!,
      nome: a.name?.trim() || undefined,
      resposta: paraResposta(a.responseStatus),
    }));
  if (task.selfResponseStatus) evento.minha_resposta = paraResposta(task.selfResponseStatus);

  if (task.isRecurring) {
    const regra = await getEventRecurrenceRule(ctx.accessToken, task.id, task.calendarId ?? "primary").catch(() => null);
    if (regra) {
      evento.regra_recorrencia = regra;
      const fmt = formatGoogleRecurrence(regra);
      evento.recorrencia_resumo = [fmt.summary, fmt.endHint].filter(Boolean).join(" · ") || undefined;
    }
  }

  const plano = lerPlano(task.id);
  if (plano?.etapas.length) {
    evento.proximo_passo = proximoPasso(plano)?.titulo ?? null;
    evento.progresso_etapas = progresso(plano).texto;
  }

  return { evento };
}

function paraResposta(status?: string): RespostaConvite | "pendente" {
  if (status === "accepted") return "aceito";
  if (status === "tentative") return "talvez";
  if (status === "declined") return "recusado";
  return "pendente";
}

/** Erro de "agenda só convidada" vira 409 com a explicação, não 500 genérico. */
function traduzirErroGoogle(err: unknown): never {
  if (err instanceof HttpError) throw err;
  if (err instanceof ErroAgendaConvidada) throw new HttpError(409, err.message);
  const status = extractErrorStatus(err);
  if (status === 403) throw new HttpError(403, "Sem permissão de escrita nesta agenda.");
  if (status === 404 || status === 410) throw new HttpError(404, "Evento não encontrado.");
  throw err;
}

// ────────────────────────────── Exclusão ──────────────────────────────

export async function excluirEvento(
  ctx: SecretariaCtx,
  entrada: ParamsExcluirEvento
): Promise<{ apagado: true; id: string; titulo: string }> {
  const input = normalizarEntrada<ParamsExcluirEvento>(entrada);
  const id = input.id?.trim();
  if (!id) throw new HttpError(400, "`id` é obrigatório");
  const escopo = mapaEscopo(input.escopo);

  const task = await getEventFromAnyCalendar(ctx.accessToken, id);
  if (!task || !agendaPermitida(ctx, task.calendarId)) throw new HttpError(404, "Evento não encontrado");

  try {
    await deleteEvent(ctx.accessToken, task.id, task.calendarId ?? "primary", escopo);
  } catch (err) {
    traduzirErroGoogle(err);
  }
  return { apagado: true, id: task.id, titulo: task.title };
}

// ────────────────────────────── Convites (RSVP) ──────────────────────────────

const RESPOSTA_GOOGLE: Record<RespostaConvite, "accepted" | "tentative" | "declined"> = {
  aceito: "accepted",
  talvez: "tentative",
  recusado: "declined",
};

/** Convites em aberto (de ontem a 90 dias), apontando pra cópia que guarda a resposta. */
export async function listarConvites(ctx: SecretariaCtx): Promise<{ convites: ConviteSecretaria[] }> {
  const email = process.env.AUTH_USER_EMAIL?.trim() || (await listarEmailDoUsuario(ctx.accessToken));
  if (!email) return { convites: [] };

  const agora = Date.now();
  const eventos = await listarConvitesGoogle(
    ctx.accessToken,
    email,
    new Date(agora - 24 * 60 * 60_000),
    new Date(agora + 90 * 24 * 60 * 60_000)
  );
  const pendentes = selecionarConvitesPendentes(eventos, { emailUsuario: email });

  const convites: ConviteSecretaria[] = [];
  for (const c of pendentes) {
    if (!c.rsvp || !agendaPermitida(ctx, c.rsvp.calendarId)) continue;
    const copia = eventos.find((e) => e.id === c.rsvp!.eventId && e.agendaId === c.rsvp!.calendarId) ?? c.evento;
    convites.push({
      id: c.rsvp.eventId,
      agenda_id: c.rsvp.calendarId,
      agenda: copia.agendaNome,
      titulo: c.evento.summary,
      inicio: c.evento.inicio,
      dia_inteiro: c.evento.diaInteiro,
      organizador: c.autorNome || c.autorEmail || undefined,
    });
  }
  return { convites };
}

export async function responderConvite(
  ctx: SecretariaCtx,
  entrada: ParamsResponderConvite
): Promise<{ evento: EventoSecretaria; resposta: RespostaConvite }> {
  const input = normalizarEntrada<ParamsResponderConvite>(entrada);
  const id = input.id?.trim();
  if (!id) throw new HttpError(400, "`id` é obrigatório");
  const status = RESPOSTA_GOOGLE[input.resposta];
  if (!status) throw new HttpError(400, "`resposta` deve ser aceito, talvez ou recusado");
  if (input.escopo !== undefined && input.escopo !== "esta" && input.escopo !== "todas") {
    throw new HttpError(400, "`escopo` deve ser esta ou todas");
  }

  // Sem agenda: procura. Com agenda, usa o par exato (a cópia que guarda o RSVP).
  let calendarId = input.agendaId?.trim();
  if (!calendarId) {
    const achado = await getEventFromAnyCalendar(ctx.accessToken, id);
    if (!achado) throw new HttpError(404, "Evento não encontrado");
    calendarId = achado.calendarId ?? "primary";
  }
  if (!agendaPermitida(ctx, calendarId)) throw new HttpError(404, "Evento não encontrado");

  const email = process.env.AUTH_USER_EMAIL?.trim() || undefined;
  let task: FlowTask;
  try {
    if (input.escopo === "esta") {
      task = await updateEventRsvp(ctx.accessToken, id, calendarId, status, email, "this");
    } else {
      // A resposta de série mora no mestre; se ele recusar, cai pra ocorrência.
      task = await updateEventRsvp(ctx.accessToken, id, calendarId, status, email, "all").catch(() =>
        updateEventRsvp(ctx.accessToken, id, calendarId!, status, email, "this")
      );
    }
  } catch (err) {
    traduzirErroGoogle(err);
  }
  return { evento: toSecretariaEvent(task, ctx.timeZone), resposta: input.resposta };
}

// ────────────────────────────── Painéis ──────────────────────────────

export async function obterEstatisticas(
  ctx: SecretariaCtx,
  params: { ano?: number }
): Promise<EstatisticasSecretaria> {
  const anoAtual = Number(getDateKeyInTimeZone(new Date(), ctx.timeZone).slice(0, 4));
  const ano = params.ano === undefined || params.ano === null ? anoAtual : Number(params.ano);
  if (!Number.isInteger(ano) || ano < 2020 || ano > 2035) throw new HttpError(400, "`ano` inválido");

  const tasks = restringir(
    ctx,
    await getEventsInRange(
      ctx.accessToken,
      new Date(`${ano}-01-01T00:00:00.000Z`),
      new Date(`${ano + 1}-01-01T00:00:00.000Z`),
      ctx.timeZone
    )
  );
  const e = calcularEstatisticas(tasks, ano, ctx.timeZone);
  return {
    ano,
    total: e.totals.total,
    concluidos: e.totals.completed,
    taxa: e.totals.rate,
    sequencia_atual: e.streak.current,
    melhor_sequencia: e.streak.best,
    melhor_dia: e.bestDay ? { dia: e.bestDay.date, concluidos: e.bestDay.completed } : null,
    media_dias_para_concluir: e.avgDaysToComplete,
    por_mes: e.byMonth.map((m) => ({ mes: m.label, total: m.total, concluidos: m.completed })),
    pilares_semana: e.weeklyPillars.map((p) => ({
      pilar: p.pillar,
      horas: p.hours,
      pct: p.pct,
      dias_sem_atividade: p.consecutiveZeroDays,
    })),
    operacional_repetitivo: e.repetitiveOperational.map((r) => ({ titulo: r.title, semanas: r.weeks })),
  };
}

/** Painel de Cobrança: delegações abertas por pessoa, atrasadas primeiro. */
export async function listarCobranca(ctx: SecretariaCtx): Promise<CobrancaSecretaria> {
  const todayKey = getDateKeyInTimeZone(new Date(), ctx.timeZone);
  const { startUtc } = getUtcRangeForDateKey(shiftDateKey(todayKey, -180), ctx.timeZone);
  const { endUtc } = getUtcRangeForDateKey(shiftDateKey(todayKey, 60), ctx.timeZone);
  const tasks = restringir(ctx, await getEventsInRange(ctx.accessToken, startUtc, endUtc, ctx.timeZone)).filter(
    (t) => !t.isCancelled && !t.isComplete
  );

  const situacao = { overdue: "atrasada", today: "vence_hoje", upcoming: "em_dia" } as const;
  const pessoas = groupDelegations(tasks, ctx.timeZone).map((g) => ({
    nome: g.name,
    email: g.email,
    atrasadas: g.overdue.length,
    vence_hoje: g.today.length,
    em_dia: g.upcoming.length,
    itens: [...g.overdue, ...g.today, ...g.upcoming].map((i) => ({
      evento: toSecretariaEvent(i.task, ctx.timeZone),
      prazo: i.dueDateKey,
      situacao: situacao[i.status],
      dias_atraso: i.daysLate,
    })),
  }));
  pessoas.sort((a, b) => b.atrasadas - a.atrasadas || b.vence_hoje - a.vence_hoje || a.nome.localeCompare(b.nome));
  return { total_atrasadas: pessoas.reduce((s, p) => s + p.atrasadas, 0), pessoas };
}

/** Nomes já usados como responsável + convidados frequentes. */
export async function listarContatos(ctx: SecretariaCtx): Promise<ContatosSecretaria> {
  const responsaveis = listDelegateContacts().map((c) => ({ nome: c.name, usos: c.count, ultimo_uso: c.lastUsed }));
  // Convidados frequentes cruzam todas as agendas graváveis — chave restrita não vê.
  const frequentes = ctx.agendasPermitidas ? [] : await getFrequentAttendees(ctx.accessToken).catch(() => []);
  return {
    responsaveis,
    convidados_frequentes: frequentes.map((f) => ({ email: f.email, nome: f.name, vezes: f.count })),
  };
}

/**
 * Backend que consulta a agenda **dentro do processo do app**, sem passar por
 * rede. É o que a rota `/mcp` usa — no container, `localhost:3000` nem sempre
 * é alcançável (IPv6, porta trocada pelo proxy), e um hop interno não traz
 * nenhum ganho: o token do Google já está aqui.
 *
 * O token do Google é lido a cada chamada, porque `getValidAccessToken()`
 * renova quando ele expira.
 */
export function criarBackendDireto(agendasPermitidas?: string[] | null): SecretariaBackend {
  async function ctx(): Promise<SecretariaCtx> {
    const accessToken = await getValidAccessToken();
    if (!accessToken) throw new HttpError(503, "Google Calendar não conectado");
    return {
      accessToken,
      timeZone: process.env.DEFAULT_TIMEZONE ?? "America/Sao_Paulo",
      agendasPermitidas,
    };
  }

  return {
    listarAgendas: async () => listarAgendas(await ctx()),
    listarEventos: async (params) => listarEventos(await ctx(), params),
    listarProximos: async (params) => listarProximos(await ctx(), params),
    listarEmAberto: async (params) => listarEmAberto(await ctx(), params),
    listarPorResponsavel: async (params) => listarPorResponsavel(await ctx(), params),
    listarEventoPorId: async (params) => listarEventoPorId(await ctx(), params),
    criarEvento: async (params) => criarEvento(await ctx(), params),
    atualizarEvento: async (params) => atualizarEvento(await ctx(), params),
    obterEtapas: async (params) => obterEtapas(await ctx(), params),
    definirEtapas: async (params) => definirEtapas(await ctx(), params),
    acaoEtapa: async (params) => acaoEtapa(await ctx(), params),
    excluirEvento: async (params) => excluirEvento(await ctx(), params),
    listarConvites: async () => listarConvites(await ctx()),
    responderConvite: async (params) => responderConvite(await ctx(), params),
    obterEstatisticas: async (params) => obterEstatisticas(await ctx(), params),
    listarCobranca: async () => listarCobranca(await ctx()),
    listarContatos: async () => listarContatos(await ctx()),
  };
}

// ────────────────────────────── Escrita (Fase 4) ──────────────────────────────

/** "09:30" → { hora: 9, minuto: 30 }. */
function parseHora(hora: string): { hora: number; minuto: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hora.trim());
  if (!match) throw new HttpError(400, `Hora inválida: "${hora}". Use HH:MM.`);
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) throw new HttpError(400, `Hora inválida: "${hora}". Use HH:MM.`);
  return { hora: h, minuto: m };
}

/**
 * Aceita o payload em camelCase ou snake_case.
 *
 * As ferramentas do MCP falam snake_case (é o que o modelo preenche) e a API
 * HTTP fala camelCase. Sem normalizar, um campo em snake_case seria ignorado
 * silenciosamente — o pior tipo de bug numa escrita.
 */
function normalizarEntrada<T extends object>(body: unknown): T {
  if (!body || typeof body !== "object") return {} as T;
  const bruto = body as Record<string, unknown>;
  const aliases: Record<string, string> = {
    hora_inicio: "horaInicio",
    hora_fim: "horaFim",
    duracao_minutos: "duracaoMinutos",
    lembrete_minutos: "lembreteMinutos",
    recorrencia: "recorrencia",
    agenda_destino: "agendaDestino",
    dia_inteiro: "diaInteiro",
    remover_recorrencia: "removerRecorrencia",
    adicionar_convidados: "adicionarConvidados",
    remover_convidados: "removerConvidados",
    agenda_id: "agendaId",
    etapa_id: "etapaId",
    nova_data: "novaData",
  };
  const saida: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(bruto)) {
    saida[aliases[chave] ?? chave] = valor;
  }
  return saida as T;
}

/**
 * Lê um campo booleano do payload.
 *
 * Um valor não-booleano é erro, não falsy: `delegavel: "sim"` sendo ignorado
 * em silêncio deixaria o evento gravado sem a marca pedida — o pior tipo de
 * bug numa escrita.
 *
 * `null` é tratado como "não mexer" (patch sem mudança), igual ao `null` de
 * `categoria` — que ali significa "limpar", porque limpar é uma operação.
 */
function mapaBooleano(valor: unknown, campo: string): boolean | undefined {
  if (valor === undefined || valor === null) return undefined;
  if (typeof valor !== "boolean") {
    throw new HttpError(400, `\`${campo}\` deve ser booleano (true ou false).`);
  }
  return valor;
}

/**
 * D, O e E são um slot só — igual ao controle segmentado do popover.
 * Pedir os dois na mesma chamada é erro, não sobrescrita silenciosa.
 *
 * `categoria: null` (limpar a categoria) não conta como conflito: junto com
 * `delegavel: true` é justamente a troca de O/E para D.
 */
function validaExclusividadeTags(
  categoria: CategoriaEvento | null | undefined,
  delegavel: boolean | undefined
): void {
  if (categoria !== undefined && categoria !== null && delegavel === true) {
    throw new HttpError(
      400,
      "`categoria` e `delegavel: true` são mutuamente exclusivos — use `categoria` (operacional/estrategico) OU `delegavel` (tag D)."
    );
  }
}

/**
 * Monta o par início/fim do evento.
 *
 * Sem `horaInicio`, é um evento de dia inteiro: o Google espera o fim
 * **exclusivo** (o dia seguinte) e a data crua "YYYY-MM-DD" — não um
 * `dateTime`. Com hora, é um ISO com offset.
 */
function montarHorarios(
  data: string,
  horaInicio: string | undefined,
  horaFim: string | undefined,
  duracaoMinutos: number | undefined,
  timeZone: string
): { startTime: string; endTime: string } {
  if (!horaInicio) {
    return { startTime: data, endTime: shiftDateKey(data, 1) };
  }

  const inicio = parseHora(horaInicio);
  const start = zonedDateTimeToUtc(data, timeZone, inicio.hora, inicio.minuto, 0, 0);

  let end: Date;
  if (horaFim) {
    const fim = parseHora(horaFim);
    end = zonedDateTimeToUtc(data, timeZone, fim.hora, fim.minuto, 0, 0);
    // Terminou antes de começar → virou o dia.
    if (end.getTime() <= start.getTime()) end = new Date(end.getTime() + 24 * 60 * 60_000);
  } else {
    const duracao = duracaoMinutos && duracaoMinutos > 0 ? duracaoMinutos : 60;
    end = new Date(start.getTime() + duracao * 60_000);
  }

  return { startTime: start.toISOString(), endTime: end.toISOString() };
}

/** Duração em minutos: inteiro positivo, até 7 dias. Inválido é 400, não ignorado. */
function validaDuracao(valor: unknown): number | undefined {
  if (valor === undefined || valor === null) return undefined;
  if (typeof valor !== "number" || !Number.isInteger(valor) || valor <= 0 || valor > 7 * 24 * 60) {
    throw new HttpError(400, "`duracaoMinutos` deve ser um inteiro positivo (em minutos, até 7 dias).");
  }
  return valor;
}

const FREQ_RRULE: Record<string, string> = {
  diaria: "DAILY",
  semanal: "WEEKLY",
  mensal: "MONTHLY",
  anual: "YEARLY",
};
const DIA_RRULE: Record<string, string> = {
  dom: "SU", seg: "MO", ter: "TU", qua: "WE", qui: "TH", sex: "FR", sab: "SA",
};
const LINHA_RECORRENCIA = /^(RRULE|EXRULE|RDATE|EXDATE)[:;]/i;

/**
 * Converte a recorrência do payload nas linhas que o Google espera.
 *
 * `UNTIL` precisa do mesmo tipo do início: data crua em dia inteiro; em
 * evento com hora, o fim do dia **no fuso do app** em UTC — `T235959Z`
 * cortaria a última ocorrência de um evento noturno em São Paulo.
 */
function montarRecorrencia(
  valor: RecorrenciaSimples | string[] | undefined,
  diaInteiro: boolean,
  timeZone: string
): string[] | undefined {
  if (valor === undefined || valor === null) return undefined;

  if (Array.isArray(valor)) {
    const linhas = valor.map((l) => String(l).trim()).filter(Boolean);
    if (!linhas.length || linhas.some((l) => !LINHA_RECORRENCIA.test(l))) {
      throw new HttpError(400, "`recorrencia` em lista deve ter linhas RRULE/EXDATE (ex.: \"RRULE:FREQ=WEEKLY;BYDAY=MO\").");
    }
    return linhas;
  }
  if (typeof valor !== "object") throw new HttpError(400, "`recorrencia` inválida.");

  const bruto = valor as RecorrenciaSimples & { dias_semana?: unknown };
  if (bruto.rrule?.trim()) {
    const regra = bruto.rrule.trim().replace(/^RRULE:/i, "");
    if (!/FREQ=/i.test(regra)) throw new HttpError(400, "`rrule` precisa de FREQ (ex.: \"FREQ=MONTHLY;BYDAY=2TU\").");
    return [`RRULE:${regra}`];
  }

  const freq = bruto.frequencia ? FREQ_RRULE[bruto.frequencia] : undefined;
  if (!freq) throw new HttpError(400, "`recorrencia.frequencia` deve ser diaria, semanal, mensal ou anual.");
  const partes = [`FREQ=${freq}`];

  if (bruto.intervalo !== undefined) {
    if (!Number.isInteger(bruto.intervalo) || bruto.intervalo < 1) {
      throw new HttpError(400, "`recorrencia.intervalo` deve ser inteiro ≥ 1.");
    }
    if (bruto.intervalo > 1) partes.push(`INTERVAL=${bruto.intervalo}`);
  }

  const dias = (bruto.diasSemana ?? bruto.dias_semana) as unknown;
  if (dias !== undefined) {
    if (!Array.isArray(dias) || !dias.length || dias.some((d) => !DIA_RRULE[String(d).toLowerCase()])) {
      throw new HttpError(400, "`recorrencia.dias_semana` aceita dom, seg, ter, qua, qui, sex, sab.");
    }
    if (freq !== "WEEKLY") throw new HttpError(400, "`dias_semana` só vale com frequência semanal.");
    partes.push(`BYDAY=${dias.map((d) => DIA_RRULE[String(d).toLowerCase()]).join(",")}`);
  }

  if (bruto.ate !== undefined && bruto.vezes !== undefined) {
    throw new HttpError(400, "`recorrencia.ate` e `recorrencia.vezes` são exclusivos — use um ou outro.");
  }
  if (bruto.ate !== undefined) {
    if (!isDateKeyParam(bruto.ate)) throw new HttpError(400, "`recorrencia.ate` deve ser YYYY-MM-DD.");
    if (diaInteiro) {
      partes.push(`UNTIL=${bruto.ate.replace(/-/g, "")}`);
    } else {
      const fim = zonedDateTimeToUtc(bruto.ate, timeZone, 23, 59, 59, 0).toISOString();
      partes.push(`UNTIL=${fim.replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`);
    }
  }
  if (bruto.vezes !== undefined) {
    if (!Number.isInteger(bruto.vezes) || bruto.vezes < 1) {
      throw new HttpError(400, "`recorrencia.vezes` deve ser inteiro ≥ 1.");
    }
    partes.push(`COUNT=${bruto.vezes}`);
  }

  return [`RRULE:${partes.join(";")}`];
}

/** Resolve o nome da agenda (parcial, sem acento) no id gravável. */
async function resolverAgendaGravavel(ctx: SecretariaCtx, agenda?: string): Promise<string> {
  return (await resolverAgendaGravavelInfo(ctx, agenda)).id;
}

/**
 * Igual ao `resolverAgendaGravavel`, mas devolve também nome e cor.
 * Mover evento entre agendas precisa do nome do destino — o `mapEvent` grava
 * `calendarName` no evento devolvido, e é ele que a API mostra como `agenda`.
 */
async function resolverAgendaGravavelInfo(
  ctx: SecretariaCtx,
  agenda?: string
): Promise<{ id: string; nome: string; cor: string }> {
  const { accessToken } = ctx;
  const alvo = agenda?.trim();
  if (!alvo) {
    if (!ctx.agendasPermitidas) return { id: "primary", nome: "", cor: "#4285f4" };
    // Chave restrita: a agenda principal só vale se estiver entre as liberadas.
    const emailPrincipal = await listarEmailDoUsuario(accessToken);
    if (emailPrincipal && ctx.agendasPermitidas.includes(emailPrincipal)) {
      return { id: "primary", nome: "", cor: "#4285f4" };
    }
    throw new HttpError(
      400,
      "Esta chave não tem acesso à agenda principal. Informe `agenda` (veja listar_agendas)."
    );
  }

  const agendas = await listWritableCalendars(accessToken);
  const achada =
    agendas.find((a) => a.id === alvo) ??
    agendas.find((a) => normalizeText(a.name) === normalizeText(alvo)) ??
    agendas.find((a) => normalizeText(a.name).includes(normalizeText(alvo)));

  if (!achada) {
    throw new HttpError(
      400,
      `Agenda "${alvo}" não encontrada ou sem permissão de escrita. Use listar_agendas para ver as agendas.`
    );
  }
  if (!agendaPermitida(ctx, achada.id)) {
    throw new HttpError(403, `Esta chave não tem acesso à agenda "${achada.name}".`);
  }
  return { id: achada.id, nome: achada.name, cor: achada.bgColor ?? "#4285f4" };
}

function mapaPilar(pilar?: PilarEvento) {
  return pilar;
}

function mapaCategoria(categoria?: CategoriaEvento | null): "operational" | "strategic" | undefined {
  if (categoria === "operacional") return "operational";
  if (categoria === "estrategico") return "strategic";
  return undefined;
}

/**
 * Valida a categoria antes de gravar.
 *
 * Sem isso, uma categoria inválida virava `undefined` → `null` → apagava a
 * categoria do evento em silêncio. E, com a regra de exclusividade das tags,
 * apagaria também a tag D — um erro de digitação derrubando duas marcações.
 */
function validaCategoria(categoria: unknown): CategoriaEvento | null | undefined {
  if (categoria === undefined) return undefined;
  if (categoria === null) return null;
  if (categoria === "operacional" || categoria === "estrategico") return categoria;
  throw new HttpError(400, "`categoria` deve ser \"operacional\" ou \"estrategico\".");
}

/** "esta" | "seguintes" | "todas" → escopo do app. */
function mapaEscopo(escopo?: Escopo): "this" | "thisAndFollowing" | "all" {
  if (escopo === "seguintes") return "thisAndFollowing";
  if (escopo === "todas") return "all";
  return "this";
}

/** Cria um evento no Flow. */
export async function criarEvento(
  ctx: SecretariaCtx,
  entrada: ParamsCriarEvento
): Promise<{ evento: EventoSecretaria }> {
  const input = normalizarEntrada<ParamsCriarEvento>(entrada);
  const titulo = input.titulo?.trim();
  if (!titulo) throw new HttpError(400, "`titulo` é obrigatório");
  if (!isDateKeyParam(input.data)) throw new HttpError(400, "`data` deve ser YYYY-MM-DD");

  const delegavel = mapaBooleano(input.delegavel, "delegavel");
  const importante = mapaBooleano(input.importante, "importante");
  const categoria = validaCategoria(input.categoria);
  validaExclusividadeTags(categoria, delegavel);

  const duracaoMinutos = validaDuracao(input.duracaoMinutos);
  const recurrence = montarRecorrencia(input.recorrencia, !input.horaInicio, ctx.timeZone);

  // Plano inválido falha ANTES de criar o evento — senão sobraria evento sem plano.
  const etapasEntrada = input.etapas;
  if (etapasEntrada) {
    try {
      normalizarPlano("validacao", etapasEntrada);
    } catch (e) {
      throw new HttpError(400, e instanceof Error ? `Etapas: ${e.message}` : "Etapas inválidas");
    }
  }

  const calendarId = await resolverAgendaGravavel(ctx, input.agenda);
  const { startTime, endTime } = montarHorarios(
    input.data,
    input.horaInicio,
    input.horaFim,
    duracaoMinutos,
    ctx.timeZone
  );

  const task = await createEvent(
    ctx.accessToken,
    {
      title: titulo,
      startTime,
      endTime,
      description: input.descricao,
      location: input.local?.trim() || undefined,
      calendarId,
      // 0 = sem lembrete; undefined = default do Flow (5 min).
      reminderMinutes: input.lembreteMinutos === 0 ? null : input.lembreteMinutos,
      pillar: mapaPilar(input.pilar),
      category: mapaCategoria(categoria),
      isDelegable: delegavel === true,
      isImportant: importante === true,
      delegateTo: input.responsavel?.trim() ? { name: input.responsavel.trim() } : undefined,
      attendees: input.convidados,
      recurrence,
    },
    ctx.timeZone
  );

  const evento: EventoSecretaria = toSecretariaEvent(task, ctx.timeZone);
  if (etapasEntrada) {
    const plano = normalizarPlano(task.id, etapasEntrada);
    salvarPlano(plano);
    evento.proximo_passo = proximoPasso(plano)?.titulo ?? null;
    evento.progresso_etapas = progresso(plano).texto;
  }
  return { evento };
}

/** Atualiza um evento existente (ou marca como concluído). */
export async function atualizarEvento(
  ctx: SecretariaCtx,
  entrada: ParamsAtualizarEvento
): Promise<{ evento: EventoSecretaria }> {
  try {
    return await atualizarEventoSemTraducao(ctx, entrada);
  } catch (err) {
    traduzirErroGoogle(err);
  }
}

async function atualizarEventoSemTraducao(
  ctx: SecretariaCtx,
  entrada: ParamsAtualizarEvento
): Promise<{ evento: EventoSecretaria }> {
  const input = normalizarEntrada<ParamsAtualizarEvento>(entrada);
  const id = input.id?.trim();
  if (!id) throw new HttpError(400, "`id` é obrigatório");

  // Valida antes de qualquer chamada ao Google — payload inválido não deve
  // custar uma ida à API nem chegar a gravar qualquer coisa.
  const delegavel = mapaBooleano(input.delegavel, "delegavel");
  const importante = mapaBooleano(input.importante, "importante");
  const categoria = validaCategoria(input.categoria);
  validaExclusividadeTags(categoria, delegavel);
  if (input.diaInteiro === true && (input.horaInicio !== undefined || input.horaFim !== undefined)) {
    throw new HttpError(
      400,
      "`diaInteiro: true` e `horaInicio`/`horaFim` são mutuamente exclusivos — " +
        "dia inteiro não tem hora."
    );
  }
  const duracaoMinutos = validaDuracao(input.duracaoMinutos);
  if (duracaoMinutos !== undefined && (input.diaInteiro === true || input.horaFim !== undefined)) {
    throw new HttpError(400, "`duracaoMinutos` não combina com `diaInteiro: true` nem com `horaFim`.");
  }
  const removerRecorrencia = mapaBooleano(input.removerRecorrencia, "removerRecorrencia");
  const listaEmails = (valor: unknown, campo: string): string[] | undefined => {
    if (valor === undefined || valor === null) return undefined;
    if (!Array.isArray(valor) || valor.some((v) => typeof v !== "string" || !/^[^\s@]+@[^\s@]+$/.test(v.trim()))) {
      throw new HttpError(400, `\`${campo}\` deve ser uma lista de e-mails.`);
    }
    return valor.map((v: string) => v.trim().toLowerCase());
  };
  const convidados = listaEmails(input.convidados, "convidados");
  const adicionar = listaEmails(input.adicionarConvidados, "adicionarConvidados");
  const remover = listaEmails(input.removerConvidados, "removerConvidados");
  if (convidados && (adicionar || remover)) {
    throw new HttpError(400, "`convidados` (substitui a lista) não combina com `adicionarConvidados`/`removerConvidados`.");
  }
  if (input.acao !== undefined && input.acao !== "concluir" && input.acao !== "reabrir") {
    throw new HttpError(400, "`acao` deve ser concluir ou reabrir.");
  }
  if (removerRecorrencia && input.recorrencia !== undefined) {
    throw new HttpError(400, "`recorrencia` e `removerRecorrencia` são exclusivos.");
  }

  const existente = await getEventFromAnyCalendar(ctx.accessToken, id);
  if (!existente || !agendaPermitida(ctx, existente.calendarId)) {
    throw new HttpError(404, "Evento não encontrado");
  }
  const calendarId = existente.calendarId ?? "primary";
  const escopo = mapaEscopo(input.escopo);

  // Resolve a agenda de destino ANTES de qualquer edição: se a agenda não
  // existir, a chamada inteira falha sem deixar alteração pela metade.
  const destino = input.agendaDestino?.trim()
    ? await resolverAgendaGravavelInfo(ctx, input.agendaDestino)
    : null;

  // Os marcadores de destaque não são aceitos pelo updateEvent — cada um é
  // uma operação própria, no mesmo padrão de pilar/categoria/responsável.
  const escopoMarcador = escopo === "all" ? "all" : "this";

  const updates: Parameters<typeof updateEvent>[2] = {};
  if (input.titulo !== undefined) updates.title = input.titulo;
  if (input.descricao !== undefined) updates.description = input.descricao;
  if (input.local !== undefined) updates.location = input.local.trim();
  if (input.lembreteMinutos !== undefined) {
    updates.reminderMinutes = input.lembreteMinutos === 0 ? null : input.lembreteMinutos;
  }

  // Remoção do responsável: string vazia apaga a delegação (tratado no
  // setEventDelegate, mais abaixo — o updateEvent não cobre esse campo).

  // Data/hora: sem hora informada, mantém a hora original do evento.
  //
  // A data de um evento de DIA INTEIRO é literal ("2026-12-15"), não um
  // instante — `new Date("2026-12-15")` é meia-noite UTC, que em São Paulo
  // cai no dia ANTERIOR. Por isso o prefixo cru, como o `getTaskGridDateKey`
  // faz pelo mesmo motivo.
  //
  // `diaInteiro` converte o evento entre dia inteiro e horário fixo — o
  // Google recusa PATCH que troca o formato (vira PUT no `updateEvent`).
  if (
    input.data ||
    input.horaInicio ||
    input.horaFim ||
    input.diaInteiro !== undefined ||
    duracaoMinutos !== undefined
  ) {
    const dataOriginal = getTaskGridDateKey(
      existente.startTime,
      existente.isAllDay,
      ctx.timeZone
    );
    const data = input.data ?? dataOriginal;

    // Hora original: só existe se o evento já tem horário — evento de dia
    // inteiro não tem hora nenhuma pra preservar.
    let hora: string | undefined;
    if (input.horaInicio !== undefined) {
      hora = input.horaInicio;
    } else if (!existente.isAllDay) {
      const horaOriginal = getTimePartsInTimeZone(new Date(existente.startTime), ctx.timeZone);
      hora = `${String(horaOriginal.hour).padStart(2, "0")}:${String(horaOriginal.minute).padStart(2, "0")}`;
    }

    // `diaInteiro: true` ignora a hora (dia inteiro não tem hora). Com
    // `false`, a hora é obrigatória — senão o evento ficaria sem horário.
    // (A exclusividade `diaInteiro: true` × `horaInicio` já foi validada
    // no topo, antes de qualquer chamada ao Google.)
    if (input.diaInteiro === true) {
      hora = undefined;
    } else if (input.diaInteiro === false && hora === undefined) {
      throw new HttpError(
        400,
        "Para converter o evento pra horário fixo, informe `horaInicio` (ex.: \"09:00\")."
      );
    }

    if (duracaoMinutos !== undefined && hora === undefined) {
      throw new HttpError(
        400,
        "Evento de dia inteiro não tem duração em minutos — informe `horaInicio` junto (ou `diaInteiro: false`)."
      );
    }

    // Sem duração nem hora de fim, mudar a hora mantém a duração original
    // (antes caía no padrão de 1h e encurtava/esticava o evento).
    const duracaoOriginal = existente.isAllDay
      ? undefined
      : Math.round((new Date(existente.endTime).getTime() - new Date(existente.startTime).getTime()) / 60_000);
    const duracao = duracaoMinutos ?? (duracaoOriginal && duracaoOriginal > 0 ? duracaoOriginal : undefined);

    const { startTime, endTime } = montarHorarios(data, hora, input.horaFim, duracao, ctx.timeZone);
    updates.startTime = startTime;
    updates.endTime = endTime;
  }

  let task = existente;
  const temCamposGerais =
    updates.title !== undefined ||
    updates.description !== undefined ||
    updates.location !== undefined ||
    updates.startTime !== undefined ||
    updates.reminderMinutes !== undefined;

  if (temCamposGerais) {
    task = await updateEvent(ctx.accessToken, id, updates, ctx.timeZone, calendarId, escopo);
  }

  // Recorrência numa chamada própria: o updateEvent força escopo "todas" quando
  // há RRULE, e misturar no patch geral levaria título/hora pra série inteira
  // mesmo com escopo "esta".
  if (input.recorrencia !== undefined) {
    const diaInteiroFinal = input.diaInteiro ?? existente.isAllDay;
    const recurrence = montarRecorrencia(input.recorrencia, diaInteiroFinal, ctx.timeZone);
    task = await updateEvent(ctx.accessToken, task.id, { recurrence }, ctx.timeZone, calendarId, "all");
  } else if (removerRecorrencia) {
    if (!existente.isRecurring) throw new HttpError(400, "O evento não é recorrente.");
    task = await updateEvent(ctx.accessToken, task.id, { removeRecurrence: true }, ctx.timeZone, calendarId, "this");
  }

  // Marcadores que o updateEvent não cobre — cada um é uma operação própria.
  if (input.pilar !== undefined) {
    task = await setEventPillar(ctx.accessToken, task.id, calendarId, input.pilar, escopo === "all" ? "all" : "this");
  }
  if (categoria !== undefined) {
    task = await setEventCategory(
      ctx.accessToken,
      task.id,
      calendarId,
      mapaCategoria(categoria) ?? null,
      escopoMarcador
    );
    // D e O/E são um slot só (como no controle segmentado do popover):
    // escolher a categoria desliga a tag D.
    if (delegavel === undefined) {
      task = await markEventUndelegable(ctx.accessToken, task.id, calendarId, escopoMarcador);
    }
  }
  if (delegavel !== undefined) {
    task = delegavel
      ? await markEventDelegable(ctx.accessToken, task.id, calendarId, escopoMarcador)
      : await markEventUndelegable(ctx.accessToken, task.id, calendarId, escopoMarcador);
    if (delegavel) {
      // Marcar D limpa a categoria — pela mesma regra de exclusividade.
      task = await setEventCategory(ctx.accessToken, task.id, calendarId, null, escopoMarcador);
    }
  }
  if (importante !== undefined) {
    task = importante
      ? await markEventImportant(ctx.accessToken, task.id, calendarId, escopoMarcador)
      : await markEventUnimportant(ctx.accessToken, task.id, calendarId, escopoMarcador);
  }
  if (input.responsavel !== undefined) {
    const nome = input.responsavel.trim();
    task = await setEventDelegate(
      ctx.accessToken,
      task.id,
      calendarId,
      nome ? { name: nome } : null,
      escopo === "all" ? "all" : "this"
    );
  }

  if (convidados || adicionar || remover) {
    const atuais = (existente.attendees ?? []).map((a) => a.email?.toLowerCase()).filter((e): e is string => !!e);
    const final = convidados ?? [
      ...atuais.filter((e) => !remover?.includes(e)),
      ...(adicionar ?? []).filter((e) => !atuais.includes(e)),
    ];
    task = await definirConvidados(ctx.accessToken, task.id, calendarId, final, escopo === "all" ? "all" : "this");
  }

  // Concluir/reabrir por último: assim não descarta as outras alterações
  // pedidas na mesma chamada.
  if (input.acao === "concluir") {
    task = await markEventComplete(ctx.accessToken, task.id, calendarId, escopo);
  } else if (input.acao === "reabrir") {
    task = await markEventIncomplete(ctx.accessToken, task.id, calendarId);
  }

  // Mover para outra agenda — por último, porque o `move` do Google não
  // aceita outras alterações na mesma requisição (e o id pode mudar).
  //
  // Sem `escopo` explícito, a movimentação leva o evento **inteiro**: quem
  // pede "mover a reunião semanal pra outra agenda" quer a série, não uma
  // ocorrência solta. Já as demais edições mantêm o padrão ("esta").
  if (destino && destino.id !== calendarId) {
    const escopoMovimento =
      escopo === "all" ? "todas" : escopo === "thisAndFollowing" ? "seguintes" : "esta";
    try {
      task = await moverEventoParaAgenda(
        ctx.accessToken,
        task.id,
        calendarId,
        destino.id,
        escopoMovimento,
        { nome: destino.nome, cor: destino.cor },
        ctx.timeZone
      );
    } catch (err) {
      const status = extractErrorStatus(err);
      if (status === 403) {
        throw new HttpError(
          403,
          `Sem permissão para mover o evento. A agenda de origem precisa ser gravável pelo dono da conta.`
        );
      }
      if (status === 404) {
        throw new HttpError(404, "Evento não encontrado na agenda de origem.");
      }
      throw err;
    }
  }

  return { evento: toSecretariaEvent(task, ctx.timeZone) };
}

// ────────────────────────────── Etapas do evento ──────────────────────────────

/** 404 se o evento não existe ou está fora das agendas da chave. */
async function exigirEventoVisivel(ctx: SecretariaCtx, id: string): Promise<FlowTask> {
  if (!id?.trim()) throw new HttpError(400, "`id` é obrigatório");
  const task = await getEventFromAnyCalendar(ctx.accessToken, id.trim());
  if (!task || !agendaPermitida(ctx, task.calendarId)) {
    throw new HttpError(404, "Evento não encontrado");
  }
  return task;
}

function montarPlano(ctx: SecretariaCtx, eventoId: string, plano: PlanoEtapas | null): PlanoSecretaria {
  if (!plano) {
    return { eventoId, etapas: [], progresso: "0 de 0 etapas concluídas", proximoPasso: null };
  }
  const hoje = getDateKeyInTimeZone(new Date(), ctx.timeZone);
  const temDatas = plano.etapas.some((e) => e.previsto);
  return {
    ...plano,
    progresso: progresso(plano).texto,
    proximoPasso: proximoPasso(plano),
    ritmo: temDatas ? ritmo(plano, hoje) : undefined,
  };
}

export async function obterEtapas(ctx: SecretariaCtx, params: { id: string }): Promise<PlanoSecretaria> {
  const task = await exigirEventoVisivel(ctx, params.id);
  return montarPlano(ctx, task.id, lerPlano(task.id));
}

/** Substitui o plano inteiro (lista completa e ordenada). */
export async function definirEtapas(ctx: SecretariaCtx, entrada: ParamsDefinirEtapas): Promise<PlanoSecretaria> {
  const input = normalizarEntrada<ParamsDefinirEtapas>(entrada);
  const task = await exigirEventoVisivel(ctx, input.id);
  let plano: PlanoEtapas;
  try {
    plano = normalizarPlano(task.id, { meta: input.meta, prazo: input.prazo, etapas: input.etapas });
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : "Plano inválido");
  }
  salvarPlano(plano);
  return montarPlano(ctx, task.id, plano);
}

/** Concluir, pular, adiar ou iniciar uma etapa. */
export async function acaoEtapa(
  ctx: SecretariaCtx,
  entrada: ParamsAcaoEtapa
): Promise<PlanoSecretaria & { sugerirDividir: boolean }> {
  const input = normalizarEntrada<ParamsAcaoEtapa>(entrada);
  const task = await exigirEventoVisivel(ctx, input.id);
  const atual = lerPlano(task.id);
  if (!atual) throw new HttpError(404, "Este evento ainda não tem etapas");
  if (!["concluir", "pular", "adiar", "iniciar"].includes(input.acao)) {
    throw new HttpError(400, "`acao` deve ser concluir, pular, adiar ou iniciar");
  }
  try {
    const { plano, sugerirDividir } = aplicarAcao(
      atual,
      input.etapaId,
      input.acao === "adiar" ? { tipo: "adiar", novaData: input.novaData } : { tipo: input.acao }
    );
    salvarPlano(plano);
    return { ...montarPlano(ctx, task.id, plano), sugerirDividir };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Ação inválida";
    throw new HttpError(msg.includes("não encontrada") ? 404 : 400, msg);
  }
}
