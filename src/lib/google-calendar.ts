import { google, calendar_v3 } from "googleapis";
import { FlowTask, CreateTaskInput, UpdateTaskInput, CalendarOption, AttendanceStatus, Pillar, TaskDelegate } from "@/types/task";
import { getDateKeyInTimeZone, getUtcRangeForDateKey, shiftDateKey } from "./timezone";
import { formatGoogleRecurrence, rruleShortCode } from "./recurrence-format";
import { CALENDAR_PILLAR_OVERRIDES } from "./pillar-config";
import { parseReminderProp, serializeReminder } from "./reminder";
import { rememberDelegateName } from "./delegate-contacts";
import { normalizeText } from "./text";
import { decidirEstrategiaMovimentacao } from "./movimentacao";
import type { EventoChegada } from "./novos-eventos";

const COMPLETE_COLOR_ID = "2";
const IMPORTANT_COLOR_ID = "5";

// Sobrescreve a cor de calendários específicos pelo nome
const CALENDAR_COLOR_OVERRIDES: Record<string, string> = {
  "TI CF Contabilidade": "#1e3a5f",
  "DevPoint": "#18c4c4",
};

export function normalizeForSearch(text: string): string {
  return normalizeText(text);
}

function getClient(accessToken: string) {
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: accessToken });
  return google.calendar({ version: "v3", auth });
}

const DELEGATE_EMAIL_KEY = "flowDelegateEmail";
const DELEGATE_NAME_KEY = "flowDelegateName";

/** Lê a delegação do extendedProperties.private do evento. */
function readDelegate(
  privateMap: Record<string, string> | undefined | null
): TaskDelegate | undefined {
  const email = privateMap?.[DELEGATE_EMAIL_KEY]?.trim();
  const name = privateMap?.[DELEGATE_NAME_KEY]?.trim();
  if (!email && !name) return undefined;
  return { email: email || undefined, name: name || undefined };
}

/** Serializa a delegação para o extendedProperties.private. */
function writeDelegate(delegate: TaskDelegate | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const email = delegate?.email?.trim().toLowerCase();
  const name = delegate?.name?.trim();
  if (email) out[DELEGATE_EMAIL_KEY] = email;
  if (name) out[DELEGATE_NAME_KEY] = name;
  return out;
}

function mapEvent(
  event: calendar_v3.Schema$Event,
  calendarId = "primary",
  calendarName = "",
  calendarBgColor = "#4285f4",
  /** Map de recurringEventId → código curto de periodicidade ("S", "D", "M", "A"). */
  masterCodeMap?: Map<string, string>
): FlowTask {
  const selfAttendee = (event.attendees ?? []).find((att) => att.self);
  const conferenceUri =
    event.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === "video")?.uri ??
    event.conferenceData?.entryPoints?.[0]?.uri;
  const meetingUrl = event.hangoutLink ?? conferenceUri ?? undefined;
  const attendees = (event.attendees ?? [])
    .filter((att) => !!att.email || !!att.displayName)
    .map((att) => ({
      name: att.displayName ?? undefined,
      email: att.email ?? undefined,
      responseStatus: att.responseStatus as AttendanceStatus | undefined,
    }));

  const recurrenceDisplay = formatGoogleRecurrence(
    event.recurrence ?? undefined,
    event.recurringEventId
  );

  return {
    id: event.id!,
    title: event.summary ?? "Sem título",
    startTime: event.start?.dateTime ?? event.start?.date ?? "",
    endTime: event.end?.dateTime ?? event.end?.date ?? "",
    isComplete: (() => {
      const flowCompleted = event.extendedProperties?.private?.["flowCompleted"];
      if (flowCompleted !== undefined) return flowCompleted === "true";
      return event.colorId === COMPLETE_COLOR_ID; // backward compat
    })(),
    isImportant: event.extendedProperties?.private?.["flowImportant"] === "true",
    isDelegable: event.extendedProperties?.private?.["flowDelegable"] === "true",
    delegateTo: readDelegate(event.extendedProperties?.private),
    category: (event.extendedProperties?.private?.["flowCategory"] as "operational" | "strategic" | undefined) || undefined,
    pillar: ((event.extendedProperties?.private?.["flowPillar"] || CALENDAR_PILLAR_OVERRIDES[calendarName]) as Pillar | undefined) || undefined,
    colorId: event.colorId ?? undefined,
    description: event.description ?? undefined,
    isAllDay: !event.start?.dateTime,
    calendarId,
    calendarName,
    calendarBgColor,
    attendees: attendees.length > 0 ? attendees : undefined,
    selfResponseStatus: selfAttendee?.responseStatus as AttendanceStatus | undefined,
    meetingUrl,
    location: event.location ?? undefined,
    isCancelled: event.status === "cancelled",
    isRecurring: recurrenceDisplay.isRecurring,
    recurrenceSummary: recurrenceDisplay.summary || undefined,
    recurrenceEndHint: recurrenceDisplay.endHint,
    recurrenceCode: (() => {
      // Master (tem RRULE própria)
      if (event.recurrence?.length) return rruleShortCode(event.recurrence) || undefined;
      // Instância expandida — busca no map de masters
      if (event.recurringEventId && masterCodeMap) return masterCodeMap.get(event.recurringEventId) || undefined;
      return undefined;
    })(),
    createdAt: event.created ?? undefined,
    /** ISO 8601 — última modificação do evento no Google Calendar */
    updatedAt: event.updated ?? undefined,
    completedAt: event.extendedProperties?.private?.["flowCompletedAt"] || undefined,
    openSince: event.extendedProperties?.private?.["flowOpenSince"] || undefined,
    reminderMinutes: parseReminderProp(event.extendedProperties?.private?.["flowReminderMinutes"]),
  };
}

// Cache curto da lista de calendários — imutável na prática e pedido em toda busca.
// TTL de 10min evita repetir 1 request por tecla digitada sem ficar stale demais.
// keyed por minAccessRole: "reader" e "writer" devolvem conjuntos diferentes.
const calendarListCache = new Map<
  "reader" | "writer",
  { entries: calendar_v3.Schema$CalendarListEntry[]; expiresAt: number }
>();

async function listCalendarEntries(
  client: ReturnType<typeof getClient>,
  minAccessRole: "reader" | "writer"
): Promise<calendar_v3.Schema$CalendarListEntry[]> {
  const cached = calendarListCache.get(minAccessRole);
  if (cached && Date.now() < cached.expiresAt) return cached.entries;

  const entries: calendar_v3.Schema$CalendarListEntry[] = [];
  let pageToken: string | undefined;
  do {
    const { data } = await client.calendarList.list({
      minAccessRole,
      maxResults: 250,
      pageToken,
    });
    entries.push(...(data.items ?? []));
    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken);
  calendarListCache.set(minAccessRole, { entries, expiresAt: Date.now() + 10 * 60_000 });
  return entries;
}

async function listEventsExpandedPage(
  client: ReturnType<typeof getClient>,
  calendarId: string,
  timeMinIso: string,
  timeMaxIso: string,
  timeZone: string,
  q?: string,
  /** Quando definido (ex.: busca global), para após N eventos neste calendário. */
  maxItemsPerCalendar?: number
): Promise<calendar_v3.Schema$Event[]> {
  const items: calendar_v3.Schema$Event[] = [];
  let pageToken: string | undefined;
  do {
    const { data } = await client.events.list({
      calendarId,
      timeMin: timeMinIso,
      timeMax: timeMaxIso,
      singleEvents: true,
      orderBy: "startTime",
      timeZone,
      q,
      maxResults: 250,
      pageToken,
      showHiddenInvitations: true,
    });
    const batch = data.items ?? [];
    if (maxItemsPerCalendar !== undefined) {
      const room = maxItemsPerCalendar - items.length;
      if (room > 0) items.push(...batch.slice(0, room));
    } else {
      items.push(...batch);
    }
    pageToken = data.nextPageToken ?? undefined;
    if (maxItemsPerCalendar !== undefined && items.length >= maxItemsPerCalendar) break;
  } while (pageToken);
  return items;
}

async function fetchAllCalendarsEvents(
  accessToken: string,
  timeMin: Date,
  timeMax: Date,
  timeZone: string,
  options?: { q?: string; maxResults?: number; writableOnly?: boolean }
): Promise<FlowTask[]> {
  const calendar = getClient(accessToken);

  const calendarItems = (await listCalendarEntries(
    calendar,
    options?.writableOnly ? "writer" : "reader"
  )).filter((c) => Boolean(c.id));

  const timeMinIso = timeMin.toISOString();
  const timeMaxIso = timeMax.toISOString();

  console.log(
    `[FLOW CAL] Consultando ${calendarItems.length} calendário(s) entre ${timeMinIso} e ${timeMaxIso}:`,
    calendarItems.map((c) => c.id).join(", ")
  );

  type RawItem = { event: calendar_v3.Schema$Event; calId: string; calName: string; calColor: string };

  // Busca eventos expandidos E masters (para extrair RRULE/FREQ) em paralelo por calendário.
  // Na busca global (q definido) os masters são dispensáveis — servem só pro código curto de
  // recorrência (cosmético) e dobram o número de requests. Só busca por data/page inteira os usa.
  const fetchMasters = options?.q === undefined;
  const [expandedResults, masterResults] = await Promise.all([
    Promise.allSettled(
      calendarItems.map(async (cal): Promise<RawItem[]> => {
        const id = cal.id!;
        const rawEvents = await listEventsExpandedPage(
          calendar,
          id,
          timeMinIso,
          timeMaxIso,
          timeZone,
          options?.q,
          options?.maxResults
        );
        const calName = cal.summary ?? "";
        const calColor = CALENDAR_COLOR_OVERRIDES[calName] ?? cal.backgroundColor ?? "#4285f4";
        return rawEvents.map((e) => ({ event: e, calId: id, calName, calColor }));
      })
    ),
    // Masters (singleEvents:false) — retornam as séries com RRULE para extrair o código curto.
    // Erros são silenciados para não bloquear a listagem principal.
    fetchMasters
      ? Promise.allSettled(
          calendarItems.map(async (cal) => {
            const id = cal.id!;
            const { data } = await calendar.events.list({
              calendarId: id,
              timeMin: timeMinIso,
              timeMax: timeMaxIso,
              singleEvents: false,
              maxResults: 250,
            });
            return (data.items ?? []).filter((e) => e.id && e.recurrence?.length);
          })
        )
      : Promise.resolve([]),
  ]);

  // Constrói mapa masterId → código curto
  const masterCodeMap = new Map<string, string>();
  for (const r of masterResults) {
    if (r.status === "fulfilled") {
      for (const master of r.value) {
        const code = rruleShortCode(master.recurrence ?? undefined);
        if (master.id && code) masterCodeMap.set(master.id, code);
      }
    }
  }

  const allRaw: RawItem[] = [];
  for (let i = 0; i < expandedResults.length; i++) {
    const r = expandedResults[i];
    const cal = calendarItems[i];
    if (r.status === "fulfilled") {
      allRaw.push(...r.value);
    } else {
      console.error(
        `[FLOW CAL] Falha ao listar eventos do calendário "${cal.summary ?? cal.id}" (${cal.id}):`,
        r.reason
      );
    }
  }

  // Deduplicar pelo iCalUID — com showHiddenInvitations:true o mesmo convite pode
  // aparecer em múltiplos calendários (ex.: original + cópia sombra no calendário pessoal).
  // O status RSVP do usuário é refletido com mais precisão na cópia sombra do calendário
  // pessoal do que na cópia do calendário compartilhado, então priorizamos pelo status
  // mais específico: declined > tentative > accepted > needsAction > ausente.
  const rsvpPriority: Record<string, number> = {
    declined: 4, tentative: 3, accepted: 2, needsAction: 1,
  };
  const selfStatus = (item: RawItem) => {
    const status = item.event.attendees?.find((a) => a.self)?.responseStatus ?? "";
    return rsvpPriority[status] ?? 0;
  };
  // A chave é série + ocorrência: as ocorrências de uma série recorrente
  // compartilham o MESMO iCalUID (verificado na API). Só pelo iCalUID, a
  // listagem guardava uma ocorrência por série na janela — um evento diário
  // aparecia uma vez na semana. A mesma ocorrência em duas agendas tem o mesmo
  // `originalStartTime`, então continua sendo deduplicada.
  const seenUIDs = new Map<string, RawItem>();
  const tasks: FlowTask[] = [];
  for (const item of allRaw) {
    const uid = item.event.iCalUID;
    if (!uid) {
      tasks.push(mapEvent(item.event, item.calId, item.calName, item.calColor, masterCodeMap));
      continue;
    }
    const ocorrencia =
      item.event.originalStartTime?.dateTime ??
      item.event.originalStartTime?.date ??
      item.event.start?.dateTime ??
      item.event.start?.date ??
      "";
    // Normaliza o instante: a mesma ocorrência pode vir com offsets diferentes
    // em agendas de fusos diferentes.
    const instante = ocorrencia.length > 10 ? String(new Date(ocorrencia).getTime()) : ocorrencia;
    const chave = `${uid}|${instante}`;
    const existing = seenUIDs.get(chave);
    if (!existing || selfStatus(item) > selfStatus(existing)) {
      seenUIDs.set(chave, item);
    }
  }
  seenUIDs.forEach((item) => {
    tasks.push(mapEvent(item.event, item.calId, item.calName, item.calColor, masterCodeMap));
  });

  return tasks.sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
}

export async function getEventsForDay(
  accessToken: string,
  date: Date,
  timeZone: string
): Promise<FlowTask[]> {
  const dayKey = getDateKeyInTimeZone(date, timeZone);
  return getEventsForDateKey(accessToken, dayKey, timeZone);
}

export async function getEventsForDateKey(
  accessToken: string,
  dateKey: string,
  timeZone: string,
  options?: { writableOnly?: boolean }
): Promise<FlowTask[]> {
  const { startUtc, endUtc } = getUtcRangeForDateKey(dateKey, timeZone);
  return fetchAllCalendarsEvents(accessToken, startUtc, endUtc, timeZone, {
    writableOnly: options?.writableOnly,
  });
}

export async function getEventsInRange(
  accessToken: string,
  startDate: Date,
  endDate: Date,
  timeZone: string,
  options?: { q?: string; maxResults?: number }
): Promise<FlowTask[]> {
  return fetchAllCalendarsEvents(accessToken, startDate, endDate, timeZone, options);
}

export async function createEvent(
  accessToken: string,
  input: CreateTaskInput,
  timeZone: string
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const calendarId = input.calendarId ?? "primary";
  // Evento de dia inteiro: o Google espera `date` (sem hora), com fim exclusivo.
  const diaInteiro = /^\d{4}-\d{2}-\d{2}$/.test(input.startTime);
  const requestBody: calendar_v3.Schema$Event = {
    summary: input.title,
    description: input.description,
    location: input.location?.trim() || undefined,
    start: diaInteiro ? { date: input.startTime } : { dateTime: input.startTime, timeZone },
    end: diaInteiro ? { date: input.endTime } : { dateTime: input.endTime, timeZone },
    recurrence: input.recurrence?.length ? input.recurrence : undefined,
  };

  if (input.isImportant) {
    requestBody.colorId = "5";
    requestBody.extendedProperties = {
      private: { flowImportant: "true", flowOriginalImportantColorId: "" },
    };
  }

  const extraPrivate: Record<string, string> = { flowOrigem: "flow" };
  if (input.isDelegable) extraPrivate.flowDelegable = "true";
  if (input.delegateTo?.email || input.delegateTo?.name) {
    Object.assign(extraPrivate, writeDelegate(input.delegateTo));
    rememberDelegateName(input.delegateTo?.name);
  }
  if (input.category) extraPrivate.flowCategory = input.category;
  if (input.pillar) extraPrivate.flowPillar = input.pillar;
  if (input.reminderMinutes !== undefined) {
    extraPrivate.flowReminderMinutes = serializeReminder(input.reminderMinutes)!;
  }
  if (Object.keys(extraPrivate).length > 0) {
    requestBody.extendedProperties = {
      private: { ...(requestBody.extendedProperties?.private ?? {}), ...extraPrivate },
    };
  }

  if (input.attendees?.length) {
    requestBody.attendees = input.attendees.map((email) => ({ email }));
  }

  const { data } = await calendar.events.insert({ calendarId, requestBody });
  return mapEvent(data, calendarId);
}

export interface FrequentAttendee {
  email: string;
  name?: string;
  count: number;
}

/** Convidados mais frequentes nos últimos 12 meses (+30 dias futuros), pra sugerir ao criar/editar evento. */
export async function getFrequentAttendees(accessToken: string): Promise<FrequentAttendee[]> {
  const calendar = getClient(accessToken);
  const calendarItems = (await listCalendarEntries(calendar, "writer")).filter((c) => Boolean(c.id));

  const now = Date.now();
  const timeMin = new Date(now - 365 * 24 * 60 * 60 * 1000).toISOString();
  const timeMax = new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString();

  const results = await Promise.allSettled(
    calendarItems.map((cal) =>
      calendar.events.list({
        calendarId: cal.id!,
        timeMin,
        timeMax,
        singleEvents: true,
        maxResults: 250,
        orderBy: "startTime",
      })
    )
  );

  const counts = new Map<string, { name?: string; count: number }>();
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    for (const event of r.value.data.items ?? []) {
      for (const att of event.attendees ?? []) {
        if (att.self || att.resource || !att.email) continue;
        const email = att.email.toLowerCase();
        const existing = counts.get(email);
        counts.set(email, { name: att.displayName ?? existing?.name, count: (existing?.count ?? 0) + 1 });
      }
    }
  }

  return Array.from(counts.entries())
    .map(([email, v]) => ({ email, name: v.name, count: v.count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20);
}

export async function listWritableCalendars(accessToken: string): Promise<CalendarOption[]> {
  const calendar = getClient(accessToken);
  const { data } = await calendar.calendarList.list({
    minAccessRole: "writer",
  });

  return (data.items ?? [])
    .filter((cal) => !!cal.id)
    .map((cal) => ({
      id: cal.id!,
      name: cal.summary ?? "Sem nome",
      bgColor: CALENDAR_COLOR_OVERRIDES[cal.summary ?? ""] ?? cal.backgroundColor ?? undefined,
    }));
}

/**
 * Todas as agendas visíveis pelo token — inclui as compartilhadas só como leitor.
 * A API da secretária é de leitura, então precisa enxergar tudo que o token vê.
 */
export async function listReadableCalendars(accessToken: string): Promise<CalendarOption[]> {
  const calendar = getClient(accessToken);
  const entries = await listCalendarEntries(calendar, "reader");
  return entries
    .filter((cal) => !!cal.id)
    .map((cal) => ({
      id: cal.id!,
      name: cal.summary ?? "Sem nome",
      bgColor: CALENDAR_COLOR_OVERRIDES[cal.summary ?? ""] ?? cal.backgroundColor ?? undefined,
    }));
}

/**
 * Eventos que mudaram desde `desde` em todas as agendas visíveis.
 *
 * Usa `updatedMin` + `orderBy: "updated"`: o Google devolve só o que foi
 * criado ou modificado depois do instante — é o que separa "chegou evento
 * novo" de "evento que já existia".
 *
 * Atenção: mesmo com `singleEvents: false`, o Google devolve as *ocorrências*
 * de séries recorrentes (cada uma com id próprio). O `iCalUID` é o mesmo da
 * série inteira, e é ele que o monitor usa como identidade.
 */
export async function listarEventosModificados(
  accessToken: string,
  desde: Date
): Promise<EventoChegada[]> {
  const calendar = getClient(accessToken);
  const entries = await listCalendarEntries(calendar, "reader");
  const desdeIso = desde.toISOString();
  const eventos: EventoChegada[] = [];

  for (const cal of entries) {
    if (!cal.id) continue;
    let pageToken: string | undefined;
    do {
      const { data } = await calendar.events.list({
        calendarId: cal.id,
        updatedMin: desdeIso,
        singleEvents: false,
        showHiddenInvitations: true,
        maxResults: 250,
        orderBy: "updated",
        pageToken,
      });
      for (const event of data.items ?? []) {
        eventos.push(mapearChegada(event, cal.id, cal.summary ?? "Sem nome", cal.primary === true));
      }
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
  }

  return eventos;
}

/** Converte o evento cru do Google no formato enxuto do monitor. */
function mapearChegada(
  event: calendar_v3.Schema$Event,
  agendaId: string,
  agendaNome: string,
  agendaPessoal: boolean
): EventoChegada {
  const participantes = (event.attendees ?? []).map((att) => ({
    email: att.email ?? undefined,
    nome: att.displayName ?? undefined,
    responseStatus: att.responseStatus ?? undefined,
    self: att.self === true,
    organizador: att.organizer === true,
  }));

  // O `organizer.displayName` nem sempre vem preenchido. Quando falta, o
  // participante marcado com `organizer: true` costuma ter o nome — é a
  // mesma pessoa, com o nome preenchido.
  const nomeDoOrganizador =
    event.organizer?.displayName ??
    participantes.find((p) => p.organizador)?.nome ??
    participantes.find((p) => p.email === event.organizer?.email)?.nome;

  return {
    id: event.id ?? "",
    iCalUid: event.iCalUID ?? undefined,
    summary: event.summary ?? "Sem título",
    inicio: event.start?.dateTime ?? event.start?.date ?? "",
    fim: event.end?.dateTime ?? event.end?.date ?? "",
    diaInteiro: !event.start?.dateTime,
    status: event.status ?? undefined,
    organizerEmail: event.organizer?.email ?? undefined,
    organizerNome: nomeDoOrganizador,
    organizerEhUsuario: event.organizer?.self === true,
    flowOrigem: event.extendedProperties?.private?.["flowOrigem"] ?? undefined,
    marcadoresFlow: Object.keys(event.extendedProperties?.private ?? {}).filter((k) =>
      k.startsWith("flow")
    ),
    participantes,
    agendaId,
    agendaNome,
    agendaPessoal,
  };
}

/**
 * Convites — eventos onde o usuário é participante, em qualquer estado de
 * resposta.
 *
 * É uma consulta diferente da varredura de modificações: aqui o critério
 * é o **estado do convite**, não "o que mudou". É o que pega os convites
 * que já existiam antes do primeiro registro do monitor (o bootstrap não
 * pode avisar o histórico inteiro, mas um convite em aberto é a única
 * coisa da agenda que exige resposta).
 *
 * Traz tanto os pendentes (`needsAction`) quanto os já respondidos: os
 * respondidos servem pra liberar a série no registro de avisos — assim, um
 * re-convite (o Felipe responde e depois é convidado de novo) avisa de
 * novo, em vez de ficar silencioso pra sempre.
 *
 * A janela é por data do evento (não por data de modificação), e as
 * instâncias recorrentes vêm expandidas — cada ocorrência é um convite
 * distinto, e o agrupamento por `iCalUID` no monitor cuida do resto.
 */
export async function listarConvites(
  accessToken: string,
  emailUsuario: string,
  timeMin: Date,
  timeMax: Date
): Promise<EventoChegada[]> {
  const calendar = getClient(accessToken);
  const entries = await listCalendarEntries(calendar, "reader");
  const alvo = emailUsuario.trim().toLowerCase();
  const convites: EventoChegada[] = [];

  for (const cal of entries) {
    if (!cal.id) continue;
    let pageToken: string | undefined;
    do {
      const { data } = await calendar.events.list({
        calendarId: cal.id,
        timeMin: timeMin.toISOString(),
        timeMax: timeMax.toISOString(),
        singleEvents: true,
        showHiddenInvitations: true,
        maxResults: 250,
        orderBy: "startTime",
        pageToken,
      });
      for (const event of data.items ?? []) {
        const participante = (event.attendees ?? []).find(
          (att) => (att.email ?? "").trim().toLowerCase() === alvo
        );
        if (!participante) continue;
        convites.push(
          mapearChegada(event, cal.id, cal.summary ?? "Sem nome", cal.primary === true)
        );
      }
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
  }

  return convites;
}

/**
 * Todos os eventos de todas as agendas visíveis, sem filtro de data.
 *
 * Usado no bootstrap do monitor de chegadas: registra o estado atual da
 * agenda como "já visto", pra não disparar uma avalanche de avisos com o
 * histórico inteiro. Também é o que garante que um evento antigo mexido
 * pela migração noturna não seja reportado como novo.
 */
export async function listarTodosEventos(accessToken: string): Promise<EventoChegada[]> {
  const calendar = getClient(accessToken);
  const entries = await listCalendarEntries(calendar, "reader");
  const eventos: EventoChegada[] = [];

  for (const cal of entries) {
    if (!cal.id) continue;
    let pageToken: string | undefined;
    do {
      const { data } = await calendar.events.list({
        calendarId: cal.id,
        singleEvents: false,
        showHiddenInvitations: true,
        maxResults: 250,
        pageToken,
      });
      for (const event of data.items ?? []) {
        eventos.push(mapearChegada(event, cal.id, cal.summary ?? "Sem nome", cal.primary === true));
      }
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
  }

  return eventos;
}

/**
 * E-mail da conta dona do token.
 *
 * O `AUTH_USER_EMAIL` é a fonte oficial, mas pode não estar configurado. O
 * id da agenda `primary` é o próprio e-mail da conta no Google — então
 * ele serve de fallback confiável.
 */
export async function listarEmailDoUsuario(accessToken: string): Promise<string | undefined> {
  const calendar = getClient(accessToken);
  const entries = await listCalendarEntries(calendar, "reader");
  const principal = entries.find((cal) => cal.primary && cal.id);
  return principal?.id?.includes("@") ? principal.id : undefined;
}

/**
 * Procura um evento por id em todas as agendas visíveis. O id do Google não
 * carrega a agenda, então só dá pra descobrir testando agenda por agenda.
 */
export async function getEventFromAnyCalendar(
  accessToken: string,
  eventId: string
): Promise<FlowTask | null> {
  const calendar = getClient(accessToken);
  const entries = await listCalendarEntries(calendar, "reader");
  const candidates = entries.filter((cal) => !!cal.id);

  // Paralelo: buscar agenda por agenda em série custava dezenas de segundos.
  const results = await Promise.allSettled(
    candidates.map(async (entry) => {
      const { data } = await calendar.events.get({ calendarId: entry.id!, eventId });
      if (!data) return null;
      return mapEvent(
        data,
        entry.id!,
        entry.summary ?? "",
        CALENDAR_COLOR_OVERRIDES[entry.summary ?? ""] ?? entry.backgroundColor ?? "#4285f4"
      );
    })
  );

  for (const result of results) {
    if (result.status === "fulfilled" && result.value) return result.value;
  }
  return null;
}

/** Data crua "YYYY-MM-DD" — o formato que o Google usa pra evento de dia inteiro. */
function ehDataISO(valor: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(valor.trim());
}

/**
 * Monta o par start/end no formato que o Google espera.
 *
 * Evento de dia inteiro usa `date` (data crua, sem hora); com horário, usa
 * `dateTime` + `timeZone`. Mandar `dateTime` pra um evento de dia inteiro (ou
 * o contrário) é recusado pelo Google com "Invalid start time.".
 *
 * O formato é definido pelo **início**: o fim acompanha. Um dia inteiro tem
 * fim exclusivo (dia seguinte).
 */
function montarStartEnd(
  inicio: string,
  fim: string,
  timeZone: string
): { start: calendar_v3.Schema$EventDateTime; end: calendar_v3.Schema$EventDateTime } {
  if (ehDataISO(inicio)) {
    return {
      start: { date: inicio.trim() },
      end: ehDataISO(fim) ? { date: fim.trim() } : { date: shiftDateKey(inicio.trim(), 1) },
    };
  }
  return { start: { dateTime: inicio, timeZone }, end: { dateTime: fim, timeZone } };
}

/**
 * O Google recusa PATCH que troca o formato do evento (dia inteiro ↔ horário
 * fixo) com 400 "Invalid start time." / "Invalid end time." — o corpo do
 * patch entra em conflito com o `start.date`/`end.date` que já estão gravados.
 */
function ehErroDeFormato(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as {
    message?: string;
    errors?: { message?: string }[];
    response?: { data?: { error?: { message?: string; errors?: { message?: string }[] } } };
  };
  const candidatos = [
    e.response?.data?.error?.message,
    e.response?.data?.error?.errors?.[0]?.message,
    e.errors?.[0]?.message,
    e.message,
  ];
  return candidatos.some(
    (msg) => typeof msg === "string" && /invalid (start|end) time/i.test(msg)
  );
}

export async function updateEvent(
  accessToken: string,
  eventId: string,
  updates: UpdateTaskInput,
  timeZone: string,
  calendarId = "primary",
  scope: "this" | "thisAndFollowing" | "all" = "this"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  // Uma instância isolada não pode carregar RRULE própria — mudar o padrão de
  // repetição sempre precisa atingir a master (no mínimo "todos os eventos").
  if (updates.recurrence !== undefined && scope === "this") {
    scope = "all";
  }

  function buildRequestBody(startISO?: string, endISO?: string): calendar_v3.Schema$Event {
    const body: calendar_v3.Schema$Event = {};
    if (updates.title !== undefined) body.summary = updates.title;
    if (updates.description !== undefined) body.description = updates.description;
    // Location vazia limpa o campo no Google — por isso não vira undefined.
    if (updates.location !== undefined) body.location = updates.location.trim();
    // Evento de dia inteiro usa `date` (sem hora); com horário, `dateTime`.
    // Enviar `dateTime` pra um evento de dia inteiro (ou o contrário) é
    // recusado pelo Google — ver `montarStartEnd`.
    if (startISO !== undefined && endISO !== undefined) {
      Object.assign(body, montarStartEnd(startISO, endISO, timeZone));
    } else if (startISO !== undefined) {
      body.start = ehDataISO(startISO) ? { date: startISO.trim() } : { dateTime: startISO, timeZone };
    } else if (endISO !== undefined) {
      body.end = ehDataISO(endISO) ? { date: endISO.trim() } : { dateTime: endISO, timeZone };
    }
    if (updates.attendees !== undefined) body.attendees = updates.attendees.map((email) => ({ email }));
    if (updates.recurrence !== undefined) body.recurrence = updates.recurrence;
    return body;
  }

  /**
   * Aplica o patch principal e, se houver, grava o lembrete num patch separado.
   * Separado porque o patch do Google substitui o extendedProperties.private inteiro —
   * o lembrete precisa ser gravado com merge, sem apagar as outras marcações.
   */
  async function patchAndMap(
    targetId: string,
    requestBody: calendar_v3.Schema$Event
  ): Promise<FlowTask> {
    let data: calendar_v3.Schema$Event;

    try {
      ({ data } = await calendar.events.patch({ calendarId, eventId: targetId, requestBody }));
    } catch (err) {
      // O Google **recusa** PATCH que troca o formato do evento (dia inteiro ↔
      // horário fixo) com "Invalid start time." — não dá pra converter por
      // patch parcial. A conversão exige PUT, que substitui o evento inteiro,
      // então o corpo atual precisa ser reenviado junto.
      if (!ehErroDeFormato(err)) throw err;

      const { data: atual } = await calendar.events.get({ calendarId, eventId: targetId });
      ({ data } = await calendar.events.update({
        calendarId,
        eventId: targetId,
        requestBody: { ...atual, ...requestBody },
      }));
    }

    return aplicarLembrete(targetId, data);
  }

  /** Grava o lembrete num patch separado (merge do extendedProperties.private). */
  async function aplicarLembrete(
    targetId: string,
    data: calendar_v3.Schema$Event
  ): Promise<FlowTask> {
    if (updates.reminderMinutes === undefined) return mapEvent(data, calendarId);
    const patched = await patchPrivateProps(calendar, calendarId, targetId, {
      flowReminderMinutes: serializeReminder(updates.reminderMinutes)!,
    });
    return mapEvent(patched, calendarId);
  }

  if (updates.removeRecurrence) {
    const { data: instance } = await calendar.events.get({ calendarId, eventId });
    const masterId = instance.recurringEventId ?? eventId;
    const { data: master } = await calendar.events.get({ calendarId, eventId: masterId });
    exigirOrganizador(master, "encerrar a repetição");
    const originalStart =
      instance.originalStartTime?.dateTime ??
      instance.originalStartTime?.date ??
      instance.start?.dateTime ??
      instance.start?.date;

    if (originalStart && master.recurrence?.length) {
      // UNTIL inclusivo no início desta ocorrência — ela vira a última da série,
      // preservando as ocorrências passadas (e seu histórico de conclusão)
      const pad = (n: number) => String(n).padStart(2, "0");
      const cutoff = new Date(originalStart);
      const untilUtc =
        `${cutoff.getUTCFullYear()}${pad(cutoff.getUTCMonth() + 1)}${pad(cutoff.getUTCDate())}` +
        `T${pad(cutoff.getUTCHours())}${pad(cutoff.getUTCMinutes())}${pad(cutoff.getUTCSeconds())}Z`;
      const truncatedRecurrence = master.recurrence.map((line) => {
        if (line.startsWith("RRULE:")) {
          return "RRULE:" + line
            .slice(6)
            .split(";")
            .filter((p) => !p.startsWith("UNTIL=") && !p.startsWith("COUNT="))
            .concat(`UNTIL=${untilUtc}`)
            .join(";");
        }
        return line;
      });
      await calendar.events.patch({ calendarId, eventId: masterId, requestBody: { recurrence: truncatedRecurrence } });
    }

    const requestBody = buildRequestBody(updates.startTime, updates.endTime);
    return patchAndMap(eventId, requestBody);
  }

  if (scope === "this") {
    const requestBody = buildRequestBody(updates.startTime, updates.endTime);
    return patchAndMap(eventId, requestBody);
  }

  const { data: instance } = await calendar.events.get({ calendarId, eventId });
  const masterId = instance.recurringEventId ?? eventId;

  if (scope === "all") {
    if (updates.recurrence !== undefined) {
      const master = masterId === eventId ? instance : (await calendar.events.get({ calendarId, eventId: masterId })).data;
      exigirOrganizador(master, "mudar a repetição");
    }
    const requestBody = buildRequestBody(updates.startTime, updates.endTime);
    return patchAndMap(masterId, requestBody);
  }

  // thisAndFollowing
  const { data: master } = await calendar.events.get({ calendarId, eventId: masterId });
  // Dividir a série exige truncar a RRULE do mestre — convidado não consegue.
  exigirOrganizador(master, "alterar \"esta e as seguintes\"");
  const originalStart =
    instance.originalStartTime?.dateTime ??
    instance.originalStartTime?.date ??
    instance.start?.dateTime ??
    instance.start?.date;

  if (!originalStart) {
    const requestBody = buildRequestBody(updates.startTime, updates.endTime);
    return patchAndMap(eventId, requestBody);
  }

  const masterStart = master.start?.dateTime ?? master.start?.date ?? "";
  if (masterStart && new Date(originalStart) <= new Date(masterStart)) {
    // editing from the first occurrence — just patch master
    const requestBody = buildRequestBody(updates.startTime, updates.endTime);
    return patchAndMap(masterId, requestBody);
  }

  // Truncate master RRULE at originalStart - 1s
  const pad = (n: number) => String(n).padStart(2, "0");
  const cutoffMs = new Date(originalStart).getTime() - 1000;
  const cutoffDate = new Date(cutoffMs);
  const untilUtc =
    `${cutoffDate.getUTCFullYear()}${pad(cutoffDate.getUTCMonth() + 1)}${pad(cutoffDate.getUTCDate())}` +
    `T${pad(cutoffDate.getUTCHours())}${pad(cutoffDate.getUTCMinutes())}${pad(cutoffDate.getUTCSeconds())}Z`;

  const truncatedRecurrence = (master.recurrence ?? []).map((line) => {
    if (line.startsWith("RRULE:")) {
      return "RRULE:" + line
        .slice(6)
        .split(";")
        .filter((p) => !p.startsWith("UNTIL=") && !p.startsWith("COUNT="))
        .concat(`UNTIL=${untilUtc}`)
        .join(";");
    }
    return line;
  });
  await calendar.events.patch({ calendarId, eventId: masterId, requestBody: { recurrence: truncatedRecurrence } });

  // RRULE da série nova: mantém o UNTIL original (se havia) e recalcula o
  // COUNT — ele é relativo ao DTSTART, então a série nova leva só as
  // ocorrências que faltam. Antes os dois eram descartados e a série nova
  // virava infinita.
  const totalCount = rruleCount(master.recurrence);
  let countRestante: number | undefined;
  if (totalCount !== undefined) {
    const jaPassaram = await contarOcorrenciasAte(
      calendar,
      masterId,
      calendarId,
      master.start?.dateTime ?? master.start?.date ?? originalStart,
      originalStart
    );
    countRestante = Math.max(1, totalCount - jaPassaram);
  }
  const originalRRule = (master.recurrence ?? []).map((line) => {
    if (line.startsWith("RRULE:")) {
      const partes = line.slice(6).split(";").filter((p) => !p.startsWith("COUNT="));
      if (countRestante !== undefined) partes.push(`COUNT=${countRestante}`);
      return "RRULE:" + partes.join(";");
    }
    return line;
  });

  // Duration from original series
  const masterEhDiaInteiro = !master.start?.dateTime;
  const masterStartMs = new Date(master.start?.dateTime ?? master.start?.date ?? originalStart).getTime();
  const masterEndMs = new Date(master.end?.dateTime ?? master.end?.date ?? originalStart).getTime();
  const durationMs = masterEndMs - masterStartMs;

  // A nova série nasce no formato pedido (dia inteiro ou com horário).
  const novoComecaEmData = updates.startTime !== undefined
    ? ehDataISO(updates.startTime)
    : masterEhDiaInteiro;

  const newStart = updates.startTime ?? instance.start?.dateTime ?? originalStart;
  const newEnd = updates.endTime ?? (() => {
    // Dia inteiro: o fim é exclusivo (dia seguinte), em data crua.
    if (novoComecaEmData) return shiftDateKey(newStart, 1);
    const d = new Date(new Date(newStart).getTime() + durationMs);
    return d.toISOString();
  })();

  const newEventBody: calendar_v3.Schema$Event = {
    summary: updates.title !== undefined ? updates.title : (master.summary ?? ""),
    // A série nova nasce no mesmo formato da original: dia inteiro (`date`)
    // ou horário (`dateTime`).
    ...montarStartEnd(newStart, newEnd, timeZone),
    recurrence: updates.recurrence ?? originalRRule,
    attendees: updates.attendees !== undefined
      ? updates.attendees.map((email) => ({ email }))
      : (master.attendees ?? undefined),
    extendedProperties: updates.reminderMinutes !== undefined
      ? {
          private: {
            ...(master.extendedProperties?.private ?? {}),
            flowReminderMinutes: serializeReminder(updates.reminderMinutes)!,
          },
        }
      : master.extendedProperties,
  };
  if (updates.description !== undefined) {
    newEventBody.description = updates.description;
  } else if (master.description) {
    newEventBody.description = master.description;
  }

  const { data: newEvent } = await calendar.events.insert({ calendarId, requestBody: newEventBody });
  return mapEvent(newEvent, calendarId);
}

export async function markEventComplete(
  accessToken: string,
  eventId: string,
  calendarId = "primary",
  scope: "this" | "thisAndFollowing" | "all" = "this"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);

  if (scope === "thisAndFollowing") {
    const { data: instance } = await calendar.events.get({ calendarId, eventId });
    const masterId = instance.recurringEventId ?? eventId;
    const originalStart =
      instance.originalStartTime?.dateTime ??
      instance.originalStartTime?.date ??
      instance.start?.dateTime ??
      instance.start?.date;

    if (originalStart) {
      const { data: master } = await calendar.events.get({ calendarId, eventId: masterId });
      const masterStart = master.start?.dateTime ?? master.start?.date ?? "";
      const isFirstOrBefore = masterStart && new Date(originalStart) <= new Date(masterStart);

      if (!isFirstOrBefore) {
        // Truncar RRULE: UNTIL = originalStart (inclusive — esta instância continua existindo)
        const untilDate = new Date(originalStart);
        const pad = (n: number) => String(n).padStart(2, "0");
        const untilUtc =
          `${untilDate.getUTCFullYear()}${pad(untilDate.getUTCMonth() + 1)}${pad(untilDate.getUTCDate())}` +
          `T${pad(untilDate.getUTCHours())}${pad(untilDate.getUTCMinutes())}${pad(untilDate.getUTCSeconds())}Z`;

        const recurrence = (master.recurrence ?? []).map((line) => {
          if (line.startsWith("RRULE:")) {
            return "RRULE:" + line
              .slice(6)
              .split(";")
              .filter((p) => !p.startsWith("UNTIL=") && !p.startsWith("COUNT="))
              .concat(`UNTIL=${untilUtc}`)
              .join(";");
          }
          return line;
        });
        await calendar.events.patch({ calendarId, eventId: masterId, requestBody: { recurrence } });
      }
    }
    // Marcar esta instância como concluída
  }

  if (scope === "all") {
    const { data: instance } = await calendar.events.get({ calendarId, eventId });
    const masterId = instance.recurringEventId ?? eventId;
    const originalStart =
      instance.originalStartTime?.dateTime ??
      instance.originalStartTime?.date ??
      instance.start?.dateTime ??
      instance.start?.date;

    // Truncar RRULE no master com UNTIL = originalStart - 1s (esta instância é a última)
    // e marcar o master como concluído (todas as instâncias herdam via extendedProperties)
    const { data: master } = await calendar.events.get({ calendarId, eventId: masterId });
    const masterOriginalColorId =
      master.colorId && master.colorId !== COMPLETE_COLOR_ID ? master.colorId : "";

    let recurrence = master.recurrence;
    if (originalStart) {
      const cutoffMs = new Date(originalStart).getTime() - 1000;
      const cutoffDate = new Date(cutoffMs);
      const pad = (n: number) => String(n).padStart(2, "0");
      const untilUtc =
        `${cutoffDate.getUTCFullYear()}${pad(cutoffDate.getUTCMonth() + 1)}${pad(cutoffDate.getUTCDate())}` +
        `T${pad(cutoffDate.getUTCHours())}${pad(cutoffDate.getUTCMinutes())}${pad(cutoffDate.getUTCSeconds())}Z`;

      recurrence = (master.recurrence ?? []).map((line) => {
        if (line.startsWith("RRULE:")) {
          return "RRULE:" + line
            .slice(6)
            .split(";")
            .filter((p) => !p.startsWith("UNTIL=") && !p.startsWith("COUNT="))
            .concat(`UNTIL=${untilUtc}`)
            .join(";");
        }
        return line;
      });
    }

    const masterPatch: Record<string, unknown> = {
      colorId: COMPLETE_COLOR_ID,
      extendedProperties: {
        private: {
          flowCompleted: "true",
          flowOriginalColorId: masterOriginalColorId,
          flowCompletedAt: new Date().toISOString(),
        },
      },
    };
    if (recurrence) masterPatch.recurrence = recurrence;
    const { data } = await calendar.events.patch({ calendarId, eventId: masterId, requestBody: masterPatch });
    return mapEvent(data, calendarId);
  }

  // scope === "this" (ou pós-truncate de "thisAndFollowing"): marcar instância
  const { data: current } = await calendar.events.get({ calendarId, eventId });
  // Salva a cor original apenas se não for já a cor de "completo"
  const originalColorId =
    current.colorId && current.colorId !== COMPLETE_COLOR_ID ? current.colorId : "";
  const { data } = await calendar.events.patch({
    calendarId,
    eventId,
    requestBody: {
      colorId: COMPLETE_COLOR_ID,
      extendedProperties: {
        private: {
          flowCompleted: "true",
          flowOriginalColorId: originalColorId,
          flowCompletedAt: new Date().toISOString(),
        },
      },
    },
  });
  return mapEvent(data, calendarId);
}

export async function markEventIncomplete(
  accessToken: string,
  eventId: string,
  calendarId = "primary"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const { data: current } = await calendar.events.get({ calendarId, eventId });
  // Restaura a cor que o evento tinha antes de ser marcado como concluído
  const restoredColorId =
    current.extendedProperties?.private?.["flowOriginalColorId"] || null;
  const { data } = await calendar.events.patch({
    calendarId,
    eventId,
    requestBody: {
      colorId: restoredColorId,
      extendedProperties: {
        private: {
          flowCompleted: "false",
          flowOriginalColorId: "",
          flowCompletedAt: "",
        },
      },
    },
  });
  return mapEvent(data, calendarId);
}

async function resolveEventId(
  calendar: ReturnType<typeof getClient>,
  eventId: string,
  calendarId: string,
  scope: "this" | "all"
): Promise<string> {
  if (scope === "this") return eventId;
  const { data: instance } = await calendar.events.get({ calendarId, eventId });
  return instance.recurringEventId ?? eventId;
}

/**
 * Aplica mudanças no extendedProperties.private preservando as demais chaves.
 * O patch do Google faz merge do mapa e apaga a chave quando o valor é null —
 * reenviamos o mapa inteiro pra não depender do comportamento de merge.
 */
async function patchPrivateProps(
  calendar: ReturnType<typeof getClient>,
  calendarId: string,
  eventId: string,
  changes: Record<string, string | null> | ((current: calendar_v3.Schema$Event) => Record<string, string | null>),
  buildExtraBody?: (current: calendar_v3.Schema$Event) => calendar_v3.Schema$Event | undefined
): Promise<calendar_v3.Schema$Event> {
  const { data: current } = await calendar.events.get({ calendarId, eventId });
  const resolved = typeof changes === "function" ? changes(current) : changes;
  const privateBody: Record<string, string> = { ...(current.extendedProperties?.private ?? {}) };
  for (const [key, value] of Object.entries(resolved)) {
    // null = o Google remove a chave. O cast é só pra caber no tipo do schema.
    privateBody[key] = value as unknown as string;
  }
  const extra = buildExtraBody?.(current) ?? {};
  const { data } = await calendar.events.patch({
    calendarId,
    eventId,
    requestBody: { ...extra, extendedProperties: { private: privateBody } },
  });
  return data;
}

export async function markEventImportant(
  accessToken: string,
  eventId: string,
  calendarId = "primary",
  scope: "this" | "all" = "this"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const targetId = await resolveEventId(calendar, eventId, calendarId, scope);
  const data = await patchPrivateProps(
    calendar,
    calendarId,
    targetId,
    (current) => ({
      flowImportant: "true",
      flowOriginalImportantColorId:
        current.colorId && current.colorId !== IMPORTANT_COLOR_ID ? current.colorId : "",
    }),
    () => ({ colorId: IMPORTANT_COLOR_ID })
  );
  return mapEvent(data, calendarId);
}

export async function markEventUnimportant(
  accessToken: string,
  eventId: string,
  calendarId = "primary",
  scope: "this" | "all" = "this"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const targetId = await resolveEventId(calendar, eventId, calendarId, scope);
  const data = await patchPrivateProps(
    calendar,
    calendarId,
    targetId,
    { flowImportant: "false", flowOriginalImportantColorId: "" },
    (current) => ({
      colorId: current.extendedProperties?.private?.["flowOriginalImportantColorId"] || null,
    })
  );
  return mapEvent(data, calendarId);
}

export async function markEventDelegable(
  accessToken: string,
  eventId: string,
  calendarId = "primary",
  scope: "this" | "all" = "this"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const targetId = await resolveEventId(calendar, eventId, calendarId, scope);
  const data = await patchPrivateProps(calendar, calendarId, targetId, { flowDelegable: "true" });
  return mapEvent(data, calendarId);
}

export async function markEventUndelegable(
  accessToken: string,
  eventId: string,
  calendarId = "primary",
  scope: "this" | "all" = "this"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const targetId = await resolveEventId(calendar, eventId, calendarId, scope);
  const data = await patchPrivateProps(calendar, calendarId, targetId, { flowDelegable: "false" });
  return mapEvent(data, calendarId);
}

/**
 * Define (ou remove) o responsável pela entrega do evento.
 * Faz GET antes do PATCH e mescla o private map existente: o patch do Google
 * substitui o mapa inteiro e apagaria as outras marcações do Flow.
 */
export async function setEventDelegate(
  accessToken: string,
  eventId: string,
  calendarId = "primary",
  delegate: TaskDelegate | null,
  scope: "this" | "all" = "this"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const targetId = await resolveEventId(calendar, eventId, calendarId, scope);
  const data = await patchPrivateProps(calendar, calendarId, targetId, {
    [DELEGATE_EMAIL_KEY]: delegate?.email?.trim().toLowerCase() || null,
    [DELEGATE_NAME_KEY]: delegate?.name?.trim() || null,
  });
  rememberDelegateName(delegate?.name);
  return mapEvent(data, calendarId);
}

export async function setEventCategory(
  accessToken: string,
  eventId: string,
  calendarId = "primary",
  category: "operational" | "strategic" | null,
  scope: "this" | "all" = "this"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const targetId = await resolveEventId(calendar, eventId, calendarId, scope);
  const data = await patchPrivateProps(calendar, calendarId, targetId, {
    flowCategory: category ?? "",
  });
  return mapEvent(data, calendarId);
}

export async function setEventPillar(
  accessToken: string,
  eventId: string,
  calendarId = "primary",
  pillar: Pillar | null,
  scope: "this" | "all" = "this"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const targetId = await resolveEventId(calendar, eventId, calendarId, scope);
  const data = await patchPrivateProps(calendar, calendarId, targetId, {
    flowPillar: pillar ?? "",
  });
  return mapEvent(data, calendarId);
}

/**
 * Copia um evento (não recorrente) para outra agenda.
 *
 * Existe porque o `events.move` do Google **não move uma ocorrência isolada
 * de uma série recorrente** — só a série inteira (mestre). Pra mover "esta
 * ocorrência", o caminho é copiar o evento e apagar a ocorrência da origem.
 */
export async function copyEventToCalendar(
  accessToken: string,
  eventId: string,
  fromCalendarId: string,
  toCalendarId: string,
  timeZone: string,
  destino?: { nome?: string; cor?: string }
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const { data: origem } = await calendar.events.get({ calendarId: fromCalendarId, eventId });

  const requestBody: calendar_v3.Schema$Event = {
    summary: origem.summary,
    description: origem.description,
    location: origem.location,
    start: origem.start?.dateTime
      ? { dateTime: origem.start.dateTime, timeZone }
      : origem.start?.date
        ? { date: origem.start.date }
        : undefined,
    end: origem.end?.dateTime
      ? { dateTime: origem.end.dateTime, timeZone }
      : origem.end?.date
        ? { date: origem.end.date }
        : undefined,
    attendees: origem.attendees?.map((a) => ({ email: a.email })),
    // As marcações do Flow (pilar, categoria, delegação, concluído) vivem no
    // `extendedProperties.private` — sem copiar, o evento movido perde a tag.
    extendedProperties: origem.extendedProperties
      ? { private: { ...(origem.extendedProperties.private ?? {}) } }
      : undefined,
  };

  const { data } = await calendar.events.insert({ calendarId: toCalendarId, requestBody });
  return mapEvent(data, toCalendarId, destino?.nome ?? "", destino?.cor ?? "#4285f4");
}

/** Lê o COUNT de uma RRULE (número de repetições da série). */
function rruleCount(recurrence: string[] | null | undefined): number | undefined {
  const linha = recurrence?.find((l) => l.trim().toUpperCase().startsWith("RRULE"));
  if (!linha) return undefined;
  const parte = linha.split(";").find((p) => p.trim().toUpperCase().startsWith("COUNT="));
  if (!parte) return undefined;
  const n = Number(parte.split("=")[1]);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Quantas ocorrências da série já passaram antes de `ate`.
 *
 * Necessário pra dividir uma série com `COUNT`: a parte que vai pra outra
 * agenda precisa de um COUNT menor (o mesmo número absoluto de repetições,
 * contadas a partir da nova data inicial).
 */
async function contarOcorrenciasAte(
  calendar: ReturnType<typeof getClient>,
  masterId: string,
  calendarId: string,
  inicio: string,
  ate: string
): Promise<number> {
  const { data } = await calendar.events.instances({
    calendarId,
    eventId: masterId,
    timeMin: inicio,
    // Folga de 1 min: o `timeMax` do Google é exclusivo e a ocorrência pode
    // começar exatamente em `ate`.
    timeMax: new Date(new Date(ate).getTime() + 60_000).toISOString(),
    maxResults: 2500,
  });
  const limite = new Date(ate).getTime();
  return (data.items ?? []).filter((ev) => {
    const inicioEv = ev.start?.dateTime ?? ev.start?.date;
    if (!inicioEv) return false;
    return new Date(inicioEv).getTime() < limite;
  }).length;
}

/**
 * Move um evento para outra agenda.
 *
 * O `events.move` do Google move só eventos inteiros: passar o id de uma
 * ocorrência isolada de série recorrente dá erro 400. Por isso os escopos:
 *
 * - "esta"    — move só a ocorrência: copia pra agenda de destino e apaga a
 *               ocorrência da origem.
 * - "seguintes" — divide a série: a parte anterior fica na origem, a partir
 *               desta ocorrência vai pra destino como série nova.
 * - "todas"   — move a série inteira (o `events.move` do mestre).
 */
export async function moverEventoParaAgenda(
  accessToken: string,
  eventId: string,
  fromCalendarId: string,
  toCalendarId: string,
  scope: "esta" | "seguintes" | "todas",
  destino?: { nome?: string; cor?: string },
  timeZone = "America/Sao_Paulo"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const { data: evento } = await calendar.events.get({ calendarId: fromCalendarId, eventId });

  const masterId = evento.recurringEventId;
  const ehOcorrencia = Boolean(masterId);
  const ehMestre = !ehOcorrencia && Boolean(evento.recurrence?.length);
  const ehSerie = ehOcorrencia || ehMestre;

  const estrategia = decidirEstrategiaMovimentacao({
    ehRecorrente: ehSerie,
    ehOcorrencia,
    ehMestre,
    escopo: scope,
  });

  // "mover" e "mover-serie": o `events.move` do Google. No caso da série, o
  // alvo é o mestre — passar o id da ocorrência dá erro 400.
  if (estrategia === "mover" || estrategia === "mover-serie") {
    const { data } = await calendar.events.move({
      calendarId: fromCalendarId,
      eventId: estrategia === "mover-serie" ? masterId ?? eventId : eventId,
      destination: toCalendarId,
    });
    return mapEvent(data, toCalendarId, destino?.nome ?? "", destino?.cor ?? "#4285f4");
  }

  // "copiar-e-apagar": só a ocorrência vai sozinha.
  if (estrategia === "copiar-e-apagar") {
    const copia = await copyEventToCalendar(
      accessToken,
      eventId,
      fromCalendarId,
      toCalendarId,
      timeZone,
      destino
    );
    await calendar.events.delete({ calendarId: fromCalendarId, eventId });
    return copia;
  }

  // "seguintes" — divide a série em dois.
  const { data: master } = await calendar.events.get({
    calendarId: fromCalendarId,
    eventId: masterId ?? eventId,
  });
  // Truncar a série de origem exige ser o organizador; como convidado o Google
  // ignora o UNTIL e a série ficaria duplicada nas duas agendas.
  exigirOrganizador(master, "dividir a série entre agendas");

  const originalStart =
    evento.originalStartTime?.dateTime ??
    evento.originalStartTime?.date ??
    evento.start?.dateTime ??
    evento.start?.date;
  if (!originalStart) {
    throw new Error("Não foi possível ler o início da ocorrência para dividir a série.");
  }

  // A série nova começa na ocorrência e mantém a duração original.
  const inicio = evento.start?.dateTime ?? evento.start?.date ?? originalStart;
  const fim = evento.end?.dateTime ?? evento.end?.date ?? inicio;
  const duracaoMs = new Date(fim).getTime() - new Date(inicio).getTime();

  // 1) Trunca a série de origem: só as ocorrências anteriores ficam.
  //    `COUNT` é relativo ao DTSTART — a série original mantém o COUNT
  //    (as ocorrências passadas já foram consumidas), mas ganha um UNTIL
  //    no corte. A UNTIL vence o COUNT, então o resultado é o esperado.
  const pad = (n: number) => String(n).padStart(2, "0");
  const cutoffMs = new Date(originalStart).getTime() - 1000;
  const cutoffDate = new Date(cutoffMs);
  const untilUtc =
    `${cutoffDate.getUTCFullYear()}${pad(cutoffDate.getUTCMonth() + 1)}${pad(cutoffDate.getUTCDate())}` +
    `T${pad(cutoffDate.getUTCHours())}${pad(cutoffDate.getUTCMinutes())}${pad(cutoffDate.getUTCSeconds())}Z`;

  const recurrenceTruncada = (master.recurrence ?? []).map((line) => {
    if (!line.startsWith("RRULE:")) return line;
    const partes = line
      .slice(6)
      .split(";")
      .filter((p) => !p.startsWith("UNTIL="))
      .concat(`UNTIL=${untilUtc}`);
    return "RRULE:" + partes.join(";");
  });

  if (master.recurrence?.length) {
    await calendar.events.patch({
      calendarId: fromCalendarId,
      eventId: masterId ?? eventId,
      requestBody: { recurrence: recurrenceTruncada },
    });
  }

  // 2) A parte que vai embora nasce como série nova na agenda de destino.
  //    O COUNT é relativo ao DTSTART: a série nova recomeça na ocorrência,
  //    então o COUNT tem que ser o número de ocorrências **que faltam**.
  const totalCount = rruleCount(master.recurrence);
  let countRestante: number | undefined;
  if (totalCount !== undefined) {
    const jaPassaram = await contarOcorrenciasAte(
      calendar,
      masterId ?? eventId,
      fromCalendarId,
      master.start?.dateTime ?? master.start?.date ?? originalStart,
      originalStart
    );
    countRestante = Math.max(0, totalCount - jaPassaram);
  }

  const recurrenceNova = (master.recurrence ?? []).map((line) => {
    if (!line.startsWith("RRULE:")) return line;
    const partes = line
      .slice(6)
      .split(";")
      .filter((p) => !p.startsWith("COUNT="));
    if (countRestante !== undefined) partes.push(`COUNT=${countRestante}`);
    return "RRULE:" + partes.join(";");
  });

  const novoInicio = new Date(inicio);
  const novoFim = new Date(novoInicio.getTime() + duracaoMs);
  const isDiaInteiro = !evento.start?.dateTime;

  const requestBody: calendar_v3.Schema$Event = {
    summary: evento.summary ?? master.summary ?? "",
    description: evento.description ?? master.description ?? undefined,
    location: evento.location ?? master.location ?? undefined,
    start: isDiaInteiro
      ? { date: evento.start?.date ?? originalStart }
      : { dateTime: novoInicio.toISOString(), timeZone },
    end: isDiaInteiro
      ? { date: evento.end?.date ?? originalStart }
      : { dateTime: novoFim.toISOString(), timeZone },
    recurrence: recurrenceNova.length ? recurrenceNova : undefined,
    attendees: evento.attendees?.map((a) => ({ email: a.email })),
    extendedProperties: master.extendedProperties
      ? { private: { ...(master.extendedProperties.private ?? {}) } }
      : undefined,
  };

  const { data: novaSerie } = await calendar.events.insert({
    calendarId: toCalendarId,
    requestBody,
  });
  return mapEvent(novaSerie, toCalendarId, destino?.nome ?? "", destino?.cor ?? "#4285f4");
}

/**
 * `organizer.self` = o organizador é o dono DESTA agenda. Sem organizer, a agenda
 * é a dona. Só o organizador consegue alterar a RRULE da série.
 */
function agendaOrganizaEvento(event: calendar_v3.Schema$Event): boolean {
  return !event.organizer || event.organizer.self === true;
}

/**
 * Pedido que só o organizador da série consegue cumprir (mudar/encerrar a
 * repetição, dividir a série). Como convidado, o Google responde 200 e ignora
 * — por isso o Flow recusa antes, em vez de reportar um sucesso que não houve.
 */
export class ErroAgendaConvidada extends Error {
  readonly codigo = "AgendaConvidada";
  constructor(acao: string) {
    super(
      `Esta agenda é só convidada do evento: só quem organizou pode ${acao}. ` +
        "Dá pra alterar só esta ocorrência, ou apagar a série inteira desta agenda."
    );
    this.name = "ErroAgendaConvidada";
  }
}

function exigirOrganizador(master: calendar_v3.Schema$Event, acao: string): void {
  if (!agendaOrganizaEvento(master)) throw new ErroAgendaConvidada(acao);
}

export async function deleteEvent(
  accessToken: string,
  eventId: string,
  calendarId = "primary",
  scope: "this" | "thisAndFollowing" | "all" = "this"
): Promise<void> {
  const calendar = getClient(accessToken);

  if (scope === "this") {
    await calendar.events.delete({ calendarId, eventId });
    return;
  }

  const { data: instance } = await calendar.events.get({ calendarId, eventId });
  const masterId = instance.recurringEventId ?? eventId;

  if (scope === "all") {
    await calendar.events.delete({ calendarId, eventId: masterId });
    return;
  }

  // thisAndFollowing: truncate the series at originalStartTime - 1s
  const { data: master } = await calendar.events.get({ calendarId, eventId: masterId });

  // Convidado não pode encurtar a série: o Google aceita o patch da RRULE e ignora
  // em silêncio. O que ele permite é tirar a série inteira desta agenda.
  if (!agendaOrganizaEvento(master)) {
    await calendar.events.delete({ calendarId, eventId: masterId });
    return;
  }
  const originalStart = instance.originalStartTime?.dateTime ?? instance.originalStartTime?.date ?? instance.start?.dateTime ?? instance.start?.date;
  if (!originalStart) {
    await calendar.events.delete({ calendarId, eventId });
    return;
  }

  const cutoffMs = new Date(originalStart).getTime() - 1000;
  const cutoffDate = new Date(cutoffMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  const untilUtc =
    `${cutoffDate.getUTCFullYear()}${pad(cutoffDate.getUTCMonth() + 1)}${pad(cutoffDate.getUTCDate())}` +
    `T${pad(cutoffDate.getUTCHours())}${pad(cutoffDate.getUTCMinutes())}${pad(cutoffDate.getUTCSeconds())}Z`;

  const masterStart = master.start?.dateTime ?? master.start?.date ?? "";
  if (masterStart && new Date(originalStart) <= new Date(masterStart)) {
    // Cutting at or before the first occurrence — delete entire series
    await calendar.events.delete({ calendarId, eventId: masterId });
    return;
  }

  const recurrence = (master.recurrence ?? []).map((line) => {
    if (line.startsWith("RRULE:")) {
      return "RRULE:" + line
        .slice(6)
        .split(";")
        .filter((p) => !p.startsWith("UNTIL=") && !p.startsWith("COUNT="))
        .concat(`UNTIL=${untilUtc}`)
        .join(";");
    }
    return line;
  });

  await calendar.events.patch({ calendarId, eventId: masterId, requestBody: { recurrence } });
}

export async function getEventById(
  accessToken: string,
  eventId: string,
  calendarId = "primary"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const { data } = await calendar.events.get({ calendarId, eventId });
  return mapEvent(data, calendarId);
}

/**
 * Retorna a RRULE bruta da série (instâncias expandidas via singleEvents não trazem
 * o recurrence, só a master). Usado para pré-popular a UI de edição de recorrência.
 */
export async function getEventRecurrenceRule(
  accessToken: string,
  eventId: string,
  calendarId = "primary"
): Promise<string[] | null> {
  const calendar = getClient(accessToken);
  const { data: instance } = await calendar.events.get({ calendarId, eventId });
  const masterId = instance.recurringEventId ?? eventId;
  const master = masterId === eventId ? instance : (await calendar.events.get({ calendarId, eventId: masterId })).data;
  return master.recurrence?.length ? master.recurrence : null;
}

/**
 * Troca a lista de convidados preservando o objeto de quem continua (resposta,
 * nome, organizador) — `updateEvent` reenvia só o e-mail e zeraria as respostas.
 * Não manda e-mail de convite (sem `sendUpdates`), igual à edição pela tela.
 */
export async function definirConvidados(
  accessToken: string,
  eventId: string,
  calendarId: string,
  emails: string[],
  scope: "this" | "all" = "this"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const targetId = await resolveEventId(calendar, eventId, calendarId, scope);
  const { data: atual } = await calendar.events.get({ calendarId, eventId: targetId });
  exigirOrganizador(atual, "mudar os convidados");

  const porEmail = new Map(
    (atual.attendees ?? [])
      .filter((a) => a.email)
      .map((a) => [a.email!.toLowerCase(), a] as const)
  );
  const vistos = new Set<string>();
  const attendees: calendar_v3.Schema$EventAttendee[] = [];
  for (const bruto of emails) {
    const email = bruto.trim().toLowerCase();
    if (!email || vistos.has(email)) continue;
    vistos.add(email);
    attendees.push(porEmail.get(email) ?? { email });
  }
  // O próprio dono da agenda (self) e salas não são "convidados" que a pessoa
  // edita — se estavam na lista, continuam.
  for (const [email, a] of Array.from(porEmail.entries())) {
    if (!vistos.has(email) && (a.self || a.resource)) attendees.push(a);
  }

  const { data } = await calendar.events.patch({
    calendarId,
    eventId: targetId,
    requestBody: { attendees },
  });
  return mapEvent(data, calendarId);
}

export async function updateEventRsvp(
  accessToken: string,
  eventId: string,
  calendarId: string,
  attendanceStatus: Exclude<AttendanceStatus, "needsAction">,
  userEmail?: string,
  scope: "this" | "all" = "this"
): Promise<FlowTask> {
  const calendar = getClient(accessToken);
  const targetId = await resolveEventId(calendar, eventId, calendarId, scope);
  const { data: current } = await calendar.events.get({ calendarId, eventId: targetId });

  const attendees = [...(current.attendees ?? [])];
  let attendeeIndex = attendees.findIndex((att) => att.self);
  if (attendeeIndex < 0 && userEmail) {
    attendeeIndex = attendees.findIndex((att) => att.email?.toLowerCase() === userEmail.toLowerCase());
  }

  if (attendeeIndex >= 0) {
    attendees[attendeeIndex] = {
      ...attendees[attendeeIndex],
      responseStatus: attendanceStatus,
    };
  } else if (userEmail) {
    attendees.push({
      email: userEmail,
      responseStatus: attendanceStatus,
    });
  } else {
    throw new Error("Could not determine attendee to update RSVP");
  }

  const { data } = await calendar.events.patch({
    calendarId,
    eventId: targetId,
    requestBody: {
      attendees,
      attendeesOmitted: false,
    },
  });

  return mapEvent(data, calendarId);
}

// Used only by migration (primary calendar only)
export async function getRawEventsForDay(
  accessToken: string,
  date: Date,
  timeZone: string
): Promise<calendar_v3.Schema$Event[]> {
  const calendar = getClient(accessToken);
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(date);
  end.setHours(23, 59, 59, 999);
  const { data } = await calendar.events.list({
    calendarId: "primary",
    timeMin: start.toISOString(),
    timeMax: end.toISOString(),
    singleEvents: true,
    orderBy: "startTime",
    timeZone,
  });
  return data.items ?? [];
}

export async function moveEvent(
  accessToken: string,
  eventId: string,
  newStart: Date,
  newEnd: Date,
  _timeZone: string,
  calendarId = "primary",
  options?: { preserveComplete?: boolean; openSince?: string }
): Promise<void> {
  const calendar = getClient(accessToken);
  const preserve = Boolean(options?.preserveComplete);
  // RFC3339 com offset/Z e sem `timeZone` no corpo evita interpretação dupla na API do Google.
  await calendar.events.patch({
    calendarId,
    eventId,
    requestBody: {
      start: { dateTime: newStart.toISOString() },
      end: { dateTime: newEnd.toISOString() },
      colorId: preserve ? COMPLETE_COLOR_ID : null,
      ...(options?.openSince
        ? { extendedProperties: { private: { flowOpenSince: options.openSince } } }
        : {}),
    },
  });
}

/** All-day events use `date` / `date` (end exclusive). Preserves completed color when requested. */
export async function moveAllDayEvent(
  accessToken: string,
  eventId: string,
  calendarId: string,
  startDateKey: string,
  endDateKeyExclusive: string,
  dayDelta: number,
  options?: { preserveComplete?: boolean; openSince?: string }
): Promise<void> {
  const calendar = getClient(accessToken);
  const preserve = Boolean(options?.preserveComplete);
  const newStart = shiftDateKey(startDateKey, dayDelta);
  const newEnd = shiftDateKey(endDateKeyExclusive, dayDelta);
  await calendar.events.patch({
    calendarId,
    eventId,
    requestBody: {
      start: { date: newStart },
      end: { date: newEnd },
      colorId: preserve ? COMPLETE_COLOR_ID : null,
      ...(options?.openSince
        ? { extendedProperties: { private: { flowOpenSince: options.openSince } } }
        : {}),
    },
  });
}
